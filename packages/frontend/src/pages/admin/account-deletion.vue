<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div class="_spacer" style="--MI_SPACER-w: 800px; --MI_SPACER-min: 16px; --MI_SPACER-max: 32px;">
	<div class="_gaps_m">
		<form class="_gaps_s" @submit.prevent="list(false)">
			<MkInput v-model="userId" :ariaLabel="t.accountId">
				<template #label>{{ t.accountId }}</template>
			</MkInput>
			<MkButton type="submit" primary :disabled="loading">{{ i18n.ts.search }}</MkButton>
		</form>
		<div v-for="request in requests" :key="request.id" class="_panel" :class="$style.request">
			<div class="_gaps_s">
				<strong>{{ request.id }}</strong>
				<div>{{ t.accountId }} {{ request.userId }}</div>
				<div>{{ t.receiptAt }} <MkTime :time="request.acceptedAt" mode="detail"/></div>
				<div>{{ t.eraseAt }} <MkTime :time="request.eraseAt" mode="detail"/></div>
				<div v-if="request.completedAt">{{ t.completed }} <MkTime :time="request.completedAt" mode="detail"/></div>
				<MkInfo v-else-if="request.paused || request.failure" warn>{{ t._states.intervention }}</MkInfo>
				<MkButton inline @click="inspect(request.id)">{{ i18n.ts.details }}</MkButton>
			</div>
			<div v-if="selected?.id === request.id" class="_gaps_s">
				<dl>
					<template v-for="progress in selected.progress" :key="progress.step">
						<dt>{{ t._steps[progress.step] }}</dt>
						<dd>
							{{ t._states[progress.state] }}
							<template v-if="progress.completedAt">{{ t.completed }} <MkTime :time="progress.completedAt" mode="detail"/></template>
							<template v-else-if="progress.startedAt">{{ t.startedAt }} <MkTime :time="progress.startedAt" mode="detail"/></template>
							<template v-if="progress.deleted != null && progress.total != null"> ({{ progress.deleted }} / {{ progress.total }})</template>
						</dd>
					</template>
				</dl>
				<MkButton
					v-if="!selected.completedAt"
					inline
					@click="inspect(request.id, selected.paused || selected.failure ? 'resume' : 'pause')"
				>
					{{ selected.paused || selected.failure ? t.resumeErasure : t.pauseErasure }}
				</MkButton>
				<div v-if="selected.deliveries.length > 0" class="_gaps_s">
					<h3>{{ t.deliveryResults }}</h3>
					<ul>
						<li v-for="delivery in selected.deliveries" :key="delivery.id">
							{{ delivery.submittedUrl ?? delivery.inbox }} · {{ t._deliveries[delivery.state] }}
							<MkTime :time="delivery.updatedAt" mode="detail"/>
						</li>
					</ul>
				</div>
				<MkButton v-if="selected.deliveries.length === 100" @click="inspect(request.id, 'inspect', offset + 100)">{{ i18n.ts.next }}</MkButton>
				<MkButton v-if="offset > 0" @click="inspect(request.id, 'inspect', offset - 100)">{{ i18n.ts.back }}</MkButton>
			</div>
		</div>
		<MkButton v-if="hasMore" :disabled="loading" @click="list(true)">{{ i18n.ts.loadMore }}</MkButton>
		<MkInfo v-if="error" warn role="status">{{ i18n.ts.somethingHappened }}</MkInfo>
	</div>
</div>
</template>

<script lang="ts" setup>
import { onMounted, ref } from 'vue';
import type { Endpoints } from 'misskey-js';
import MkButton from '@/components/MkButton.vue';
import MkInfo from '@/components/MkInfo.vue';
import MkInput from '@/components/MkInput.vue';
import { i18n } from '@/i18n.js';
import { definePage } from '@/page.js';
import { misskeyApi } from '@/utility/misskey-api.js';

type Inspection = Endpoints['admin/account-deletion']['res'];

const t = i18n.ts._accountDelete;
const userId = ref('');
const appliedUserId = ref('');
const loading = ref(false);
const requests = ref<Endpoints['admin/account-deletion-list']['res']>([]);
const selected = ref<Inspection | null>(null);
const offset = ref(0);
const hasMore = ref(false);
const error = ref(false);

async function list(append: boolean) {
	if (loading.value) return;
	loading.value = true;
	error.value = false;
	try {
		const filter = append ? appliedUserId.value : userId.value.trim();
		const rows = await misskeyApi('admin/account-deletion-list', {
			userId: filter || undefined,
			beforeId: append ? requests.value.at(-1)?.id : undefined,
			limit: 30,
		});
		requests.value = append ? [...requests.value, ...rows] : rows;
		appliedUserId.value = filter;
		hasMore.value = rows.length === 30;
	} catch {
		error.value = true;
	} finally {
		loading.value = false;
	}
}

async function inspect(id: string, action: 'inspect' | 'pause' | 'resume' = 'inspect', deliveryOffset = 0) {
	error.value = false;
	try {
		const result = await misskeyApi('admin/account-deletion', { id, action, deliveryOffset });
		selected.value = result;
		offset.value = deliveryOffset;
		const request = requests.value.find(row => row.id === id);
		if (request != null) {
			request.paused = result.paused;
			request.failure = result.failure;
			request.completedAt = result.completedAt;
		}
	} catch {
		error.value = true;
	}
}

onMounted(() => list(false));

definePage(() => ({
	title: t.manageErasure,
	icon: 'ti ti-user-x',
}));
</script>

<style lang="scss" module>
.request {
	padding: 16px;
	display: grid;
	gap: 12px;
	overflow-wrap: anywhere;
}
</style>
