/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { deletionProgressStates, deletionSteps } from '@/models/DeletionRequest.js';
import { deletionDeliveryStates } from '@/models/DeletionDelivery.js';

export const receiptSchema = {
	type: 'object',
	optional: false,
	nullable: false,
	properties: {
		algorithm: { type: 'string', optional: false, enum: ['Ed25519'] },
		payload: { type: 'string', optional: false },
		signature: { type: 'string', optional: false },
	},
} as const;

export const deletionAcceptance = {
	id: { type: 'string', optional: false, format: 'uuid' },
	acceptedAt: { type: 'string', optional: false, format: 'date-time' },
	eraseAt: { type: 'string', optional: false, format: 'date-time' },
	keyExpiresAt: { type: 'string', optional: false, format: 'date-time', nullable: true },
	resendUntil: { type: 'string', optional: false, format: 'date-time', nullable: true },
	statusUrl: { type: 'string', optional: false },
	receipt: receiptSchema,
} as const;

export const requestIdParam = {
	type: 'string', pattern: '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$',
} as const;

export const statusCredentials = {
	id: requestIdParam,
	statusToken: { type: 'string', minLength: 43, maxLength: 43 },
} as const;

export const invalidDeletionSession = {
	message: 'The deletion status credentials are invalid or expired.',
	code: 'INVALID_DELETION_SESSION',
	id: '1926f865-d6f7-4b8b-a55d-ab90ee361f55',
	httpStatusCode: 401,
} as const;

export const progressSchema = {
	type: 'array', optional: false,
	items: {
		type: 'object',
		properties: {
			step: { type: 'string', optional: false, enum: deletionSteps },
			state: { type: 'string', optional: false, enum: deletionProgressStates },
			startedAt: { type: 'string', optional: false, format: 'date-time', nullable: true },
			completedAt: { type: 'string', optional: false, format: 'date-time', nullable: true },
			deleted: { type: 'integer', optional: false, nullable: true },
			total: { type: 'integer', optional: false, nullable: true },
		},
	},
} as const;

export const deliveryProperties = {
	id: { type: 'string', optional: false, format: 'uuid' },
	state: { type: 'string', optional: false, enum: deletionDeliveryStates },
	reason: { type: 'string', optional: false, nullable: true },
	updatedAt: { type: 'string', optional: false, format: 'date-time' },
} as const;
