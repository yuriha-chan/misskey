/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { In, IsNull, LessThanOrEqual, Not } from 'typeorm';
import { DI } from '@/di-symbols.js';
import { MiDeletionRequest, deletionSteps } from '@/models/DeletionRequest.js';
import { MiDeletionDelivery } from '@/models/DeletionDelivery.js';
import { MiDeletionNote } from '@/models/DeletionNote.js';
import { MiUser } from '@/models/User.js';
import { MiNote } from '@/models/Note.js';
import { MiDriveFile } from '@/models/DriveFile.js';
import { MiApp } from '@/models/App.js';
import { MiClip } from '@/models/Clip.js';
import { MiFlash } from '@/models/Flash.js';
import { MiGalleryPost } from '@/models/GalleryPost.js';
import { CacheService } from '@/core/CacheService.js';
import { MiPage } from '@/models/Page.js';
import { DriveService } from '@/core/DriveService.js';
import { PageService } from '@/core/PageService.js';
import { SearchService } from '@/core/SearchService.js';
import { UserKeypairService } from '@/core/UserKeypairService.js';
import { DeleteAccountService } from '@/core/DeleteAccountService.js';
import { EmailService } from '@/core/EmailService.js';
import { escapeHtml } from '@/misc/escape-html.js';
import { QueueLoggerService } from '../QueueLoggerService.js';
import type { DeletionStep } from '@/models/DeletionRequest.js';
import type { Config } from '@/config.js';
import type { DataSource, EntityManager } from 'typeorm';

const BATCH_SIZE = 25;
const DAY = 24 * 60 * 60 * 1000;
const MAX_FAILURES = 5;

@Injectable()
export class DeletionRequestProcessorService {
	constructor(
		@Inject(DI.db)
		private db: DataSource,

		@Inject(DI.config)
		private config: Config,

		private driveService: DriveService,
		private pageService: PageService,
		private searchService: SearchService,
		private keypairs: UserKeypairService,
		private cache: CacheService,
		private deletion: DeleteAccountService,
		private email: EmailService,
		private queueLogger: QueueLoggerService,
	) {}

	public async sweep() {
		const now = new Date();
		const requests = this.db.getRepository(MiDeletionRequest);
		await requests.delete({ expiresAt: LessThanOrEqual(now) });
		const dueKeys = await requests.find({
			where: { keyExpiresAt: LessThanOrEqual(now), resendUntil: LessThanOrEqual(now), publicKey: Not(IsNull()) },
			select: { id: true },
			take: 100,
			order: { keyExpiresAt: 'ASC' },
		});
		for (const { id } of dueKeys) await this.eraseExpiredKey(id);

		for (let batch = 0; batch < 20; batch++) {
			const due = await requests.findOne({
				where: { runAt: LessThanOrEqual(new Date()), paused: false, failure: IsNull() },
				order: { runAt: 'ASC' },
				select: { id: true },
			});
			if (due == null) break;
			await this.runBatch(due.id);
		}
	}

	private async lockedRequest(manager: EntityManager, id: string) {
		return await manager.findOne(MiDeletionRequest, {
			where: { id },
			lock: { mode: 'pessimistic_write' },
		});
	}

	private async eraseExpiredKey(id: string) {
		await this.db.transaction(async manager => {
			const request = await this.lockedRequest(manager, id);
			if (request?.keyExpiresAt == null || request.keyExpiresAt > new Date() || request.progress.signingKey?.completedAt) return;
			await this.eraseKey(manager, request);
			await manager.update(MiDeletionRequest, request.id, { progress: request.progress });
		});
	}

	private async eraseKey(manager: EntityManager, request: MiDeletionRequest) {
		await this.keypairs.invalidate(request.userId);
		await manager.update(MiDeletionDelivery, { requestId: request.id, state: In(['checking', 'pending']) }, {
			state: 'failed',
			reason: 'keyExpired',
			runAt: null,
			updatedAt: new Date(),
		});
		await manager.delete(MiDeletionNote, { requestId: request.id });
		await manager.update(MiDeletionRequest, request.id, { privateKey: null, publicKey: null });
		const now = new Date().toISOString();
		request.progress.signingKey = { startedAt: now, completedAt: now, total: null, deleted: null };
	}

	private nextStep(request: MiDeletionRequest) {
		return deletionSteps.find(step =>
			!request.progress[step]?.completedAt && (step !== 'signingKey' || request.keyExpiresAt != null));
	}

	private async runBatch(id: string) {
		try {
			await this.db.transaction(async manager => {
				const request = await this.lockedRequest(manager, id);
				if (request?.runAt == null || request.runAt > new Date() || request.paused || request.failure != null) return;
				const step = this.nextStep(request);
				if (step == null) return;

				const now = new Date();
				if (step === 'signingKey' && request.resendUntil != null && request.keyExpiresAt! > now) {
					await manager.update(MiDeletionRequest, id, { runAt: request.keyExpiresAt });
					return;
				}

				const progress = request.progress[step];
				if (progress == null) {
					const total = await this.countRemaining(manager, request.userId, step);
					request.progress[step] = {
						startedAt: now.toISOString(), completedAt: null, total, deleted: total == null ? null : 0,
					};
					await manager.update(MiDeletionRequest, id, { progress: request.progress });
					return;
				}
				const remaining = await this.eraseBatch(manager, request, step);
				if (!remaining && !progress.completedAt) progress.completedAt = new Date().toISOString();

				await manager.update(MiDeletionRequest, id, {
					progress: request.progress,
					failures: 0,
					runAt: step === 'statusAccess' ? null : new Date(),
				});
			});
		} catch (error) {
			this.queueLogger.logger.error(`Account deletion ${id} failed`, { error });
			await this.db.transaction(async manager => {
				const request = await this.lockedRequest(manager, id);
				if (request?.runAt == null || request.runAt > new Date()) return;
				const failures = request.failures + 1;
				const step = this.nextStep(request);
				if (step != null) {
					const progress = request.progress[step];
					if (progress?.total != null) {
						const remaining = await this.countRemaining(manager, request.userId, step);
						if (remaining != null) progress.deleted = Math.max(0, progress.total - remaining);
					}
				}
				await manager.update(MiDeletionRequest, id, {
					progress: request.progress,
					failures,
					failure: failures >= MAX_FAILURES ? 'erasureFailed' : null,
					runAt: new Date(Date.now() + 60_000 * 2 ** (failures - 1)),
				});
			});
		}
	}

