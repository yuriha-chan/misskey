/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { MoreThan } from 'typeorm';
import bcrypt from 'bcryptjs';
import { MiDeletionRequest, summarizeDeletionProgress } from '@/models/DeletionRequest.js';
import { MiDeletionDelivery } from '@/models/DeletionDelivery.js';
import { MiDeletionReceiptKey } from '@/models/DeletionReceiptKey.js';
import { MiUser } from '@/models/User.js';
import { MiUserProfile } from '@/models/UserProfile.js';
import { MiUserKeypair } from '@/models/UserKeypair.js';
import { MiFollowing } from '@/models/Following.js';
import { DI } from '@/di-symbols.js';
import { QueueService } from '@/core/QueueService.js';
import { LoggerService } from '@/core/LoggerService.js';
import { GlobalEventService } from '@/core/GlobalEventService.js';
import { ModerationLogService } from '@/core/ModerationLogService.js';
import type { Config } from '@/config.js';
import type { MiMeta } from '@/models/Meta.js';
import type { DataSource, EntityManager } from 'typeorm';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = DAY / 24;
const RECEIPT_PURPOSE = 'account-deletion';
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(randomBytes(32).toString('hex'), 8);

function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class DeleteAccountService {
	constructor(
		@Inject(DI.db)
		private db: DataSource,

		@Inject(DI.config)
		private config: Config,

		@Inject(DI.meta)
		private meta: MiMeta,

		private globalEventService: GlobalEventService,
		private moderationLogService: ModerationLogService,
		private queue: QueueService,
		private loggerService: LoggerService,
	) {}

	public async options(userId: string) {
		return {
			waitDays: this.config.accountDeletion.waitDays,
			signingKeyRetentionDays: this.config.accountDeletion.signingKeyRetentionDays,
			resendCutoffHours: 1,
			hasSigningKey: await this.db.getRepository(MiUserKeypair).existsBy({ userId }),
		};
	}

	public async deleteAccount(
		user: Pick<MiUser, 'id' | 'host'>,
		moderator?: MiUser,
		self?: { passwordHash: string; retainKey: boolean },
	) {
		const { request, created, username } = await this.db.transaction(async manager => {
			const account = await manager.findOneOrFail(MiUser, {
				where: { id: user.id },
				lock: { mode: 'pessimistic_write' },
			});
			if (this.meta.rootUserId === account.id || (account.host === null && account.username.includes('.'))) {
				throw new Error('Cannot delete a protected account');
			}

			const existing = await manager.getRepository(MiDeletionRequest).createQueryBuilder('request')
				.addSelect(['request.passwordHash', 'request.email'])
				.where({ userId: account.id })
				.getOne();
			if (existing != null) {
				if (self != null && self.passwordHash !== existing.passwordHash) throw new Error('Password changed');
				return { request: existing, created: false, username: account.username };
			}
			if (account.isDeleted) throw new Error('Account deletion is already in progress');

			const profile = await manager.findOneByOrFail(MiUserProfile, { userId: account.id });
			if (self != null && profile.password !== self.passwordHash) throw new Error('Password changed');

			const acceptedAt = new Date();
			const eraseAt = new Date(acceptedAt.getTime() + this.config.accountDeletion.waitDays * DAY);
			const actorUri = account.host == null ? `${this.config.url}/users/${account.id}` : null;
			const key = actorUri == null ? null : await manager.findOneBy(MiUserKeypair, { userId: account.id });
			const retainKey = self?.retainKey === true && key != null;
			const keyExpiresAt = key == null ? null : retainKey
				? new Date(eraseAt.getTime() + this.config.accountDeletion.signingKeyRetentionDays * DAY)
				: eraseAt;
			const email = self != null && profile.emailVerified ? profile.email : null;
			const request = manager.create(MiDeletionRequest, {
				id: randomUUID(),
				userId: account.id,
				actorUri,
				soft: account.host != null,
				acceptedAt,
				eraseAt,
				resendUntil: retainKey && keyExpiresAt != null ? new Date(keyExpiresAt.getTime() - HOUR) : null,
				keyExpiresAt,
				privateKey: key == null ? null : createPrivateKey(key.privateKey).export({ type: 'pkcs8', format: 'pem' }),
				publicKey: key == null ? null : createPublicKey(key.publicKey).export({ type: 'spki', format: 'pem' }),
				passwordHash: self?.passwordHash ?? null,
				email,
				receiptEmailRunAt: email == null ? null : acceptedAt,
				runAt: eraseAt,
			});

			await this.getReceiptKey(manager);
			await manager.save(request);
			await manager.update(MiUser, account.id, { isDeleted: true, isSuspended: true });
			if (key != null) await manager.delete(MiUserKeypair, account.id);

			if (key != null && actorUri != null) {
				const rows = await manager.getRepository(MiFollowing).createQueryBuilder('following')
					.select('COALESCE(following.followerSharedInbox, following.followerInbox)', 'followerInbox')
					.addSelect('COALESCE(following.followeeSharedInbox, following.followeeInbox)', 'followeeInbox')
					.distinct(true)
					.getRawMany<{ followerInbox: string | null; followeeInbox: string | null }>();
				const inboxes = [...new Set(rows.flatMap(row => [row.followerInbox, row.followeeInbox]))];
				for (let i = 0; i < inboxes.length; i += 500) {
					const destinations = inboxes.slice(i, i + 500).filter((inbox): inbox is string => inbox != null);
					if (destinations.length === 0) continue;
					await manager.insert(MiDeletionDelivery, destinations.map(inbox => ({
						id: randomUUID(),
						requestId: request.id,
						objectUri: actorUri,
						inbox,
						state: 'pending' as const,
						updatedAt: acceptedAt,
						runAt: acceptedAt,
					})));
				}
			}
			return { request, created: true, username: account.username };
		});

		if (created) {
			this.globalEventService.publishInternalEvent('userChangeDeletedState', { id: user.id, isDeleted: true });
			if (request.keyExpiresAt != null) {
				void this.queue.dispatchAccountDeletionNotifications().catch(error => {
					this.loggerService.getLogger('account-deletion').error('Could not dispatch deletion notices', { error });
				});
			}
			if (moderator != null) {
				this.moderationLogService.log(moderator, 'deleteAccount', {
					userId: user.id,
					userUsername: username,
					userHost: user.host,
				});
			}
		}
		return self == null ? null : { ...this.acceptance(request), receipt: await this.createReceipt(request) };
	}

	public async findAcceptance(userId: string, passwordHash: string) {
		const request = await this.db.getRepository(MiDeletionRequest).createQueryBuilder('request')
			.addSelect('request.email').where({ userId, passwordHash }).getOne();
		return request == null ? null : { ...this.acceptance(request), receipt: await this.createReceipt(request) };
	}

	private acceptance(request: MiDeletionRequest) {
		return {
			id: request.id,
			acceptedAt: request.acceptedAt.toISOString(),
			eraseAt: request.eraseAt.toISOString(),
			keyExpiresAt: request.keyExpiresAt?.toISOString() ?? null,
			resendUntil: request.resendUntil?.toISOString() ?? null,
			statusUrl: `${this.config.url}/account-deletion/${request.id}`,
		};
	}

	private async getReceiptKey(manager: EntityManager) {
		const keys = manager.getRepository(MiDeletionReceiptKey);
		const query = keys.createQueryBuilder('key').addSelect('key.privateKey').where({ purpose: RECEIPT_PURPOSE });
		const existing = await query.getOne();
		if (existing != null) return existing;
		const pair = generateKeyPairSync('ed25519', {
			publicKeyEncoding: { format: 'pem', type: 'spki' },
			privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
		});
		await keys.createQueryBuilder().insert().values({ purpose: RECEIPT_PURPOSE, ...pair }).orIgnore().execute();
		return await query.getOneOrFail();
	}

	public async receiptPublicKey() {
		return (await this.getReceiptKey(this.db.manager)).publicKey;
	}

	public async createReceipt(request: MiDeletionRequest) {
		const key = await this.getReceiptKey(this.db.manager);
		const payload = JSON.stringify({
			version: 1,
			issuer: this.config.url,
			accountId: request.userId,
			requestId: request.id,
			acceptedAt: request.acceptedAt.toISOString(),
			...(request.email == null ? {} : { email: request.email }),
		});
		return {
			algorithm: 'Ed25519' as const,
			payload,
			signature: sign(null, Buffer.from(payload), key.privateKey).toString('base64url'),
		};
	}

	public async login(id: string, password: string) {
		const request = await this.db.getRepository(MiDeletionRequest).createQueryBuilder('request')
			.addSelect('request.passwordHash').where({ id }).getOne();
		const match = await bcrypt.compare(password, request?.passwordHash ?? DUMMY_PASSWORD_HASH);
		if (!match || request?.passwordHash == null) return null;

		const token = randomBytes(32).toString('base64url');
		const result = await this.db.getRepository(MiDeletionRequest).createQueryBuilder().update().set({
			statusTokenHash: hashToken(token),
			statusTokenExpiresAt: new Date(Date.now() + HOUR),
		}).where('id = :id AND "passwordHash" = :passwordHash', { id, passwordHash: request.passwordHash }).execute();
		return result.affected === 1 ? token : null;
	}

	private async findSession(manager: EntityManager, id: string, token: string, lock = false) {
		const query = manager.getRepository(MiDeletionRequest).createQueryBuilder('request')
			.addSelect('request.email')
			.where({ id, statusTokenHash: hashToken(token), statusTokenExpiresAt: MoreThan(new Date()) });
		if (lock) query.setLock('pessimistic_write');
		return await query.getOne();
	}

	public async status(id: string, token: string) {
		const request = await this.findSession(this.db.manager, id, token);
		if (request == null) return null;
		const deliveries = await this.db.getRepository(MiDeletionDelivery).createQueryBuilder('delivery')
			.where({ requestId: id }).andWhere('delivery.submittedUrl IS NOT NULL')
			.orderBy('delivery.updatedAt', 'DESC').getMany();
		return {
			...this.acceptance(request),
			delayed: request.eraseAt.getTime() < Date.now() && !request.progress.notes?.startedAt,
			progress: summarizeDeletionProgress(request),
			deliveries: deliveries.map(({ id: deliveryId, submittedUrl, state, reason, updatedAt }) => ({
				id: deliveryId, url: submittedUrl!, state, reason, updatedAt: updatedAt.toISOString(),
			})),
			receipt: await this.createReceipt(request),
			contactEmail: this.meta.maintainerEmail,
		};
	}

	public async submitUrl(id: string, token: string, input: string) {
		return await this.db.transaction(async manager => {
			const request = await this.findSession(manager, id, token, true);
			if (request == null) return 'authentication';
			const now = new Date();
			if (request.resendUntil == null || now >= request.resendUntil) return 'closed';
			const url = URL.parse(input);
			if (url == null || url.protocol !== 'https:' || url.username || url.password || url.hash ||
				url.origin === this.config.url) return 'url';
			const rows = manager.getRepository(MiDeletionDelivery);
			const existing = await rows.findOneBy({ requestId: id, submittedUrl: url.href });
			if (existing != null && existing.runAt != null) return 'ok';
			if (await rows.createQueryBuilder('delivery').where({ requestId: id })
				.andWhere('delivery.submittedUrl IS NOT NULL').getCount() >= 100 && existing == null) return 'limit';
			await rows.save({
				id: existing?.id ?? randomUUID(), requestId: id, submittedUrl: url.href,
				state: 'checking', objectUri: null, inbox: null, reason: null, attempts: 0, updatedAt: now, runAt: now,
			});
			return 'ok';
		});
	}

	public async getTombstone(userId: string) {
		const request = await this.db.getRepository(MiDeletionRequest).findOneBy({ userId });
		if (request?.actorUri == null) return null;
		const publicKey = request.publicKey != null && request.keyExpiresAt != null && (request.resendUntil == null || request.keyExpiresAt.getTime() > Date.now())
			? { id: request.actorUri + '#main-key', owner: request.actorUri, publicKeyPem: request.publicKey }
			: null;
		return { id: request.actorUri, type: 'Tombstone', deleted: request.acceptedAt.toISOString(), publicKey };
	}
}
