<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div class="_spacer" style="--MI_SPACER-w: 700px; --MI_SPACER-min: 16px; --MI_SPACER-max: 32px;">
	<div v-if="accepted" class="_gaps_m">
		<MkInfo>{{ t.accepted }}</MkInfo>
		<MkKeyValue>
			<template #key>{{ t.receiptNumber }}</template>
			<template #value>{{ accepted.id }}</template>
		</MkKeyValue>
		<MkKeyValue>
			<template #key>{{ t.receiptAt }}</template>
			<template #value><MkTime :time="accepted.acceptedAt" mode="detail"/></template>
		</MkKeyValue>
		<MkKeyValue>
			<template #key>{{ t.eraseAt }}</template>
			<template #value><MkTime :time="accepted.eraseAt" mode="detail"/></template>
		</MkKeyValue>
		<MkKeyValue v-if="accepted.keyExpiresAt">
			<template #key>{{ t.signingKey }}</template>
			<template #value>
				{{ accepted.resendUntil ? t.keepKey : t.eraseKey }}
				<template v-if="accepted.resendUntil"><MkTime :time="accepted.keyExpiresAt" mode="detail"/></template>
			</template>
		</MkKeyValue>
		<MkButton @click="downloadDeletionReceipt(accepted!)">{{ t.downloadReceipt }}</MkButton>
		<MkButton primary type="a" :href="accepted.statusUrl" @click.prevent="openStatus">{{ t.statusPage }}</MkButton>
	</div>
	<div v-else-if="options" class="_gaps_m">
		<MkInfo warn>{{ t.stopImmediately }}</MkInfo>
		<p>{{ i18n.tsx._accountDelete.waitDays({ days: options.waitDays }) }}</p>
		<p>{{ t.statusPassword }}</p>
		<template v-if="options.hasSigningKey">
			<MkSelect v-model="keyPolicy" :items="keyOptions">
				<template #label>{{ t.signingKey }}</template>
			</MkSelect>
			<p>{{ t.eraseKeyDescription }}</p>
			<p>{{ i18n.tsx._accountDelete.keepKeyDescription({ days: options.signingKeyRetentionDays, hours: options.resendCutoffHours }) }}</p>
		</template>
		<MkButton danger :disabled="busy" @click="confirm">{{ t.requestAccountDelete }}</MkButton>
	</div>
	<MkError v-else-if="failed" @retry="load"/>
	<MkLoading v-else/>
</div>
</template>

<script lang="ts" setup>
import { onMounted, ref } from 'vue';
import type { Endpoints } from 'misskey-js';
import MkButton from '@/components/MkButton.vue';
import MkInfo from '@/components/MkInfo.vue';
import MkKeyValue from '@/components/MkKeyValue.vue';
import type { MkSelectItem } from '@/components/MkSelect.vue';
import MkSelect from '@/components/MkSelect.vue';
import { definePage } from '@/page.js';
import { i18n } from '@/i18n.js';
import * as os from '@/os.js';
import { signout } from '@/signout.js';
import { misskeyApi } from '@/utility/misskey-api.js';
import { downloadDeletionReceipt } from '@/utility/account-deletion.js';

const t = i18n.ts._accountDelete;
const options = ref<Endpoints['i/delete-account-options']['res'] | null>(null);
const accepted = ref<Endpoints['i/delete-account']['res'] | null>(null);
const keyPolicy = ref<'erase' | 'retain'>('erase');
const keyOptions: MkSelectItem<'erase' | 'retain'>[] = [
	{ value: 'erase', label: t.eraseKey },
	{ value: 'retain', label: t.keepKey },
];
const failed = ref(false);
const busy = ref(false);

async function load() {
	failed.value = false;
	try {
		options.value = await misskeyApi('i/delete-account-options');
	} catch {
		failed.value = true;
	}
}

onMounted(load);

async function confirm() {
	busy.value = true;
	try {
		const auth = await os.authenticateDialog();
		if (auth.canceled) return;
		accepted.value = await misskeyApi('i/delete-account', {
			password: auth.result.password,
			token: auth.result.token,
			retainKey: keyPolicy.value === 'retain',
		});
	} catch (error) {
		os.alert({ type: 'error', text: i18n.ts.somethingHappened });
	} finally {
		busy.value = false;
	}
}

async function openStatus() {
	if (accepted.value == null) return;
	await signout(true, new URL(accepted.value.statusUrl).pathname);
}

definePage(() => ({
	title: t.accountDelete,
	icon: 'ti ti-user-x',
}));
</script>
