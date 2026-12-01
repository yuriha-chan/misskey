/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Column, Entity, Index, PrimaryColumn } from 'typeorm';
import { id } from './util/id.js';

export const deletionSteps = ['notes', 'drive', 'pages', 'publishedContent', 'account', 'signingKey', 'statusAccess'] as const;
export type DeletionStep = typeof deletionSteps[number];
export const deletionProgressStates = ['waiting', 'scheduled', 'running', 'intervention', 'completed'] as const;

export function summarizeDeletionProgress(request: MiDeletionRequest) {
	const steps = deletionSteps.filter(step => step !== 'signingKey' || request.keyExpiresAt != null);
	const currentStep = steps.find(step => request.progress[step]?.completedAt == null);
	return steps.map(step => {
		const progress = request.progress[step];
		const state: typeof deletionProgressStates[number] =
			progress?.completedAt != null ? 'completed'
			: step === currentStep && (request.paused || request.failure != null) ? 'intervention'
			: progress?.startedAt != null ? 'running'
			: step === 'signingKey' ? 'scheduled'
			: 'waiting';
		return {
			step, state,
			startedAt: progress?.startedAt ?? null,
			completedAt: progress?.completedAt ?? null,
			deleted: progress?.deleted ?? null,
			total: progress?.total ?? null,
		};
	});
}

export type DeletionProgress = {
	startedAt: string | null;
	completedAt: string | null;
	total: number | null;
	deleted: number | null;
};

@Entity('deletion_request')
@Index('IDX_deletion_request_run', ['runAt'])
@Index('IDX_deletion_request_expiry', ['expiresAt'])
export class MiDeletionRequest {
	@PrimaryColumn('uuid')
	public id: string;

	@Index('IDX_deletion_request_user', { unique: true })
	@Column(id())
	public userId: string;

	@Column('varchar', { length: 512, nullable: true })
	public actorUri: string | null;

	@Column('boolean')
	public soft: boolean;

	@Column('timestamptz')
	public acceptedAt: Date;

	@Column('timestamptz')
	public eraseAt: Date;

	@Column('timestamptz', { nullable: true })
	public resendUntil: Date | null;

	@Column('timestamptz', { nullable: true })
	public keyExpiresAt: Date | null;

	@Column('text', { nullable: true, select: false })
	public privateKey: string | null;

	@Column('text', { nullable: true })
	public publicKey: string | null;

	@Column('text', { nullable: true, select: false })
	public passwordHash: string | null;

	@Column('text', { nullable: true, select: false })
	public email: string | null;

	@Column('timestamptz', { nullable: true })
	public receiptEmailRunAt: Date | null;

	@Column('text', { nullable: true, select: false })
	public statusTokenHash: string | null;

	@Column('timestamptz', { nullable: true })
	public statusTokenExpiresAt: Date | null;

	@Column('jsonb', { default: {} })
	public progress: Partial<Record<DeletionStep, DeletionProgress>>;

	@Column('timestamptz', { nullable: true })
	public runAt: Date | null;

	@Column('integer', { default: 0 })
	public failures: number;

	@Column('boolean', { default: false })
	public paused: boolean;

	@Column('text', { nullable: true })
	public failure: string | null;

	@Column('timestamptz', { nullable: true })
	public completedAt: Date | null;

	@Column('timestamptz', { nullable: true })
	public expiresAt: Date | null;
}
