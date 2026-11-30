<!--
Copyright 2022 ODK Central Developers
See the NOTICE file at the top-level directory of this distribution and at
https://github.com/getodk/central-frontend/blob/master/NOTICE.

This file is part of ODK Central. It is subject to the license terms in
the LICENSE file found in the top-level directory of this distribution and at
https://www.apache.org/licenses/LICENSE-2.0. No part of ODK Central,
including this file, may be copied, modified, propagated, or distributed
except according to the terms contained in the LICENSE file.

Field Data: the top of Home. It leads with what needs a person today, worked
out from the project list Home already loads (review states, drafts and last
submission per form), so it adds no request of its own. The figures follow,
then the project list below this component.
-->
<template>
  <div id="fd-home-summary">
    <header class="fd-home-head">
      <p class="fd-home-date">{{ today }}</p>
      <h1>{{ title }}</h1>
    </header>

    <section class="fd-attention" aria-labelledby="fd-attention-title">
      <div class="fd-attention-head">
        <h2 id="fd-attention-title">{{ $t('attention.title') }}</h2>
        <span v-if="ready && attention.length !== 0" class="fd-attention-sub">
          {{ $tcn('attention.count', attention.length) }}
        </span>
      </div>
      <div v-if="!ready" class="fd-attention-empty"><spinner inline/></div>
      <p v-else-if="attention.length === 0" class="fd-attention-empty">{{ $t('attention.none') }}</p>
      <ul v-else class="fd-attention-list">
        <li v-for="item of attention" :key="item.key" class="fd-attention-item">
          <span class="fd-attention-icon" :class="`tone-${item.tone}`" aria-hidden="true">
            <!-- Static icon paths defined below. -->
            <!-- eslint-disable vue/no-v-html -->
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
              stroke-linecap="round" stroke-linejoin="round" v-html="icons[item.icon]"/>
            <!-- eslint-enable vue/no-v-html -->
          </span>
          <span class="fd-attention-text">
            <span class="fd-attention-what">{{ item.what }}</span>
            <span class="fd-attention-where">{{ item.where }}</span>
          </span>
          <router-link :to="item.to" class="btn" :class="item.primary ? 'btn-primary' : 'btn-default'">
            {{ item.action }}<span class="sr-only">: {{ item.where }}</span>
          </router-link>
        </li>
      </ul>
    </section>

    <section class="fd-home-figures" :aria-label="$t('figures')">
      <div v-for="s of figures" :key="s.key" class="fd-figure">
        <span class="fd-figure-label">{{ s.label }}</span>
        <span class="fd-figure-value">
          <template v-if="s.ready"><template v-if="s.value != null">{{ $n(s.value, 'default') }}</template><span v-else class="stat-unavailable">{{ $t('unavailable') }}</span></template>
          <spinner v-else inline/>
        </span>
        <span v-if="s.note" class="fd-figure-note">{{ s.note }}</span>
      </div>
    </section>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import Spinner from '../spinner.vue';

import useRoutes from '../../composables/routes';
import { noop } from '../../util/util';
import { odataLiteral } from '../../util/odata';
import { useRequestData } from '../../request-data';

defineOptions({ name: 'HomeSummary' });

const { t, n } = useI18n();
const { currentUser, projects, createResource } = useRequestData();
const { formPath, projectPath } = useRoutes();

const users = createResource('users');
if (currentUser.can('user.list')) users.request({ url: '/v1/users' }).catch(noop);

const QUIET_DAYS = 7;
const DAY = 86400000;
const sum = (arr) => arr.reduce((a, b) => a + b, 0);

const ready = computed(() => projects.dataExists);
const activeProjects = computed(() => (projects.dataExists ? projects.filter(p => !p.archived) : []));
const forms = computed(() => activeProjects.value.flatMap(p => (p.formList ?? []).map(f => ({ ...f, projectName: p.name }))));
const publishedForms = computed(() => forms.value.filter(f => f.publishedAt != null));
// Closed forms stop collecting but their submissions can still be reviewed,
// so review work counts every published form; collection uses live ones.
const liveForms = computed(() => publishedForms.value.filter(f => f.state !== 'closed'));

const today = computed(() => new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }));
const title = computed(() => (ready.value
  ? t('title', { count: n(activeProjects.value.length, 'default') }, activeProjects.value.length)
  : t('titleLoading')));

