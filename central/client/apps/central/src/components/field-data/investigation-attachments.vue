<!-- Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0. -->
<template>
  <section class="investigation-attachments" aria-label="Investigation attachments">
    <h4>Attachments</h4>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <button type="button" class="btn btn-default" :disabled="busy" @click="refresh">{{ items == null ? 'Load attachments' : 'Refresh attachments' }}</button>
    <template v-if="items != null">
      <p v-if="items.length === 0">No files attached.</p>
      <ul v-else>
        <li v-for="item in items" :key="item.id">
          <button type="button" class="btn btn-link" :disabled="busy" @click="download(item)">Download {{ item.name }}</button>
          <span>{{ $n(item.size) }} bytes · {{ item.addedByName ?? 'Unavailable user' }} · <record-date-time :iso="item.addedAt"/></span>
          <strong v-if="item.reviewDue"> · Due for retention review</strong>
          <span v-else-if="item.nextReviewDate"> · Next review {{ item.nextReviewDate }} UTC</span>
          <button v-if="item.reviewDue && reviewId !== item.id" type="button" class="btn btn-link" :disabled="busy" @click="startReview(item)">Keep {{ item.name }}</button>
          <form v-if="reviewId === item.id" @submit.prevent="review(item)">
            <label>Next review date (UTC) <input v-model="nextReviewDate" required type="date" class="form-control" :disabled="busy"></label>
            <label>Reason for keeping the file <textarea v-model.trim="keepReason" required maxlength="2000" class="form-control" :disabled="busy"></textarea></label>
            <button type="submit" class="btn btn-primary" :disabled="busy || !nextReviewDate || !keepReason">Save retention decision</button>
            <button type="button" class="btn btn-link" :disabled="busy" @click="reviewId = null">Cancel retention review</button>
          </form>
          <template v-if="open">
            <button v-if="removeId !== item.id" type="button" class="btn btn-link" :disabled="busy" @click="removeId = item.id">Remove {{ item.name }}</button>
            <template v-else>
              <button type="button" class="btn btn-danger" :disabled="busy" @click="remove(item)">Confirm removal</button>
              <button type="button" class="btn btn-link" :disabled="busy" @click="removeId = null">Cancel removal</button>
            </template>
          </template>
        </li>
      </ul>
      <form v-if="open && items.length < maxFiles" @submit.prevent="upload">
        <label>Evidence file
          <input ref="input" type="file" :disabled="busy" @change="chooseFile">
        </label>
        <p>Up to {{ maxBytes / 1048576 }} MiB per file and {{ maxFiles }} files per investigation.</p>
        <button type="submit" class="btn btn-primary" :disabled="busy || !selection">Attach file</button>
      </form>
    </template>
  </section>
</template>

<script setup>
import { onBeforeUnmount, ref } from 'vue';
import RecordDateTime from '../date-time.vue';
import useRequest from '../../composables/request';

const props = defineProps({
  projectId: { type: [String, Number], required: true },
  investigationId: { type: String, required: true },
  open: { type: Boolean, required: true }
});
const emit = defineEmits(['changed']);
const { request } = useRequest();
const items = ref(null);
const maxBytes = ref(0);
const maxFiles = ref(0);
const input = ref(null);
const selection = ref(null);
const removeId = ref(null);
const reviewId = ref(null);
const nextReviewDate = ref('');
const keepReason = ref('');
const busy = ref(false);
const error = ref('');
const notice = ref('');
let disposed = false;
onBeforeUnmount(() => { disposed = true; });

const base = () => `/v1/projects/${props.projectId}/investigations/${encodeURIComponent(props.investigationId)}/attachments`;
const fetchItems = async () => {
  const { data } = await request({ method: 'GET', url: base(), alert: false });
  if (!Array.isArray(data?.items)) throw new Error('Unexpected response');
  items.value = data.items;
  maxBytes.value = data.maxBytes;
  maxFiles.value = data.maxFiles;
};
const refresh = async () => {
  busy.value = true;
  error.value = '';
  try { await fetchItems(); reviewId.value = null; } catch { error.value = 'Attachments could not be loaded. Try again.'; } finally { busy.value = false; }
};
const chooseFile = event => {
  const file = event.target.files[0];
  selection.value = null;
  error.value = '';
  notice.value = '';
  if (!file) return;
  if (file.size < 1 || file.size > maxBytes.value) {
    error.value = `Choose a non-empty file up to ${maxBytes.value / 1048576} MiB.`;
    return;
  }
  selection.value = { id: crypto.randomUUID(), file };
};
const mutate = async (options, message, failedMessage) => {
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    const { data } = await request({ ...options, alert: false });
    if (disposed) return;
    selection.value = null;
    if (input.value) input.value.value = '';
    removeId.value = null;
    reviewId.value = null;
    notice.value = options.method === 'PUT' && data.removed ? 'That upload was already removed.' : message;
    emit('changed');
    try { await fetchItems(); } catch {
      items.value = null;
      error.value = 'The change was saved, but the attachment list could not be refreshed.';
    }
  } catch { error.value = failedMessage; } finally { busy.value = false; }
};
const upload = () => {
  if (busy.value || !props.open || !selection.value) return;
  const { id, file } = selection.value;
  mutate({
    method: 'PUT', url: `${base()}/${id}`, data: file,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Attachment-Name': encodeURIComponent(file.name) }
  }, 'Attachment added.', 'The attachment could not be uploaded. Check that the case is open and try again.');
};
const remove = item => {
  if (busy.value || !props.open) return;
  mutate({ method: 'DELETE', url: `${base()}/${item.id}` }, 'Attachment removed.', 'The attachment could not be removed. Try again.');
};
const startReview = item => {
  reviewId.value = item.id;
  nextReviewDate.value = '';
  keepReason.value = '';
  error.value = '';
  notice.value = '';
};
const review = item => {
  if (busy.value || !item.reviewDue) return;
  mutate(
    { method: 'POST', url: `${base()}/${item.id}/review`, data: { nextReviewDate: nextReviewDate.value, reason: keepReason.value } },
    'Retention decision recorded.',
    'The retention decision could not be saved. Check the date or refresh the attachments and try again.'
  );
};
const download = async item => {
  busy.value = true;
  error.value = '';
  try {
    const { data } = await request({ method: 'GET', url: `${base()}/${item.id}`, responseType: 'blob', alert: false });
    if (disposed) return;
    const url = URL.createObjectURL(data);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = item.name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch { error.value = 'The attachment could not be downloaded. Refresh to check whether it is still available.'; } finally { busy.value = false; }
};
</script>

<style scoped>
.investigation-attachments { margin-block: 16px; overflow-wrap: anywhere; }
.investigation-attachments .btn { white-space: normal; }
.investigation-attachments input { max-width: 100%; }
</style>
