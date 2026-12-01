/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { MiDeletionRequest } from './DeletionRequest.js';

export const deletionDeliveryStates = ['checking', 'pending', 'accepted', 'confirmed', 'rejected', 'failed'] as const;
export type DeletionDeliveryState = typeof deletionDeliveryStates[number];

@Entity('deletion_delivery')
@Index('IDX_deletion_delivery_request', ['requestId'])
@Index('IDX_deletion_delivery_run', ['runAt'])
export class MiDeletionDelivery {
	@PrimaryColumn('uuid')
	public id: string;

	@Column('uuid')
	public requestId: string;

	@ManyToOne(() => MiDeletionRequest, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'requestId' })
	public request: MiDeletionRequest;

	@Column('text', { nullable: true })
	public submittedUrl: string | null;

	@Column('text', { nullable: true })
	public objectUri: string | null;

	@Column('text', { nullable: true })
	public inbox: string | null;

	@Column('varchar', { length: 16 })
	public state: DeletionDeliveryState;

	@Column('text', { nullable: true })
	public reason: string | null;

	@Column('timestamptz')
	public updatedAt: Date;

	@Column('timestamptz', { nullable: true })
	public runAt: Date | null;

	@Column('integer', { default: 0 })
	public attempts: number;
}
