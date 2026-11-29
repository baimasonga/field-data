<!-- Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0. -->
<template>
  <details class="attachment-review" @toggle="onToggle">
    <summary>Attachment retention review</summary>
    <p v-if="error" role="alert">{{ error }}</p>
    <button type="button" class="btn btn-default" :disabled="busy" @click="load">Refresh retention review</button>
    <template v-if="review">
      <form @submit.prevent="save">
        <label>Review period in days
          <input v-model.number="days" type="number" min="1" max="3650" step="1" class="form-control">
        </label>
        <p>Leave empty to turn off retention review. Files become due based on upload time. Reviewers decide whether to remove them.</p>
        <label>Reason for changing the review period
          <input v-model.trim="reason" type="text" maxlength="2000" required class="form-control">
        </label>
        <button type="submit" class="btn btn-primary" :disabled="busy || !reason || (days || null) === review.days">Save review period</button>
      </form>
      <p v-if="review.days == null">Retention review is off.</p>
      <p v-else-if="review.items.length === 0">No active attachments are due for review.</p>
      <ul v-else>
        <li v-for="item in review.items" :key="item.id">
          <button type="button" class="btn btn-link" @click="emit('open', item.id)">{{ item.title }}</button>
          · {{ item.dueFiles }} due · {{ item.status === 'open' ? 'Open' : 'Closed' }}
        </li>
      </ul>
      <p v-if="review.truncated">Showing the 100 investigations with the oldest files due for review.</p>
    </template>
  </details>
</template>

<script setup>
import { ref } from 'vue';
import useRequest from '../../composables/request';

const props = defineProps({ projectId: { type: [String, Number], required: true } });
const emit = defineEmits(['open']);
const { request } = useRequest();
const review = ref(null);
const days = ref('');
const reason = ref('');
const busy = ref(false);
const error = ref('');
const url = () => `/v1/projects/${props.projectId}/investigations/attachment-review`;
const refresh = async () => {
  const { data } = await request({ method: 'GET', url: url(), alert: false });
  if (!Array.isArray(data?.items)) throw new Error('Unexpected response');
  review.value = data;
  days.value = data.days ?? '';
  reason.value = '';
};
const load = async () => {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try { await refresh(); } catch { error.value = 'Retention review could not be loaded. Try refreshing.'; } finally { busy.value = false; }
};
const onToggle = event => {
  if (event.target.open) load();
};
const save = async () => {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await request({
      method: 'PUT', url: url(), data: {
        days: days.value === '' ? null : days.value, expectedDays: review.value.days, reason: reason.value
      }, alert: false
    });
    await refresh();
  } catch (e) {
    error.value = e?.response?.status === 412 ? 'Someone changed the review period. Refresh before trying again.'
      : 'The review period could not be saved. Try refreshing.';
  } finally { busy.value = false; }
};
</script>

<style scoped>
.attachment-review { margin-block: 16px; overflow-wrap: anywhere; }
summary { cursor: pointer; font-weight: bold; }
form { margin-block: 12px; }
label { display: block; max-width: 30rem; margin-block: 8px; }
</style>
