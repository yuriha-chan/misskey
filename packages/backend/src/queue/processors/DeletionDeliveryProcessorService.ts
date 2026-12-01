/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import { In, LessThanOrEqual } from 'typeorm';
import { DI } from '@/di-symbols.js';
import { MiDeletionRequest } from '@/models/DeletionRequest.js';
import { MiDeletionDelivery } from '@/models/DeletionDelivery.js';
import { MiDeletionNote } from '@/models/DeletionNote.js';
import { MiNote } from '@/models/Note.js';
import { MiUser } from '@/models/User.js';
import { MiInstance } from '@/models/Instance.js';
import { HttpRequestService } from '@/core/HttpRequestService.js';
import { UtilityService } from '@/core/UtilityService.js';
import { ApRendererService } from '@/core/activitypub/ApRendererService.js';
import { ApRequestCreator } from '@/core/activitypub/ApRequestService.js';
import { validateContentTypeSetAsActivityPub } from '@/core/activitypub/misc/validator.js';
import { parseUntrustedHtml } from '@/misc/parse-untrusted-html.js';
import type { DataSource, EntityManager } from 'typeorm';
import type { Config } from '@/config.js';

const ACTIVITY_ACCEPT = 'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams", text/html';
const MAX_ATTEMPTS = 5;

@Injectable()
export class DeletionDeliveryProcessorService {
	constructor(
		@Inject(DI.db)
		private db: DataSource,

		@Inject(DI.config)
		private config: Config,

		private utility: UtilityService,
		private http: HttpRequestService,
		private renderer: ApRendererService,
	) {}

	public async sweep() {
		const rows = await this.db.getRepository(MiDeletionDelivery).find({
			where: { runAt: LessThanOrEqual(new Date()) },
			order: { runAt: 'ASC' },
			select: { id: true },
			take: 30,
		});
		for (const { id } of rows) await this.process(id);
	}

	private async process(id: string) {
		await this.db.transaction(async manager => {
			const delivery = await manager.findOne(MiDeletionDelivery, {
				where: { id }, lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' },
			});
			if (delivery?.runAt == null || delivery.runAt > new Date()) return;

			try {
				if (delivery.state === 'accepted') {
					const response = await this.fetchObject(delivery.submittedUrl!);
					if (response.status === 410 || response.status === 404) delivery.state = 'confirmed';
					if (response.body instanceof Readable) response.body.destroy();
					delivery.runAt = null;
				} else {
					const request = await manager.getRepository(MiDeletionRequest).createQueryBuilder('request')
						.addSelect('request.privateKey').where({ id: delivery.requestId }).getOneOrFail();

					if (request.privateKey == null || (request.resendUntil != null && request.keyExpiresAt! <= new Date())) {
						delivery.state = 'failed';
						delivery.reason = 'keyExpired';
						delivery.runAt = null;
					} else {
						await this.deliver(manager, request, delivery);
					}
				}
			} catch {
				delivery.attempts++;
				delivery.runAt = delivery.attempts < MAX_ATTEMPTS ? new Date(Date.now() + 60_000 * 2 ** (delivery.attempts - 1)) : null;
				if (delivery.state !== 'accepted' && delivery.runAt == null) {
					const reason = delivery.state === 'checking' ? 'verificationUnavailable' : 'deliveryUnavailable';
					delivery.state = 'failed';
					delivery.reason = reason;
				}
			}

			delivery.updatedAt = new Date();
			await manager.save(delivery);
		});
	}

