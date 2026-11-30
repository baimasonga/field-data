<!-- Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0. -->
<template>
  <div id="fd-review">
    <header>
      <h1>{{ $t('title') }}</h1>
      <p>{{ $t('subtitle') }}</p>
    </header>
    <loading :state="projects.initiallyLoading"/>
    <div v-if="loadFailed" role="alert">
      <p>{{ $t('loadFailed') }}</p>
      <button type="button" class="btn btn-default" @click="reload">{{ $t('retry') }}</button>
    </div>
    <template v-if="projects.dataExists">
      <p v-if="availableProjects.length === 0">{{ $t('noProjects') }}</p>
      <template v-else>
        <div class="review-scope">
          <label for="review-project">{{ $t('project') }}
            <select id="review-project" v-model="projectId" class="form-control">
              <option v-for="project of availableProjects" :key="project.id" :value="String(project.id)">
                {{ project.name }}
              </option>
            </select>
          </label>
          <label for="review-form">{{ $t('form') }}
            <select id="review-form" v-model="xmlFormId" class="form-control" :disabled="forms.length === 0">
              <option v-for="form of forms" :key="form.xmlFormId" :value="form.xmlFormId">
                {{ form.name || form.xmlFormId }}
              </option>
            </select>
          </label>
          <button type="button" class="btn btn-default" :disabled="projects.awaitingResponse" @click="reload">
            {{ $t('refresh') }}
          </button>
        </div>
        <div class="fd-review-layout">
          <nav class="fd-review-toc" :aria-label="$t('toc.label')">
            <template v-for="group of tocGroups" :key="group.key">
              <p class="fd-review-toc-heading">{{ group.label }}</p>
              <a v-for="item of group.items" :key="item.id" :href="`#${item.id}`"
                @click.prevent="jump(item.id)">{{ item.label }}</a>
            </template>
          </nav>
          <div class="fd-review-blocks">
            <section id="review-claims" class="fd-review-block">
              <!-- Only the claim queue needs a form; project-level panels stay available. -->
              <p v-if="forms.length === 0">{{ $t('noForms') }}</p>
              <submission-review-queue v-else :key="`${projectId}:${xmlFormId}`"
                :project-id="projectId" :xml-form-id="xmlFormId" :can-review="canReview"
                @asset-source="sourceClaimVersionId = $event"/>
            </section>
            <section v-if="projectId" id="review-findings" class="fd-review-block">
              <field-data-findings-inbox :key="`findings:${projectId}`" :project-id="projectId"/>
            </section>
            <section v-if="projectId" id="review-collectors" class="fd-review-block">
              <field-data-collector-groups :key="`collectors:${projectId}`" :project-id="projectId"
                :can-investigate="canManageProject" @investigate="investigationPrefill = $event"/>
            </section>
            <section v-if="projectId && canManageProject" id="review-investigations" class="fd-review-block">
              <field-data-investigations :key="`investigations:${projectId}`"
                :project-id="projectId" :prefill="investigationPrefill"/>
            </section>
            <section v-if="projectId" id="review-knowledge" class="fd-review-block">
              <field-data-knowledge-workspace :key="`knowledge:${projectId}`" :project-id="projectId" @open="openFromQueue"/>
            </section>
            <section v-if="projectId" id="review-search" class="fd-review-block">
              <field-data-project-search :key="`search:${projectId}`" :project-id="projectId" @open="openFromQueue"/>
            </section>
            <section v-if="projectId" id="review-asset-status" class="fd-review-block">
              <field-data-asset-status :key="`status:${projectId}`" :project-id="projectId" @open="openFromQueue"/>
            </section>
            <section v-if="projectId" id="review-duplicates" class="fd-review-block">
              <field-data-duplicate-assets :key="`duplicates:${projectId}`" :project-id="projectId"
                :can-manage="canManageProject" @open="openFromQueue"/>
            </section>
            <section v-if="projectId" id="review-reverification" class="fd-review-block">
              <field-data-reverification-queue :key="`queue:${projectId}`"
                :project-id="projectId" @open="openFromQueue"/>
            </section>
            <section v-if="projectId && xmlFormId" id="review-assets" class="fd-review-block">
              <field-data-assets :key="`assets:${projectId}:${xmlFormId}`"
                :project-id="projectId" :xml-form-id="xmlFormId" :source-claim-version-id="sourceClaimVersionId"
                :focus="assetFocus"/>
            </section>
            <section v-if="projectId && canManageProject" id="review-sensor-keys" class="fd-review-block">
              <field-data-sensor-keys :key="`sensor-keys:${projectId}`" :project-id="projectId"/>
            </section>
            <section v-if="projectId && xmlFormId && canManageProject" id="review-witnesses" class="fd-review-block">
              <field-data-witness-delegations :key="`witness-delegations:${projectId}:${xmlFormId}`" :project-id="projectId" :xml-form-id="xmlFormId"/>
            </section>
          </div>
        </div>
      </template>
    </template>
    <details v-if="canManageQuality" class="submission-quality" @toggle="qualityOpen = $event.target.open">
      <summary>{{ $t('qualityChecks') }}</summary>
      <field-data-submission-review v-if="qualityOpen"/>
    </details>
  </div>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Loading from '../loading.vue';
