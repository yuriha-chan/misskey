/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import * as Redis from 'ioredis';
import * as nodeCrypto from 'crypto';
import type { MiUser } from '@/models/User.js';
import type { UserKeypairsRepository } from '@/models/_.js';
import type { MiUserKeypair } from '@/models/UserKeypair.js';
import { DI } from '@/di-symbols.js';
import { bindThis } from '@/decorators.js';

@Injectable()
export class UserKeypairService {
	constructor(
		@Inject(DI.redis)
		private redisClient: Redis.Redis,

		@Inject(DI.userKeypairsRepository)
		private userKeypairsRepository: UserKeypairsRepository,
	) {
	}

	@bindThis
	public async invalidate(userId: MiUser['id']): Promise<void> {
		await this.redisClient.del(`kvcache:userKeypair:v2:${userId}`);
	}

	@bindThis
	public async getUserKeypair(userId: MiUser['id']): Promise<MiUserKeypair> {
		const keyPair = await this.userKeypairsRepository.findOneByOrFail({ userId });

		// migrate PKCS#1 => PKCS#8. legacy misskey generated PKCS#1 but slacc only accepts PKCS#8
		if (keyPair.privateKey.includes('-----BEGIN RSA PRIVATE KEY-----')) {
			const pkcs8Key = nodeCrypto.createPrivateKey({ key: keyPair.privateKey, format: 'pem', type: 'pkcs1' }).export({ format: 'pem', type: 'pkcs8' });
			keyPair.privateKey = pkcs8Key;
			void this.userKeypairsRepository.update(userId, { privateKey: pkcs8Key });
		}

		return keyPair;
	}
}
