/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('deletion_receipt_key')
export class MiDeletionReceiptKey {
	@PrimaryColumn('varchar', { length: 16 })
	public purpose: string;

	@Column('text')
	public publicKey: string;

	@Column('text', { select: false })
	public privateKey: string;
}