import SubmissionReviewQueue from '../submission/review-queue.vue';
import FieldDataSubmissionReview from './submission-review.vue';
import FieldDataAssets from './assets.vue';
import FieldDataReverificationQueue from './reverification-queue.vue';
import FieldDataFindingsInbox from './findings-inbox.vue';
import FieldDataCollectorGroups from './collector-groups.vue';
import FieldDataInvestigations from './investigations.vue';
import FieldDataSensorKeys from './sensor-keys.vue';
import FieldDataWitnessDelegations from './witness-delegations.vue';
import FieldDataKnowledgeWorkspace from './knowledge-workspace.vue';
import FieldDataProjectSearch from './project-search.vue';
import FieldDataAssetStatus from './asset-status.vue';
import FieldDataDuplicateAssets from './duplicate-assets.vue';
import { useRequestData } from '../../request-data';

defineOptions({ name: 'FieldDataReview' });
const { t } = useI18n();
const { createResource, currentUser } = useRequestData();
const qualityOpen = ref(false);
const canManageQuality = computed(() => currentUser.dataExists && currentUser.can('project.create'));
const projects = createResource('reviewProjects');
const projectId = ref('');
const xmlFormId = ref('');
const sourceClaimVersionId = ref('');
const assetFocus = ref(null);
watch(projectId, () => { assetFocus.value = null; });
watch(() => [projectId.value, xmlFormId.value], () => {
  sourceClaimVersionId.value = '';
  // A request to open an asset belongs to one form; drop it once the selection moves elsewhere.
  if (assetFocus.value != null && assetFocus.value.xmlFormId !== xmlFormId.value) assetFocus.value = null;
});
// Opening a task from the project queue (or an asset from the search or status table) selects the form it
// belongs to and asks the asset panel to show that asset, where a task can be dispatched,
// closed or cancelled.
const openFromQueue = (task) => {
  xmlFormId.value = task.xmlFormId;
  assetFocus.value = { assetId: task.assetId, xmlFormId: task.xmlFormId, at: Date.now() };
};
const loadFailed = ref(false);
const availableProjects = computed(() => (projects.dataExists
  ? projects.data.filter(project => project.verbs?.includes('submission.read')) : []));
const selectedProject = computed(() => availableProjects.value.find(project => String(project.id) === projectId.value));
const forms = computed(() => selectedProject.value?.formList || []);
const canReview = computed(() => selectedProject.value?.verbs?.includes('submission.update') === true);
// Investigations (F6) are for those who may manage the project.
const canManageProject = computed(() => selectedProject.value?.verbs?.includes('project.update') === true);
const investigationPrefill = ref(null);
watch(projectId, () => { investigationPrefill.value = null; });
const reload = () => {
  loadFailed.value = false;
  return projects.request({ url: '/v1/projects?forms=true', extended: true, resend: true })
    .catch(() => { loadFailed.value = true; });
};
watch(availableProjects, value => {
  if (!value.some(project => String(project.id) === projectId.value))
    projectId.value = value.length === 0 ? '' : String(value[0].id);
});
watch(forms, value => {
  if (!value.some(form => form.xmlFormId === xmlFormId.value))
    xmlFormId.value = value[0]?.xmlFormId || '';
});
// The page holds a dozen panels. A short contents list lets a reviewer go
// straight to one instead of scrolling past the rest.
const tocGroups = computed(() => {
  const has = (cond, id, key) => (cond ? [{ id, label: t(`toc.${key}`) }] : []);
  const p = projectId.value !== '';
  return [
    {
      key: 'review', label: t('toc.groups.review'), items: [
        ...has(true, 'review-claims', 'claims'),
        ...has(p, 'review-findings', 'findings'),
        ...has(p, 'review-collectors', 'collectors'),
        ...has(p && canManageProject.value, 'review-investigations', 'investigations')
      ]
    },
    {
      key: 'assets', label: t('toc.groups.assets'), items: [
        ...has(p, 'review-knowledge', 'knowledge'),
        ...has(p, 'review-search', 'search'),
        ...has(p, 'review-asset-status', 'assetStatus'),
        ...has(p, 'review-duplicates', 'duplicates'),
        ...has(p, 'review-reverification', 'reverification'),
        ...has(p && xmlFormId.value !== '', 'review-assets', 'assets')
      ]
    },
    {
      key: 'setup', label: t('toc.groups.setup'), items: [
        ...has(p && canManageProject.value, 'review-sensor-keys', 'sensorKeys'),
        ...has(p && xmlFormId.value !== '' && canManageProject.value, 'review-witnesses', 'witnesses')
      ]
    }
  ].filter(group => group.items.length !== 0);
});
const jump = (id) => nextTick(() => {
  const el = document.getElementById(id);
  if (el == null) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
});
reload();
</script>

