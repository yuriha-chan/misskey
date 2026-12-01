/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import { MiDeletionRequest, summarizeDeletionProgress } from '@/models/DeletionRequest.js';
import { MiDeletionDelivery } from '@/models/DeletionDelivery.js';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { ApiError } from '@/server/api/error.js';
import { deliveryProperties, progressSchema, requestIdParam } from '@/server/api/account-deletion-schema.js';
import type { DataSource } from 'typeorm';

export const meta = {
	tags: ['admin'],
	requireCredential: true,
	requireAdmin: true,
	kind: 'write:admin:delete-account',
	errors: {
		notFound: {
			message: 'The deletion request was not found.',
			code: 'NO_SUCH_DELETION_REQUEST',
			id: '0cda18e4-3190-4d51-bcff-926f690c4b5c',
		},
	},
	res: {
		type: 'object',
		properties: {
			id: { type: 'string', optional: false, format: 'uuid' },
			userId: { type: 'string', optional: false, format: 'misskey:id' },
			acceptedAt: { type: 'string', optional: false, format: 'date-time' },
			eraseAt: { type: 'string', optional: false, format: 'date-time' },
			completedAt: { type: 'string', optional: false, format: 'date-time', nullable: true },
			expiresAt: { type: 'string', optional: false, format: 'date-time', nullable: true },
			paused: { type: 'boolean', optional: false },
			failure: { type: 'string', optional: false, nullable: true },
			progress: progressSchema,
			deliveries: {
				type: 'array', optional: false,
				items: {
					type: 'object',
					properties: {
						...deliveryProperties,
						submittedUrl: { type: 'string', optional: false, nullable: true },
						inbox: { type: 'string', optional: false, nullable: true },
						objectUri: { type: 'string', optional: false, nullable: true },
					},
				},
			},
		},
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		id: requestIdParam,
		action: { type: 'string', enum: ['inspect', 'pause', 'resume'], default: 'inspect' },
		deliveryOffset: { type: 'integer', minimum: 0, default: 0 },
	},
	required: ['id'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(@Inject(DI.db) db: DataSource) {
		super(meta, paramDef, async ps => {
			const request = await db.transaction(async manager => {
				const request = await manager.findOne(MiDeletionRequest, {
					where: { id: ps.id },
					...(ps.action !== 'inspect' ? { lock: { mode: 'pessimistic_write' as const } } : {}),
				});
				if (request == null || request.completedAt != null || ps.action === 'inspect') return request;
				request.paused = ps.action === 'pause';
				if (ps.action === 'resume') {
					request.failure = null;
					request.failures = 0;
					request.runAt = new Date(Math.max(Date.now(), request.eraseAt.getTime()));
				}
				return await manager.save(request);
			});
			if (request == null) throw new ApiError(meta.errors.notFound);
			const deliveries = await db.getRepository(MiDeletionDelivery).find({
				where: { requestId: request.id },
				order: { id: 'ASC' }, skip: ps.deliveryOffset, take: 100,
			});
			const { id, userId, acceptedAt, eraseAt, completedAt, expiresAt, paused, failure } = request;
			return {
				id, userId, acceptedAt: acceptedAt.toISOString(), eraseAt: eraseAt.toISOString(),
				completedAt: completedAt?.toISOString() ?? null, expiresAt: expiresAt?.toISOString() ?? null,
				paused, failure, progress: summarizeDeletionProgress(request),
				deliveries: deliveries.map(({ id: deliveryId, submittedUrl, objectUri, inbox, state, reason, updatedAt }) => ({
					id: deliveryId, submittedUrl, objectUri, inbox, state, reason, updatedAt: updatedAt.toISOString(),
				})),
			};
		});
	}
}