// Form titles often repeat the project's name ("Housing Survey 2026 · module
// 1" in "Housing Survey 2026"); say the project once.
const where = (f) => {
  const name = f.name ?? f.xmlFormId;
  return name.startsWith(f.projectName) ? name : `${f.projectName} · ${name}`;
};
const review = (f, state) => (f.reviewStates != null ? f.reviewStates[state] ?? 0 : 0);
// The submission list filters unreviewed submissions as the literal null,
// while the per-form counts call that state 'received'.
const submissionsWith = (state) => ({ reviewState: odataLiteral(state === 'received' ? null : state) });

const attention = computed(() => {
  if (!ready.value) return [];
  const items = [];

  // Forms with submissions marked as having issues, worst first.
  publishedForms.value
    .filter(f => review(f, 'hasIssues') > 0)
    .sort((a, b) => review(b, 'hasIssues') - review(a, 'hasIssues'))
    .slice(0, 3)
    .forEach((f, i) => items.push({
      key: `issues-${f.projectId}-${f.xmlFormId}`,
      // One primary action per screen: the most urgent item.
      tone: 'danger', icon: 'alert', primary: i === 0,
      what: t('attention.issues', { count: n(review(f, 'hasIssues'), 'default') }, review(f, 'hasIssues')),
      where: where(f),
      action: t('attention.review'),
      to: { path: formPath(f.projectId, f.xmlFormId, 'submissions'), query: submissionsWith('hasIssues') }
    }));

  // Submissions nobody has reviewed yet.
  const unreviewed = publishedForms.value.filter(f => review(f, 'received') > 0)
    .sort((a, b) => review(b, 'received') - review(a, 'received'));
  if (unreviewed.length !== 0) {
    const total = sum(unreviewed.map(f => review(f, 'received')));
    const top = unreviewed[0];
    items.push({
      key: 'received',
      tone: 'warning', icon: 'inbox',
      what: t('attention.received', { count: n(total, 'default') }, total),
      where: unreviewed.length === 1
        ? where(top)
        : t('attention.acrossForms', { count: n(unreviewed.length, 'default') }, unreviewed.length),
      action: t('attention.open'),
      to: { path: formPath(top.projectId, top.xmlFormId, 'submissions'), query: submissionsWith('received') }
    });
  }

  // Live forms that have gone quiet: field teams may be stuck or offline.
  const now = Date.now();
  const quiet = liveForms.value.filter(f => f.lastSubmission != null &&
    now - Date.parse(f.lastSubmission) >= QUIET_DAYS * DAY)
    .sort((a, b) => Date.parse(a.lastSubmission) - Date.parse(b.lastSubmission));
  if (quiet.length !== 0) {
    const f = quiet[0];
    const days = Math.floor((now - Date.parse(f.lastSubmission)) / DAY);
    items.push({
      key: 'quiet',
      tone: 'warning', icon: 'clock',
      what: quiet.length === 1
        ? t('attention.quietOne', { days: n(days, 'default') }, days)
        : t('attention.quietMany', { count: n(quiet.length, 'default'), days: n(QUIET_DAYS, 'default') }, quiet.length),
      where: where(f),
      action: t('attention.open'),
      to: formPath(f.projectId, f.xmlFormId, 'submissions')
    });
  }

  // Drafts that were started but never published.
  const drafts = forms.value.filter(f => f.publishedAt == null);
  if (drafts.length !== 0) {
    const f = drafts[0];
    items.push({
      key: 'drafts',
      tone: 'info', icon: 'file',
      what: t('attention.drafts', { count: n(drafts.length, 'default') }, drafts.length),
      where: drafts.length === 1
        ? where(f)
        : t('attention.acrossProjects', { count: n(new Set(drafts.map(d => d.projectId)).size, 'default') }, new Set(drafts.map(d => d.projectId)).size),
      action: t('attention.openDraft'),
      to: drafts.length === 1 ? formPath(f.projectId, f.xmlFormId, 'draft') : projectPath(f.projectId)
    });
  }

  return items;
});

const figures = computed(() => {
  const issues = sum(publishedForms.value.map(f => review(f, 'hasIssues')));
  const cards = [
    { key: 'subs', label: t('stat.submissions'), value: sum(forms.value.map(f => f.submissions || 0)), ready: ready.value },
    { key: 'issues', label: t('stat.issues'), value: issues, ready: ready.value },
    { key: 'forms', label: t('stat.forms'), value: liveForms.value.length, ready: ready.value, note: ready.value ? t('stat.formsNote', { count: n(activeProjects.value.length, 'default') }, activeProjects.value.length) : null }
  ];
  if (currentUser.can('user.list'))
    cards.push({ key: 'users', label: t('stat.users'), value: users.dataExists ? users.length : null, ready: !users.initiallyLoading });
  return cards;
});

