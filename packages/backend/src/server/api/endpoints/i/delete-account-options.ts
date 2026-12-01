/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import { DeleteAccountService } from '@/core/DeleteAccountService.js';
import { Endpoint } from '@/server/api/endpoint-base.js';

export const meta = {
	tags: ['account'],
	requireCredential: true,
	secure: true,
	res: {
		type: 'object',
		optional: false, nullable: false,
		properties: {
			waitDays: { type: 'integer', optional: false },
			signingKeyRetentionDays: { type: 'integer', optional: false },
			resendCutoffHours: { type: 'integer', optional: false },
			hasSigningKey: { type: 'boolean', optional: false },
		},
	},
} as const;

export const paramDef = { type: 'object', properties: {}, required: [] } as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(deletion: DeleteAccountService) {
		super(meta, paramDef, async (_, me) => await deletion.options(me.id));
	}
}
