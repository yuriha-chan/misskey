/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import { MiDeletionRequest } from '@/models/DeletionRequest.js';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { requestIdParam } from '@/server/api/account-deletion-schema.js';
import type { DataSource } from 'typeorm';

export const meta = {
	tags: ['admin'],
	requireCredential: true,
	requireAdmin: true,
	kind: 'write:admin:delete-account',
	res: {
		type: 'array',
		optional: false,
		items: {
			type: 'object',
			properties: {
				id: { type: 'string', optional: false, format: 'uuid' },
				userId: { type: 'string', optional: false, format: 'misskey:id' },
				acceptedAt: { type: 'string', optional: false, format: 'date-time' },
				eraseAt: { type: 'string', optional: false, format: 'date-time' },
				completedAt: { type: 'string', optional: false, nullable: true, format: 'date-time' },
				paused: { type: 'boolean', optional: false },
				failure: { type: 'string', optional: false, nullable: true },
			},
		},
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		userId: { type: 'string', format: 'misskey:id' },
		beforeId: requestIdParam,
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
	},
	required: [],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(@Inject(DI.db) db: DataSource) {
		super(meta, paramDef, async ps => {
			const requests = db.getRepository(MiDeletionRequest);
			const query = requests.createQueryBuilder('request')
				.orderBy('request.acceptedAt', 'DESC').addOrderBy('request.id', 'DESC').take(ps.limit);
			if (ps.userId != null) query.andWhere({ userId: ps.userId });
			if (ps.beforeId != null) {
				const before = await requests.findOneBy({ id: ps.beforeId });
				if (before == null) return [];
				query.andWhere('(request.acceptedAt, request.id) < (:acceptedAt, :id)', { acceptedAt: before.acceptedAt, id: before.id });
			}
			return (await query.getMany()).map(({ id, userId, acceptedAt, eraseAt, completedAt, paused, failure }) => ({
				id, userId, acceptedAt: acceptedAt.toISOString(), eraseAt: eraseAt.toISOString(),
				completedAt: completedAt?.toISOString() ?? null, paused, failure,
			}));
		});
	}
}