	private async deliver(manager: EntityManager, request: MiDeletionRequest, delivery: MiDeletionDelivery) {
		if (delivery.state === 'checking') {
			const url = new URL(delivery.submittedUrl!);
			const inboxes = await manager.createQueryBuilder(MiUser, 'actor')
				.select('actor.sharedInbox', 'inbox').where({ host: url.host, isSuspended: false })
				.andWhere('actor.sharedInbox IS NOT NULL')
				.distinct(true).limit(2).getRawMany<{ inbox: string }>();
			if (inboxes.length !== 1 || URL.parse(inboxes[0].inbox)?.origin !== url.origin) return this.reject(delivery, 'unverifiedInbox');
			delivery.inbox = inboxes[0].inbox;
			delivery.objectUri = await this.verifyObject(manager, request, url.href);
			if (delivery.objectUri == null) return this.reject(delivery, 'unverifiedObject');
			delivery.state = 'pending';
			delivery.attempts = 0;
		}

		const inbox = URL.parse(delivery.inbox!);
		if (inbox == null || inbox.protocol !== 'https:' || inbox.username || inbox.password || inbox.hash ||
			!this.utility.isFederationAllowedUri(inbox.href)) return this.reject(delivery, 'blockedInbox');
		const instance = await manager.findOneBy(MiInstance, { host: inbox.host });
		if (instance != null && (instance.suspensionState !== 'none' || this.utility.isDeliverSuspendedSoftware(instance))) {
			return this.reject(delivery, 'blockedInbox');
		}

		if (request.resendUntil != null && request.keyExpiresAt!.getTime() <= Date.now()) {
			delivery.state = 'failed';
			delivery.reason = 'keyExpired';
			delivery.runAt = null;
			return;
		}

		const body = JSON.stringify(this.renderer.addContext({
			...this.renderer.renderDelete(delivery.objectUri!, { id: request.userId, host: null }),
			id: `${request.actorUri}/deletions/${delivery.id}`,
			published: request.acceptedAt.toISOString(),
		}));
		const signed = await ApRequestCreator.createSignedPost({
			key: { privateKeyPem: request.privateKey!, keyId: request.actorUri + '#main-key' },
			url: inbox.href, body, additionalHeaders: {},
		});
		const timeout = request.resendUntil == null ? 5000 : Math.min(5000, request.keyExpiresAt!.getTime() - Date.now());
		if (timeout <= 0) throw new Error('Signing key expired');
		const response = await this.http.send(inbox.href, {
			method: signed.request.method, headers: signed.request.headers, body, timeout, redirect: 'manual', bypassProxy: delivery.submittedUrl != null,
		}, { throwErrorWhenResponseNotOk: false });
		if (response.body instanceof Readable) response.body.destroy();
		if (!response.ok) {
			if (response.status >= 500 || response.status === 429) throw new Error('Federated delivery failed');
			return this.reject(delivery, 'deliveryRejected');
		}
		delivery.state = 'accepted';
		delivery.reason = null;
		delivery.attempts = 0;
		delivery.runAt = delivery.submittedUrl == null ? null : new Date(Date.now() + 5 * 60_000);
	}

	private reject(delivery: MiDeletionDelivery, reason: string) {
		delivery.state = 'rejected';
		delivery.reason = reason;
		delivery.runAt = null;
	}

	private async fetchObject(url: string) {
		if (!this.utility.isFederationAllowedUri(url)) throw new Error('Federation is disabled for this URL');
		return await this.http.send(url, {
			headers: { Accept: ACTIVITY_ACCEPT }, size: 512 * 1024, redirect: 'manual', bypassProxy: true,
		}, { throwErrorWhenResponseNotOk: false });
	}

	private async readObjectUri(request: MiDeletionRequest, url: string, allowAlternate = true): Promise<string | null> {
		const response = await this.fetchObject(url);
		const close = () => {
			if (response.body instanceof Readable) response.body.destroy();
		};
		if ([301, 302, 303, 307, 308].includes(response.status)) {
			close();
			const location = response.headers.get('location');
			const canonical = location == null ? null : URL.parse(location, url);
			return canonical?.origin === this.config.url ? canonical.href : null;
		}
		if (!response.ok) {
			close();
			if (response.status >= 500 || response.status === 429) throw new Error('Object unavailable');
			return null;
		}

		const type = response.headers.get('content-type') ?? '';
		if (type.toLowerCase().startsWith('text/html')) {
			if (!allowAlternate) {
				close();
				return null;
			}
			const html = parseUntrustedHtml(await response.text());
			const alternate = html.querySelector('head > link[rel="alternate"][type="application/activity+json"]')?.getAttribute('href');
			const target = alternate == null ? null : URL.parse(alternate, url);
			if (target == null || target.username || target.password) return null;
			if (target.origin === this.config.url) return target.href;
			if (target.origin === new URL(url).origin) return await this.readObjectUri(request, target.href, false);
			return null;
		}

		try {
			validateContentTypeSetAsActivityPub(response);
		} catch {
			close();
			return null;
		}
		const object: unknown = await response.json();
		if (object == null || typeof object !== 'object' || !('id' in object) || typeof object.id !== 'string') return null;
		if (object.id === request.actorUri) return object.id;
		return 'attributedTo' in object && object.attributedTo === request.actorUri ? object.id : null;
	}

	private async verifyObject(manager: EntityManager, request: MiDeletionRequest, url: string) {
		const objectUri = await this.readObjectUri(request, url);
		if (objectUri == null || objectUri === request.actorUri) return objectUri;
		const prefix = `${this.config.url}/notes/`;
		if (!objectUri.startsWith(prefix)) return null;
		const noteId = objectUri.slice(prefix.length);
		if (!/^[a-z0-9]{1,32}$/i.test(noteId)) return null;
		const exists = await manager.existsBy(MiNote, {
			id: noteId, userId: request.userId, localOnly: false, visibility: In(['public', 'home', 'followers']),
		});
		return exists || await manager.existsBy(MiDeletionNote, { requestId: request.id, noteId }) ? objectUri : null;
	}
}
