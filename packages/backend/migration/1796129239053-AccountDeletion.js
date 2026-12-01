/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class AccountDeletion1796129239053 {
	name = 'AccountDeletion1796129239053';

	async up(queryRunner) {
		await queryRunner.query(`CREATE TABLE "deletion_request" (
			"id" uuid NOT NULL, "userId" varchar(32) NOT NULL, "actorUri" varchar(512), "soft" boolean NOT NULL,
			"acceptedAt" timestamptz NOT NULL, "eraseAt" timestamptz NOT NULL, "resendUntil" timestamptz,
			"keyExpiresAt" timestamptz, "privateKey" text, "publicKey" text, "passwordHash" text, "email" text,
			"statusTokenHash" text, "statusTokenExpiresAt" timestamptz,
			"receiptEmailRunAt" timestamptz, "progress" jsonb NOT NULL DEFAULT '{}'::jsonb, "runAt" timestamptz, "failures" integer NOT NULL DEFAULT 0,
			"paused" boolean NOT NULL DEFAULT false, "failure" text, "completedAt" timestamptz, "expiresAt" timestamptz,
			CONSTRAINT "PK_efee984187919e2ea26373a513a" PRIMARY KEY ("id")
		)`);
		await queryRunner.query('CREATE UNIQUE INDEX "IDX_deletion_request_user" ON "deletion_request" ("userId")');
		await queryRunner.query('CREATE INDEX "IDX_deletion_request_run" ON "deletion_request" ("runAt")');
		await queryRunner.query('CREATE INDEX "IDX_deletion_request_expiry" ON "deletion_request" ("expiresAt")');
		await queryRunner.query(`CREATE TABLE "deletion_delivery" (
			"id" uuid NOT NULL, "requestId" uuid NOT NULL,
			"submittedUrl" text, "objectUri" text, "inbox" text, "state" varchar(16) NOT NULL,
			"reason" text, "updatedAt" timestamptz NOT NULL, "runAt" timestamptz, "attempts" integer NOT NULL DEFAULT 0,
			CONSTRAINT "PK_38c45727bab0560e11f0db063ef" PRIMARY KEY ("id"),
			CONSTRAINT "FK_a64fe63f5026e82fbc98f652a36" FOREIGN KEY ("requestId") REFERENCES "deletion_request"("id") ON DELETE CASCADE
		)`);
		await queryRunner.query('CREATE INDEX "IDX_deletion_delivery_request" ON "deletion_delivery" ("requestId")');
		await queryRunner.query('CREATE INDEX "IDX_deletion_delivery_run" ON "deletion_delivery" ("runAt")');
		await queryRunner.query(`CREATE TABLE "deletion_note" (
			"requestId" uuid NOT NULL, "noteId" varchar(32) NOT NULL,
			CONSTRAINT "PK_986c43c34a50c8ddac4e27c0d88" PRIMARY KEY ("requestId", "noteId"),
			CONSTRAINT "FK_a6f7bc0aaf8d9ea793911d05b25" FOREIGN KEY ("requestId") REFERENCES "deletion_request"("id") ON DELETE CASCADE
		)`);
		await queryRunner.query(`CREATE TABLE "deletion_receipt_key" (
			"purpose" varchar(16) NOT NULL, "publicKey" text NOT NULL, "privateKey" text NOT NULL,
			CONSTRAINT "PK_38fdf672484bb9edd04aee85964" PRIMARY KEY ("purpose")
		)`);
	}

	async down(queryRunner) {
		await queryRunner.query('DROP TABLE "deletion_receipt_key"');
		await queryRunner.query('DROP TABLE "deletion_note"');
		await queryRunner.query('DROP TABLE "deletion_delivery"');
		await queryRunner.query('DROP TABLE "deletion_request"');
	}
}