<i18n lang="json5">
{
  "en": {
    "title": "Review Queue",
    "subtitle": "Choose a project and form to inspect claim versions, evidence, provenance, decisions and back-checks.",
    "qualityChecks": "Submission quality checks and rules",
    "project": "Project", "form": "Form", "refresh": "Refresh projects", "retry": "Try again",
    "loadFailed": "Projects could not be loaded. Please try again.",
    "noProjects": "No projects with submission read access are available.",
    "noForms": "No forms are available in this project.",
    "toc": {
      "label": "Sections on this page",
      "groups": { "review": "Review", "assets": "Assets and records", "setup": "Setup" },
      "claims": "Claim queue",
      "findings": "Findings",
      "collectors": "Linked collectors",
      "investigations": "Investigations",
      "knowledge": "Knowledge workspace",
      "search": "Search records",
      "assetStatus": "Asset status",
      "duplicates": "Possible duplicates",
      "reverification": "Re-verification",
      "assets": "Asset passports",
      "sensorKeys": "Sensor signing keys",
      "witnesses": "Witness delegation"
    }
  }
}
</i18n>

<style lang="scss">
#fd-review {
  > header { margin: 8px 0 20px; }
  > header h1 { font-size: var(--text-page-title); margin: 0 0 6px; letter-spacing: -0.02em; }
  > header p { color: var(--text-secondary); max-width: 72ch; margin: 0; }

  .review-scope {
    display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px 16px;
    margin-bottom: 24px; padding: 14px 16px;
    background: var(--color-surface); border: 1px solid var(--border-default); border-radius: var(--radius-card);
    position: sticky; top: 0; z-index: 5;
    label { flex: 1 1 220px; min-width: 0; margin: 0; }
    select { margin-top: 6px; }
  }

  .fd-review-layout { display: flex; align-items: flex-start; gap: 24px; }
  .fd-review-toc {
    flex: 0 0 200px; position: sticky; top: 104px;
    display: flex; flex-direction: column; gap: 1px;
    font-size: 14px;
    a {
      display: block; padding: 6px 10px; border-radius: 6px;
      color: var(--text-secondary); text-decoration: none;
      &:hover, &:focus { background: var(--color-surface-sunken); color: var(--text-primary); }
    }
  }
  .fd-review-toc-heading { margin: 14px 10px 4px; font-size: 12px; font-weight: 600; color: var(--text-muted); &:first-child { margin-top: 0; } }
  .fd-review-blocks { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 20px; }
  .fd-review-block {
    background: var(--color-surface); border: 1px solid var(--border-default); border-radius: var(--radius-card);
    padding: 20px 24px; scroll-margin-top: 104px;
    &:focus { outline: none; }
    &:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    > :first-child { margin-top: 0; }
    h2 { font-size: var(--text-section-title); margin-top: 0; }
  }
  .submission-quality { margin-top: 24px; summary { cursor: pointer; margin-bottom: 16px; } }
}
@media (max-width: 1100px) {
  #fd-review {
    .fd-review-layout { flex-direction: column; align-items: stretch; }
    .fd-review-toc { position: static; flex-basis: auto; flex-direction: row; flex-wrap: wrap; gap: 6px; }
    .fd-review-toc-heading { display: none; }
    .fd-review-toc a { border: 1px solid var(--border-default); border-radius: 999px; padding: 4px 12px; background: var(--color-surface); }
    .review-scope { position: static; }
    .fd-review-block { padding: 16px; }
  }
}
</style>