const icons = {
  alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>'
};
</script>

<style lang="scss">
#fd-home-summary {
  display: flex;
  flex-direction: column;
  gap: 24px;
  margin: 8px 0 32px;

  .fd-home-head h1 { margin: 0; font-size: var(--text-page-title); line-height: 1.2; letter-spacing: -0.02em; }
  .fd-home-date { margin: 0 0 4px; font-size: 13px; font-weight: 500; color: var(--text-muted); }

  .fd-attention {
    background: var(--color-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-card);
    overflow: hidden;
  }
  .fd-attention-head {
    display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px;
    padding: 16px 20px; border-bottom: 1px solid var(--border-subtle);
    h2 { margin: 0; font-size: 17px; font-weight: 650; letter-spacing: -0.01em; }
  }
  .fd-attention-sub { font-size: 13px; color: var(--text-muted); }
  .fd-attention-empty { margin: 0; padding: 18px 20px; color: var(--text-secondary); }
  .fd-attention-list { list-style: none; margin: 0; padding: 0; }
  .fd-attention-item {
    display: flex; align-items: center; flex-wrap: wrap; gap: 10px 14px;
    padding: 14px 20px;
    & + & { border-top: 1px solid var(--border-subtle); }
    .btn { min-height: 36px; padding: 0 14px; display: inline-flex; align-items: center; }
  }
  .fd-attention-icon {
    width: 36px; height: 36px; flex: none; border-radius: 8px;
    display: inline-flex; align-items: center; justify-content: center;
    svg { width: 18px; height: 18px; }
    &.tone-danger { background: var(--danger-bg); color: var(--danger-text); }
    &.tone-warning { background: var(--warning-bg); color: var(--warning-text); }
    &.tone-info { background: var(--info-bg); color: var(--info-text); }
  }
  .fd-attention-text { flex: 1 1 260px; min-width: 0; display: flex; flex-direction: column; }
  .fd-attention-what { font-weight: 600; color: var(--text-primary); }
  .fd-attention-where { font-size: 14px; color: var(--text-muted); overflow-wrap: anywhere; }

  .fd-home-figures {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 16px;
  }
  .fd-figure {
    display: flex; flex-direction: column; gap: 2px;
    background: var(--color-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-card);
    padding: 16px 18px;
  }
  .fd-figure-label { font-size: 13px; font-weight: 500; color: var(--text-muted); }
  .fd-figure-value { font-size: 28px; font-weight: 650; letter-spacing: -0.02em; line-height: 1.2; color: var(--text-primary); font-variant-numeric: tabular-nums; }
  .fd-figure-note { font-size: 13px; color: var(--text-muted); }
  .stat-unavailable { font-size: 14px; font-weight: 500; color: var(--text-muted); }
}
@media (max-width: 600px) {
  #fd-home-summary {
    .fd-home-figures { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .fd-figure-value { font-size: 22px; }
    .fd-attention-item .btn { width: 100%; justify-content: center; min-height: 44px; }
  }
}
</style>

<i18n lang="json5">
{
  "en": {
    // {count} is a number of projects.
    "title": "Today across {count} project | Today across {count} projects",
    "titleLoading": "Today",
    "figures": "Key figures",
    "unavailable": "Unavailable",
    "attention": {
      "title": "Needs your attention",
      "count": "{count} item, most urgent first | {count} items, most urgent first",
      "none": "Nothing needs you right now. New flags and drafts will show up here.",
      "issues": "{count} submission marked as having issues | {count} submissions marked as having issues",
      "received": "{count} submission waiting for a first review | {count} submissions waiting for a first review",
      "quietOne": "No submissions for {days} day | No submissions for {days} days",
      "quietMany": "{count} live form has had no submissions for {days} days or more | {count} live forms have had no submissions for {days} days or more",
      "drafts": "{count} form draft not yet published | {count} form drafts not yet published",
      "acrossForms": "Across {count} form | Across {count} forms",
      "acrossProjects": "Across {count} project | Across {count} projects",
      "review": "Review",
      "open": "Open",
      "openDraft": "Open"
    },
    "stat": {
      "submissions": "Submissions, all time",
      "issues": "Marked as having issues",
      "forms": "Live forms",
      "formsNote": "Across {count} project | Across {count} projects",
      "users": "Web users"
    }
  }
}
</i18n>
