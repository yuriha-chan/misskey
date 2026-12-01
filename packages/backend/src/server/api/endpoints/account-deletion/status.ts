/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import { DeleteAccountService } from '@/core/DeleteAccountService.js';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { ApiError } from '@/server/api/error.js';
import { deletionAcceptance, deliveryProperties, invalidDeletionSession, progressSchema, statusCredentials } from '@/server/api/account-deletion-schema.js';

export const meta = {
	tags: ['account'],
	sensitiveParams: ['statusToken'],
	requireCredential: false,
	limit: { duration: 60_000, max: 30 },
	errors: { invalidCredentials: invalidDeletionSession },
	res: {
		type: 'object',
		optional: false, nullable: false,
		properties: {
			...deletionAcceptance,
			delayed: { type: 'boolean', optional: false },
			progress: progressSchema,
			deliveries: {
				type: 'array', optional: false,
				items: {
					type: 'object',
					properties: { ...deliveryProperties, url: { type: 'string', optional: false } },
				},
			},
			contactEmail: { type: 'string', optional: false, nullable: true },
		},
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: statusCredentials,
	required: ['id', 'statusToken'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(deletion: DeleteAccountService) {
		super(meta, paramDef, async ps => {
			const status = await deletion.status(ps.id, ps.statusToken);
			if (status == null) throw new ApiError(meta.errors.invalidCredentials);
			return status;
		});
	}
}
