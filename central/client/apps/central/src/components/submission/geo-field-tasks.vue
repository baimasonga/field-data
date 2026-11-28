<!-- Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0. -->
<template>
  <section aria-label="Field verification">
    <button v-if="!data" type="button" class="btn btn-default" :disabled="busy" @click="load">Load field verification</button>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="data">
      <h4>Field verification</h4>
      <p v-if="!data.canDispatch">To dispatch a visit, claim the current submission's review case from the form's Verification page.</p>
      <button type="button" class="btn btn-default" :disabled="busy" @click="load">Refresh field verification</button>
      <button v-if="data.items.length" type="button" class="btn btn-default" @click="download">Export field verification history</button>
      <ul v-if="data.items.length">
        <li v-for="task in data.items" :key="task.backcheckId">
          Candidate {{ task.candidateId }} · {{ task.status }}<span v-if="task.verdict"> · {{ task.verdict }} · {{ task.reason }}</span>
          <router-link v-if="task.responseInstanceId" :to="`/projects/${encodeURIComponent(projectId)}/forms/${encodeURIComponent(task.xmlFormId)}/submissions/${encodeURIComponent(task.responseInstanceId)}`">Open linked response</router-link>
          <template v-if="task.status === 'linked' && !task.verdict">
            <p v-if="!task.canRecordOutcome">The linked field response is unavailable for outcome review.</p>
            <form v-else-if="data.canReview" @submit.prevent="record(task)">
              <p>Inspect the linked response and its evidence in the form's Verification page before deciding.</p>
              <fieldset :disabled="busy || (pending != null && pending.url !== outcomePath(task))">
                <label>Field outcome <select v-model="draft(task).verdict" class="form-control">
                  <option value="inconclusive">Inconclusive</option><option value="confirmed">Confirmed</option><option value="refuted">Refuted</option>
                </select></label>
                <label>Field evidence and reasoning <textarea v-model.trim="draft(task).reason" class="form-control" minlength="10" maxlength="2000" required></textarea></label>
                <label><input v-model="draft(task).reviewedResponse" type="checkbox" required> I reviewed the independently collected response.</label>
              </fieldset>
              <button type="submit" class="btn btn-default" :disabled="busy || (pending != null && pending.url !== outcomePath(task))">Record field outcome</button>
            </form>
          </template>
        </li>
      </ul>
      <form v-if="data.canDispatch && candidates.length" @submit.prevent="dispatch">
        <fieldset :disabled="busy || pending != null">
          <label>Approved satellite candidate <select v-model.number="candidateId" class="form-control" required>
            <option disabled value="">Choose a candidate</option>
            <option v-for="candidate in candidates" :key="candidate.id" :value="candidate.id">Candidate {{ candidate.id }} · {{ candidate.kind }} · {{ candidate.areaM2 }} m²</option>
          </select></label>
          <label>Response form <select v-model="formId" class="form-control" required @change="collector = ''">
            <option disabled value="">Choose a form</option>
            <option v-for="form in forms" :key="form.xmlFormId" :value="form.xmlFormId">{{ form.name || form.xmlFormId }}</option>
          </select></label>
          <label>Independent collector <select v-model.number="collector" class="form-control" required>
            <option disabled value="">Choose a collector</option>
            <option v-for="assignee in assignees" :key="assignee.id" :value="assignee.id">{{ assignee.name }} · {{ assignee.pending }} open visits</option>
          </select></label>
        </fieldset>
        <p>Link the collected response from the review case after the visit. The assignment includes approximate navigation coordinates, the image interval, and a request for independent evidence.</p>
        <button type="submit" class="btn btn-primary" :disabled="busy || (pending != null && pending.url !== path)">Dispatch field visit</button>
      </form>
    </template>
  </section>
</template>
<script setup>
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import useRequest from '../../composables/request';
import { apiPaths } from '../../util/request';

const props = defineProps({
  path: { type: String, required: true },
  item: { type: Object, required: true },
  projectId: { type: String, required: true }
});
const { request } = useRequest();
const data = ref(null);
const forms = ref([]);
const busy = ref(false);
const error = ref('');
const candidateId = ref('');
const formId = ref('');
const collector = ref('');
const pending = ref(null);
const outcomes = reactive({});
let disposed = false;
onBeforeUnmount(() => { disposed = true; });
const draft = task => {
  if (!outcomes[task.backcheckId]) outcomes[task.backcheckId] = { verdict: 'inconclusive', reason: '', reviewedResponse: false };
  return outcomes[task.backcheckId];
};
const candidates = computed(() => props.item.result.candidates.filter(candidate =>
  props.item.reviews.find(review => review.candidateId === candidate.id)?.action === 'approve' &&
  !data.value?.items.some(task => task.candidateId === candidate.id && task.status !== 'cancelled')));
const assignees = computed(() => forms.value.find(form => form.xmlFormId === formId.value)?.assignees.filter(item => !item.original) ?? []);
const outcomePath = task => `${props.path}/${task.backcheckId}/outcome`;
const refresh = async () => {
  const value = (await request({ method: 'GET', url: props.path, alert: false })).data;
  const available = value.canDispatch ? (await request({
    method: 'GET', url: apiPaths.reviewCaseBackcheckForms(value.caseId), alert: false
  })).data : [];
  if (disposed) return;
  data.value = value;
  forms.value = available;
  if (!candidates.value.some(candidate => candidate.id === candidateId.value)) candidateId.value = '';
};
const load = async () => {
  pending.value = null;
  busy.value = true;
  error.value = '';
  try { await refresh(); } catch { error.value = 'Field verification could not be loaded.'; } finally { busy.value = false; }
};
const save = async (url, body) => {
  if (busy.value || (pending.value && pending.value.url !== url)) return;
  if (!pending.value) pending.value = { url, body: { ...body, requestId: crypto.randomUUID() } };
  busy.value = true;
  error.value = '';
  try {
    await request({ method: 'POST', url, data: pending.value.body, alert: false });
    if (disposed) return;
    pending.value = null;
    await refresh();
  } catch { error.value = 'The operation could not be confirmed. Retry the same request or refresh to check current access and state.'; } finally { busy.value = false; }
};
const download = () => {
  const record = {
    format: 'field-data.satellite-field-verification@1',
    analysisId: props.item.id,
    sourceFingerprint: props.item.sourceFingerprint,
    imageryMethod: props.item.result.method,
    fieldOutcomes: data.value.items
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'satellite-field-verification.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const dispatch = () => save(props.path, {
  candidateId: candidateId.value, revision: data.value.revision, assignedTo: collector.value, responseXmlFormId: formId.value
});
const record = task => save(outcomePath(task), draft(task));
</script>
<style scoped>
section { margin-block: 12px; }
label { display: block; margin-block: 8px; }
form { margin-block: 12px; }
</style>
