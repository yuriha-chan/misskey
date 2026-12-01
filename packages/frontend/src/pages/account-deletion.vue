<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<PageWithHeader :actions="[]" :tabs="[]">
	<div class="_spacer" style="--MI_SPACER-w: 700px; --MI_SPACER-min: 16px; --MI_SPACER-max: 32px;">
		<form v-if="status == null" class="_gaps_m" @submit.prevent="signin">
			<MkInput v-model="requestId" :ariaLabel="t.receiptNumber" required>
				<template #label>{{ t.receiptNumber }}</template>
			</MkInput>
			<MkInput v-model="password" :ariaLabel="i18n.ts.password" type="password" autocomplete="current-password" required>
				<template #label>{{ i18n.ts.password }}</template>
			</MkInput>
			<MkButton type="submit" primary :disabled="busy">{{ i18n.ts.login }}</MkButton>
			<MkInfo v-if="error" role="status" warn>{{ error }}</MkInfo>
		</form>
		<div v-else class="_gaps_m">
			<dl :class="$style.details">
				<dt>{{ t.receiptNumber }}</dt><dd>{{ status.id }}</dd>
				<dt>{{ t.acceptedAt }}</dt><dd><MkTime :time="status.acceptedAt" mode="detail"/></dd>
				<dt>{{ t.eraseAt }}</dt><dd><MkTime :time="status.eraseAt" mode="detail"/></dd>
			</dl>
			<MkInfo v-if="status.delayed" warn>{{ t.delayed }}</MkInfo>

			<section class="_gaps_s">
				<h2>{{ t.progress }}</h2>
				<ul :class="$style.items">
					<li v-for="row in status.progress" :key="row.step" :class="$style.row">
						<strong>{{ t._steps[row.step] }}</strong>
						<span>{{ t._states[row.state] }}</span>
						<span v-if="row.completedAt">{{ t.completed }} <MkTime :time="row.completedAt" mode="detail"/></span>
						<span v-else-if="row.startedAt">{{ t.startedAt }} <MkTime :time="row.startedAt" mode="detail"/></span>
						<span v-else-if="row.step === 'signingKey' && status.keyExpiresAt">{{ t.scheduled }} <MkTime :time="status.keyExpiresAt" mode="detail"/></span>
						<span v-if="row.deleted != null && row.total != null">{{ row.deleted }} / {{ row.total }}</span>
					</li>
				</ul>
			</section>

			<MkButton @click="downloadDeletionReceipt(status)">{{ t.downloadReceipt }}</MkButton>
			<MkButton :disabled="busy" @click="refresh">{{ i18n.ts.update }}</MkButton>
			<MkButton v-if="status.contactEmail" type="a" :href="contactUrl">{{ t.contact }}</MkButton>

			<section v-if="status.resendUntil" class="_gaps_s">
				<h2>{{ t.requestNotice }}</h2>
				<p>{{ t.noticeUntil }} <MkTime :time="status.resendUntil" mode="detail"/></p>
				<form v-if="canSubmit" class="_gaps_s" @submit.prevent="submit">
					<MkInput v-model="url" :ariaLabel="t.noticeUrl" type="url" required>
						<template #label>{{ t.noticeUrl }}</template>
						<template #caption>{{ t.noticeExplanation }}</template>
					</MkInput>
					<MkButton type="submit" primary :disabled="busy">{{ i18n.ts.send }}</MkButton>
				</form>
				<p v-else>{{ t.noticeClosed }}</p>
				<ul v-if="status.deliveries.length > 0" :class="$style.items">
					<li v-for="delivery in status.deliveries" :key="delivery.id" :class="$style.row">
						<strong>{{ delivery.url }}</strong>
						<span>{{ t._deliveries[delivery.state] }}</span>
						<span v-if="delivery.reason">{{ deliveryReason(delivery.reason) }}</span>
						<MkTime :time="delivery.updatedAt" mode="detail"/>
					</li>
				</ul>
			</section>
			<MkInfo v-if="error" role="status" warn>{{ error }}</MkInfo>
		</div>
	</div>
</PageWithHeader>
</template>

<script lang="ts" setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import type { Endpoints } from 'misskey-js';
import MkButton from '@/components/MkButton.vue';
import MkInfo from '@/components/MkInfo.vue';
import MkInput from '@/components/MkInput.vue';
import { i18n } from '@/i18n.js';
import { definePage } from '@/page.js';
import { misskeyApi } from '@/utility/misskey-api.js';
import { downloadDeletionReceipt } from '@/utility/account-deletion.js';

const props = defineProps<{ id?: string }>();
const t = i18n.ts._accountDelete;

const requestId = ref(props.id ?? '');
const password = ref('');
const statusToken = ref('');
const status = ref<Endpoints['account-deletion/status']['res'] | null>(null);
const url = ref('');
const error = ref('');
const busy = ref(false);
const now = ref(Date.now());

const canSubmit = computed(() => status.value?.resendUntil != null && Date.parse(status.value.resendUntil) > now.value);
const contactUrl = computed(() => status.value?.contactEmail
	? `mailto:${encodeURIComponent(status.value.contactEmail)}?subject=${encodeURIComponent(`${t.contact} ${status.value.id}`)}`
	: undefined);

async function signin() {
	busy.value = true;
	error.value = '';
	try {
		const result = await misskeyApi('account-deletion/signin', { id: requestId.value.trim(), password: password.value }, null);
		statusToken.value = result.statusToken;
		await loadStatus();
	} catch {
		error.value = t.signinFailed;
	} finally {
		password.value = '';
		busy.value = false;
	}
}

async function loadStatus() {
	status.value = await misskeyApi('account-deletion/status', { id: requestId.value.trim(), statusToken: statusToken.value }, null);
}

function showError(cause: unknown) {
	if (cause != null && typeof cause === 'object' && 'code' in cause && cause.code === 'INVALID_DELETION_SESSION') {
		status.value = null;
		statusToken.value = '';
		error.value = t.sessionEnded;
	} else {
		error.value = i18n.ts.somethingHappened;
	}
}

async function refresh() {
	if (busy.value || !statusToken.value) return;
	busy.value = true;
	error.value = '';
	try {
		await loadStatus();
	} catch (cause) {
		showError(cause);
	} finally {
		busy.value = false;
	}
}

async function submit() {
	busy.value = true;
	error.value = '';
	try {
		await misskeyApi('account-deletion/request-notice', { id: requestId.value.trim(), statusToken: statusToken.value, url: url.value }, null);
		url.value = '';
		await loadStatus();
	} catch (cause) {
		showError(cause);
	} finally {
		busy.value = false;
	}
}

let timer: number;
onMounted(() => {
	timer = window.setInterval(() => {
		now.value = Date.now();
		void refresh();
	}, 20_000);
});
onUnmounted(() => window.clearInterval(timer));

function deliveryReason(reason: string) {
	return Object.hasOwn(t._deliveryReasons, reason)
		? t._deliveryReasons[reason as keyof typeof t._deliveryReasons]
		: i18n.ts.somethingHappened;
}

definePage(() => ({
	title: t.statusPage,
	icon: 'ti ti-user-x',
}));
</script>

<style lang="scss" module>
.details {
	display: grid;
	grid-template-columns: auto minmax(0, 1fr);
	gap: 8px 16px;

	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
}

.items {
	padding-inline-start: 1.4em;
}

.row {
	margin-block: 12px;
	overflow-wrap: anywhere;

	> span {
		margin-inline-start: 8px;
	}
}
</style>
