/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Endpoints } from 'misskey-js';

export function downloadDeletionReceipt(acceptance: Pick<Endpoints['i/delete-account']['res'], 'id' | 'receipt'>): void {
	const blob = new Blob([JSON.stringify(acceptance.receipt, null, 2) + '\n'], { type: 'application/json' });
	const url = URL.createObjectURL(blob);
	const link = window.document.createElement('a');
	link.href = url;
	link.download = `account-deletion-${acceptance.id}.json`;
	link.click();
	window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
