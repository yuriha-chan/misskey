/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import { DeleteAccountService } from '@/core/DeleteAccountService.js';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { ApiError } from '@/server/api/error.js';
import { invalidDeletionSession, statusCredentials } from '@/server/api/account-deletion-schema.js';

export const meta = {
	tags: ['account'],
	sensitiveParams: ['password'],
	requireCredential: false,
	limit: { duration: 15 * 60_000, max: 5 },
	errors: { invalidCredentials: invalidDeletionSession },
	res: {
		type: 'object',
		optional: false, nullable: false,
		properties: { statusToken: { type: 'string', optional: false } },
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: { id: statusCredentials.id, password: { type: 'string', maxLength: 1024 } },
	required: ['id', 'password'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(deletion: DeleteAccountService) {
		super(meta, paramDef, async ps => {
			const statusToken = await deletion.login(ps.id, ps.password);
			if (statusToken == null) throw new ApiError(meta.errors.invalidCredentials);
			return { statusToken };
		});
	}
}
