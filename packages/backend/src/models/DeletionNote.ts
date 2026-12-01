/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { id } from './util/id.js';
import { MiDeletionRequest } from './DeletionRequest.js';

@Entity('deletion_note')
export class MiDeletionNote {
	@PrimaryColumn('uuid')
	public requestId: string;

	@ManyToOne(() => MiDeletionRequest, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'requestId' })
	public request: MiDeletionRequest;

	@PrimaryColumn(id())
	public noteId: string;
}
