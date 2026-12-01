/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import bcrypt from 'bcryptjs';
import { Inject, Injectable } from '@nestjs/common';
import type { UserProfilesRepository } from '@/models/_.js';
import { deletionAcceptance } from '@/server/api/account-deletion-schema.js';
import { ApiError } from '@/server/api/error.js';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { DeleteAccountService } from '@/core/DeleteAccountService.js';
import { DI } from '@/di-symbols.js';
import { UserAuthService } from '@/core/UserAuthService.js';

export const meta = {
	tags: ['account'],
	sensitiveParams: ['password', 'token'],
	requireCredential: true,

	secure: true,
	allowSuspended: true,
	limit: { duration: 60_000, max: 5 },

	errors: {
		authenticationFailed: {
			message: 'The account credentials are invalid.',
			code: 'INVALID_ACCOUNT_CREDENTIALS',
			id: 'bfe1f333-1482-4dff-a68f-06503d5e6acd',
			httpStatusCode: 401,
		},
	},

	res: {
		type: 'object',
		optional: false, nullable: false,
		properties: deletionAcceptance,
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		password: { type: 'string' },
		token: { type: 'string', nullable: true },
		retainKey: { type: 'boolean', default: false },
	},
	required: ['password'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(
		@Inject(DI.userProfilesRepository)
		private userProfilesRepository: UserProfilesRepository,

		private userAuthService: UserAuthService,
		private deleteAccountService: DeleteAccountService,
	) {
		super(meta, paramDef, async (ps, me) => {
			const token = ps.token;
			const profile = await this.userProfilesRepository.findOneByOrFail({ userId: me.id });

			if (profile.password == null || !await bcrypt.compare(ps.password, profile.password)) {
				throw new ApiError(meta.errors.authenticationFailed);
			}

			const accepted = await this.deleteAccountService.findAcceptance(me.id, profile.password);
			if (accepted != null) return accepted;

			if (profile.twoFactorEnabled) {
				if (token == null) throw new ApiError(meta.errors.authenticationFailed);
				try {
					await this.userAuthService.twoFactorAuthenticate(profile, token);
				} catch {
					const accepted = await this.deleteAccountService.findAcceptance(me.id, profile.password);
					if (accepted != null) return accepted;
					throw new ApiError(meta.errors.authenticationFailed);
				}
			}

			const receipt = await this.deleteAccountService.deleteAccount(me, undefined, {
				passwordHash: profile.password, retainKey: ps.retainKey,
			});
			if (receipt == null) throw new Error('Missing account deletion receipt');
			return receipt;
		});
	}
}
