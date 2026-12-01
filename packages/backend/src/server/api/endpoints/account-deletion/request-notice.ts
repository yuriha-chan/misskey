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
	sensitiveParams: ['statusToken', 'url'],
	requireCredential: false,
	limit: { duration: 60_000, max: 10 },
	errors: {
		authentication: invalidDeletionSession,
		closed: {
			message: 'This deletion request is no longer accepting notice requests.',
			code: 'DELETION_NOTICE_CLOSED',
			id: 'e526d62a-cc24-4050-a580-b67a0b368d9b',
		},
		url: {
			message: 'A remote HTTPS URL is required.',
			code: 'DELETION_NOTICE_INVALID_URL',
			id: '02961da6-fe61-47c8-b05e-12d765adf106',
		},
		limit: {
			message: 'The limit of submitted URLs has been reached.',
			code: 'DELETION_NOTICE_URL_LIMIT',
			id: '03d8779c-e28f-4aa0-8169-35a7306d5a92',
		},
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: { ...statusCredentials, url: { type: 'string', minLength: 1, maxLength: 2048 } },
	required: ['id', 'statusToken', 'url'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(deletion: DeleteAccountService) {
		super(meta, paramDef, async ps => {
			const result = await deletion.submitUrl(ps.id, ps.statusToken, ps.url);
			if (result !== 'ok') throw new ApiError(meta.errors[result]);
		});
	}
}
