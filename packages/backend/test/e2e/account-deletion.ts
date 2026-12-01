/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { verify } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { Response } from 'node-fetch';
import { initExtraThreadPool } from '@/boot/common.js';
import { loadConfig } from '@/config.js';
import { EmailService } from '@/core/EmailService.js';
import { MiUserProfile } from '@/models/UserProfile.js';
import { HttpRequestService } from '@/core/HttpRequestService.js';
import { DeletionDeliveryProcessorService } from '@/queue/processors/DeletionDeliveryProcessorService.js';
import { MiDeletionDelivery } from '@/models/DeletionDelivery.js';
import { MiDeletionRequest } from '@/models/DeletionRequest.js';
import { MiDriveFile } from '@/models/DriveFile.js';
import { MiPage } from '@/models/Page.js';
import { MiNote } from '@/models/Note.js';
import { MiUser } from '@/models/User.js';
import { DeletionRequestProcessorService } from '@/queue/processors/DeletionRequestProcessorService.js';
import { api, initTestDb, origin, post, relativeFetch, signup, startJobQueue, uploadFile } from '../utils.js';
import type { INestApplicationContext } from '@nestjs/common';
import type { DataSource } from 'typeorm';

describe('Account deletion', () => {
	let db: DataSource;
	let queue: INestApplicationContext;
	let root: Awaited<ReturnType<typeof signup>>;

	beforeAll(async () => {
		initExtraThreadPool(loadConfig());
		queue = await startJobQueue();
		db = await initTestDb(true);
		root = await signup({ username: 'root' });
		const settings = await api('admin/update-meta', { federation: 'all' }, root);
		expect(settings.status).toBe(204);
	});

	afterAll(async () => {
		await queue?.close();
		await db?.destroy();
	});

	test('stops publication, returns the same signed receipt on retry, and closes access after erasure', async () => {
		const user = await signup();
		const note = await post(user, { text: 'A note to erase' });
		const file = await uploadFile(user);
		expect(file.status).toBe(200);
		const upload = file.body!;
		const page = await api('pages/create', { title: 'A page to erase', name: 'erasure', content: [], variables: [], script: '' }, user);
		expect(page.status).toBe(200);
		const pageId = page.body.id;
		const acceptance = await api('i/delete-account', { password: 'test', retainKey: true }, user);
		expect(acceptance.status, JSON.stringify(acceptance.body)).toBe(200);
		const { id, receipt, acceptedAt, eraseAt } = acceptance.body;
		expect(Date.parse(eraseAt)).toBeGreaterThan(Date.parse(acceptedAt));
		expect((await api('i/delete-account', { password: 'test' }, user)).body).toEqual(acceptance.body);
		const issuer = await api('account-deletion/receipt-key', {});
		expect(verify(null, Buffer.from(receipt.payload), issuer.body.publicKey, Buffer.from(receipt.signature, 'base64url'))).toBe(true);
		expect(JSON.parse(receipt.payload)).toMatchObject({ accountId: user.id, requestId: id, acceptedAt });

		expect((await api('notes/create', { text: 'A blocked write' }, user)).status).not.toBe(200);
		expect((await api('notes/show', { noteId: note.id })).status).not.toBe(200);
		expect((await api('pages/show', { pageId })).status).not.toBe(200);
		expect((await relativeFetch(new URL(upload.url).pathname)).status).toBe(404);
		const accept = { Accept: 'application/activity+json' };
		expect((await relativeFetch(`notes/${note.id}`, { headers: accept })).status).toBe(404);
		const actor = await relativeFetch(`users/${user.id}`, { headers: accept });
		expect(await actor.json()).toMatchObject({ type: 'Tombstone', publicKey: { publicKeyPem: expect.any(String) } });

		expect((await api('account-deletion/signin', { id, password: 'incorrect' })).status).toBe(401);
		const signin = await api('account-deletion/signin', { id, password: 'test' });
		expect(signin.status).toBe(200);
		const statusAccess = { id, statusToken: signin.body.statusToken };
		const waiting = await api('account-deletion/status', statusAccess);
		expect(waiting.body.progress).toContainEqual(expect.objectContaining({ step: 'notes', state: 'waiting' }));

		const requests = db.getRepository(MiDeletionRequest);
		const due = new Date(Date.now() - 1000);
		const paused = await api('admin/account-deletion', { id, action: 'pause' }, root);
		expect(paused.status, JSON.stringify(paused.body)).toBe(200);
		expect(paused.body.paused).toBe(true);
		await requests.update(id, { eraseAt: due, runAt: due });
		const processor = queue.get(DeletionRequestProcessorService);
		await processor.sweep();
		expect(await db.getRepository(MiNote).existsBy({ id: note.id })).toBe(true);

		const resumed = await api('admin/account-deletion', { id, action: 'resume' }, root);
		expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
		expect(resumed.body.paused).toBe(false);
		await processor.sweep();
		expect(await db.getRepository(MiNote).existsBy({ id: note.id })).toBe(false);
		expect(await db.getRepository(MiDriveFile).existsBy({ id: upload.id })).toBe(false);
		expect(await db.getRepository(MiPage).existsBy({ id: pageId })).toBe(false);
		expect(await db.getRepository(MiUser).existsBy({ id: user.id })).toBe(false);
		const holding = await api('account-deletion/status', statusAccess);
		expect(holding.body.progress).toContainEqual(expect.objectContaining({ step: 'signingKey', state: 'scheduled' }));
		expect((await relativeFetch(`users/${user.id}/publickey`, { headers: accept })).status).toBe(200);

		const remote = 'https://remote.example';
		const remoteCopy = remote + '/notes/copy';
		const inbox = remote + '/inbox';
		await db.getRepository(MiUser).insert({
			id: 'remoteaccount', username: 'reader', usernameLower: 'reader',
			host: 'remote.example', uri: remote + '/users/reader', inbox, sharedInbox: inbox,
		});
		const http = vi.spyOn(queue.get(HttpRequestService), 'send').mockImplementation(async (url, args) => {
			if (url === remoteCopy) return new Response('', {
				status: 302, headers: { Location: `${origin}/notes/${note.id}` },
			});
			if (url === inbox && args?.method === 'POST') return new Response('', { status: 202 });
			throw new Error('Unexpected destination');
		});

		const notice = await api('account-deletion/request-notice', { ...statusAccess, url: remoteCopy });
		expect(notice.status, JSON.stringify(notice.body)).toBe(204);
		const deliveryWorker = queue.get(DeletionDeliveryProcessorService);
		await deliveryWorker.sweep();
		const delivered = await api('account-deletion/status', statusAccess);
		expect(delivered.body.deliveries).toContainEqual(expect.objectContaining({ url: remoteCopy, state: 'accepted' }));
		const sent = http.mock.calls.find(([url, args]) => url === inbox && args?.method === 'POST');
		expect(sent?.[1]?.headers?.signature).toContain(`keyId="${origin}/users/${user.id}#main-key"`);
		expect(JSON.parse(String(sent?.[1]?.body))).toMatchObject({ type: 'Delete', object: `${origin}/notes/${note.id}` });

		http.mockResolvedValue(new Response('', { status: 410 }));
		await db.getRepository(MiDeletionDelivery).update({ requestId: id, submittedUrl: remoteCopy }, { runAt: due });
		await deliveryWorker.sweep();
		const confirmed = await api('account-deletion/status', statusAccess);
		expect(confirmed.body.deliveries).toContainEqual(expect.objectContaining({ url: remoteCopy, state: 'confirmed' }));

		await requests.update(id, { keyExpiresAt: due, resendUntil: due, runAt: due });
		await processor.sweep();
		expect((await api('account-deletion/status', statusAccess)).status).toBe(401);
		expect((await relativeFetch(`users/${user.id}/publickey`, { headers: accept })).status).toBe(410);
		const completed = await requests.createQueryBuilder('request').addSelect([
			'request.passwordHash', 'request.privateKey', 'request.statusTokenHash',
		]).where({ id }).getOneOrFail();
		expect(completed).toMatchObject({
			passwordHash: null, privateKey: null, statusTokenHash: null, completedAt: expect.any(Date),
		});
	});

	test('sends the signed receipt to the verified address and erases the key with the account', async () => {
		const user = await signup();
		const email = 'verified@example.test';
		await db.getRepository(MiUserProfile).update(user.id, { email, emailVerified: true });
		const requests = db.getRepository(MiDeletionRequest);
		const smtp = vi.spyOn(queue.get(EmailService), 'sendEmail').mockResolvedValue(undefined);

		const acceptance = await api('i/delete-account', { password: 'test', retainKey: false }, user);
		expect(acceptance.status, JSON.stringify(acceptance.body)).toBe(200);
		const { receipt, id, resendUntil } = acceptance.body;
		expect(resendUntil).toBeNull();
		expect(JSON.parse(receipt.payload)).toMatchObject({ email });

		const processor = queue.get(DeletionRequestProcessorService);
		await processor.sendReceipts();
		expect(smtp.mock.calls[0]?.[0]).toBe(email);
		expect(smtp.mock.calls[0]?.[3]).toContain(receipt.signature);

		const due = new Date(Date.now() - 1000);
		await requests.update(id, { eraseAt: due, runAt: due });
		await processor.sweep();

		expect(await db.getRepository(MiUser).existsBy({ id: user.id })).toBe(false);
		expect((await requests.findOneByOrFail({ id })).completedAt).toBeInstanceOf(Date);
		expect((await relativeFetch(`users/${user.id}/publickey`)).status).toBe(410);
		await processor.sendReceipts();
		expect(smtp.mock.calls[1]?.[0]).toBe(email);
		const completed = await requests.createQueryBuilder('request')
			.addSelect(['request.email', 'request.privateKey']).where({ id }).getOneOrFail();
		expect(completed).toMatchObject({ email: null, privateKey: null });
	});

});