	private async countRemaining(manager: EntityManager, userId: string, step: DeletionStep) {
		switch (step) {
			case 'notes': return await manager.countBy(MiNote, { userId });
			case 'drive': return await manager.countBy(MiDriveFile, { userId });
			case 'pages': return await manager.countBy(MiPage, { userId });
			default: return null;
		}
	}

	private async eraseBatch(manager: EntityManager, request: MiDeletionRequest, step: DeletionStep) {
		const userId = request.userId;
		const progress = request.progress[step]!;
		const where = { userId };
		const order = { id: 'ASC' } as const;

		switch (step) {
			case 'notes': {
				const notes = await manager.find(MiNote, { where, order, take: BATCH_SIZE });
				for (const note of notes) await this.searchService.eraseNoteFromIndex(note);
				if (notes.length) {
					if (request.resendUntil != null && !request.progress.signingKey?.completedAt) {
						const targets = notes.filter(note => !note.localOnly && note.visibility !== 'specified');
						if (targets.length) await manager.insert(MiDeletionNote, targets.map(({ id: noteId }) => ({ requestId: request.id, noteId })));
					}
					await manager.delete(MiNote, notes.map(note => note.id));
				}
				progress.deleted = Math.max(0, progress.total! - await manager.countBy(MiNote, where));
				return notes.length === BATCH_SIZE;
			}
			case 'drive': {
				const files = await manager.find(MiDriveFile, { where, order, take: BATCH_SIZE });
				for (const file of files) await this.driveService.deleteFileSync(file);
				progress.deleted = Math.max(0, progress.total! - await manager.countBy(MiDriveFile, where));
				return files.length === BATCH_SIZE;
			}
			case 'pages': {
				const pages = await manager.find(MiPage, { where, order, take: BATCH_SIZE });
				if (pages.length) {
					const user = await manager.findOneByOrFail(MiUser, { id: userId });
					for (const page of pages) await this.pageService.delete(user, page.id);
				}
				progress.deleted = Math.max(0, progress.total! - await manager.countBy(MiPage, where));
				return pages.length === BATCH_SIZE;
			}
			case 'publishedContent':
				await manager.delete(MiClip, where);
				await manager.delete(MiFlash, where);
				await manager.delete(MiGalleryPost, where);
				return false;
			case 'account':
				if (!request.soft) {
					await manager.delete(MiApp, where);
					await manager.delete(MiUser, userId);
				}
				await this.cache.userProfileCache.delete(userId);
				if (request.resendUntil == null && request.keyExpiresAt != null) await this.eraseKey(manager, request);
				return false;
			case 'signingKey':
				await this.eraseKey(manager, request);
				return false;
			case 'statusAccess':
				await manager.update(MiDeletionRequest, request.id, {
					passwordHash: null, statusTokenHash: null, statusTokenExpiresAt: null,
					receiptEmailRunAt: new Date(),
					completedAt: new Date(),
					expiresAt: new Date(Date.now() + this.config.accountDeletion.recordRetentionDays * DAY),
				});
				return false;
		}
	}

	public async sendReceipts() {
		for (let i = 0; i < 8; i++) {
			const handled = await this.db.transaction(async manager => {
				const request = await manager.getRepository(MiDeletionRequest).createQueryBuilder('request')
					.addSelect('request.email').where({ receiptEmailRunAt: LessThanOrEqual(new Date()) })
					.orderBy('request.receiptEmailRunAt', 'ASC')
					.setLock('pessimistic_write').setOnLocked('skip_locked')
					.getOne();
				if (request == null) return false;

				if (request.email == null || (request.completedAt != null && request.completedAt.getTime() + DAY <= Date.now())) {
					await manager.update(MiDeletionRequest, request.id, { receiptEmailRunAt: null, email: null });
					return true;
				}
				try {
					if (request.completedAt == null) {
						const receipt = JSON.stringify(await this.deletion.createReceipt(request), null, 2);
						const link = `${this.config.url}/account-deletion/${request.id}`;
						await this.email.sendEmail(request.email, 'Account deletion receipt',
							`<p><a href="${escapeHtml(link)}">Account deletion status</a></p><pre>${escapeHtml(receipt)}</pre>`,
							`${link}

${receipt}`, { timeout: 5000 });
					} else {
						const message = `Account deletion has completed. Receipt reference: ${request.id}`;
						await this.email.sendEmail(request.email, 'Account deleted', message, message, { timeout: 5000 });
					}
				} catch {
					await manager.update(MiDeletionRequest, request.id, { receiptEmailRunAt: new Date(Date.now() + 15 * 60_000) });
					return true;
				}
				await manager.update(MiDeletionRequest, request.id, {
					receiptEmailRunAt: null,
					...(request.completedAt == null ? {} : { email: null }),
				});
				return true;
			});
			if (!handled) break;
		}
	}
}
