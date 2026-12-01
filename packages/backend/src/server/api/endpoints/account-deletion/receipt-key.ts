/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import { DeleteAccountService } from '@/core/DeleteAccountService.js';
import { Endpoint } from '@/server/api/endpoint-base.js';

export const meta = {
	tags: ['account'],
	requireCredential: false,
	allowGet: true,
	cacheSec: 180,
	res: { type: 'object', optional: false, properties: { publicKey: { type: 'string', optional: false } } },
} as const;

export const paramDef = { type: 'object', properties: {}, required: [] } as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(deletion: DeleteAccountService) {
		super(meta, paramDef, async () => ({ publicKey: await deletion.receiptPublicKey() }));
	}
}
