<!--
Copyright 2026 Field Data Developers
Licensed under the Apache License, Version 2.0.

This file is part of Field Data, a distribution of ODK Central. It is subject to
the license terms in the LICENSE file found in the top-level directory of this
distribution and at https://www.apache.org/licenses/LICENSE-2.0.

The Field Data navigation rail. Daily work sits in four short groups; the
administrative pages are folded into one Admin disclosure so the rail fits on a
laptop screen without scrolling. Every link points at a real route.
-->
<template>
  <aside id="fd-sidebar" :class="{ 'mobile-open': mobileOpen }" @keydown.esc="closeMenu">
    <div class="fd-brand">
      <router-link to="/" class="fd-brand-link">
        <span class="fd-brand-mark"><img src="../../assets/images/field-data-mark.png" alt=""></span>
        <span class="fd-brand-text">
          <span class="fd-brand-name">Field Data</span>
          <span class="fd-brand-sub">{{ $t('platform') }}</span>
        </span>
      </router-link>
      <button ref="menuToggle" type="button" class="fd-menu-toggle"
        :aria-expanded="mobileOpen" aria-controls="fd-primary-nav"
        :aria-label="mobileOpen ? $t('closeMenu') : $t('openMenu')"
        @click="mobileOpen = !mobileOpen">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <path v-if="mobileOpen" d="M6 6l12 12M18 6L6 18"/>
          <path v-else d="M4 6h16M4 12h16M4 18h16"/>
        </svg>
      </button>
    </div>

    <nav id="fd-primary-nav" class="fd-nav" :aria-label="$t('primaryNavigation')">
      <template v-for="group of visibleGroups" :key="group.key">
        <p v-if="group.label" class="fd-nav-heading">{{ group.label }}</p>
        <router-link v-for="item of group.items" :key="item.to" :to="item.to"
          class="fd-nav-item" :class="{ active: isActive(item) }"
          :aria-current="isActive(item) ? 'page' : undefined">
          <!-- Icons come from the static iconPaths map below. -->
          <!-- eslint-disable vue/no-v-html -->
          <svg class="fd-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            aria-hidden="true" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
            v-html="iconPaths[item.icon]"/>
          <!-- eslint-enable vue/no-v-html -->
          <span class="fd-nav-label">{{ item.label }}</span>
        </router-link>
      </template>

      <details v-if="adminItems.length !== 0" class="fd-nav-admin" :open="adminActive || undefined">
        <summary class="fd-nav-item">
          <!-- eslint-disable vue/no-v-html -->
          <svg class="fd-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            aria-hidden="true" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
            v-html="iconPaths.settings"/>
          <!-- eslint-enable vue/no-v-html -->
          <span class="fd-nav-label">{{ $t('group.admin') }}</span>
          <svg class="fd-nav-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
        </summary>
        <router-link v-for="item of adminItems" :key="item.to" :to="item.to"
          class="fd-nav-item fd-nav-sub" :class="{ active: isActive(item) }"
          :aria-current="isActive(item) ? 'page' : undefined">
          <span class="fd-nav-label">{{ item.label }}</span>
        </router-link>
      </details>
    </nav>

    <router-link v-if="currentUser.dataExists" to="/account/edit" class="fd-account"
      :class="{ active: route.path === '/account/edit' }">
      <span class="fd-avatar" aria-hidden="true">{{ initials }}</span>
      <span class="fd-account-text">
        <span class="fd-account-name">{{ currentUser.displayName }}</span>
        <span class="fd-account-sub">{{ $t('accountSettings') }}<template v-if="version"> · {{ version }}</template></span>
      </span>
    </router-link>
  </aside>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';

import { useRequestData } from '../../request-data';

defineOptions({ name: 'FieldDataSidebar' });

const { t } = useI18n();
const route = useRoute();
const mobileOpen = ref(false);
const menuToggle = ref(null);
const closeMenu = () => { if (mobileOpen.value) { mobileOpen.value = false; menuToggle.value?.focus(); } };
watch(() => route.fullPath, () => { mobileOpen.value = false; });
const { currentUser, centralVersion } = useRequestData();

const can = (verb) => currentUser.dataExists && currentUser.can(verb);
const version = computed(() => (centralVersion.dataExists
  ? (centralVersion.versionText || '').split('\n')[0].replace(/^v/, '') : ''));
const initials = computed(() => {
  const name = currentUser.dataExists ? (currentUser.displayName || '') : '';
  const words = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return words.slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
});

const iconPaths = {
  home: '<path d="M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  projects: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  submissions: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/>',
  map: '<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>',
  stats: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  explore: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  report: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 17l3-4 2 2 3-5"/>',
  media: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>',
  review: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  cleaning: '<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>',
  cases: '<path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/><path d="M14 3h7v7M10 14L21 3"/>',
  assignments: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="M9 15l2 2 4-4"/>',
  team: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'
};

const groups = computed(() => [
  {
    key: 'main', label: null, items: [
      { to: '/', icon: 'home', label: t('nav.home'), show: true, exact: true },
      { to: '/projects', icon: 'projects', label: t('nav.projects'), show: true, prefixes: ['/projects/'] }
    ]
  },
  {
    key: 'data', label: t('group.data'), items: [
      { to: '/submissions', icon: 'submissions', label: t('nav.submissions'), show: true },
      { to: '/maps', icon: 'map', label: t('nav.maps'), show: true },
      { to: '/field-data', icon: 'stats', label: t('nav.dashboard'), show: true, exact: true },
      { to: '/field-data/analysis', icon: 'stats', label: t('nav.analysis'), show: true },
      { to: '/field-data/explore', icon: 'explore', label: t('nav.explore'), show: true },
      { to: '/field-data/report', icon: 'report', label: t('nav.report'), show: true },
      { to: '/field-data/media', icon: 'media', label: t('nav.media'), show: can('project.create') }
    ]
  },
  {
    key: 'quality', label: t('group.quality'), items: [
      { to: '/field-data/review', icon: 'review', label: t('nav.review'), show: true },
      { to: '/field-data/cleaning', icon: 'cleaning', label: t('nav.cleaning'), show: can('project.create') },
      { to: '/field-data/cases', icon: 'cases', label: t('nav.cases'), show: can('project.create') }
    ]
  },
  {
    key: 'operations', label: t('group.operations'), items: [
      { to: '/field-data/assignments', icon: 'assignments', label: t('nav.assignments'), show: can('project.create') },
      { to: '/field-data/team', icon: 'team', label: t('nav.team'), show: true }
    ]
  }
]);

const visibleGroups = computed(() => groups.value
  .map(group => ({ ...group, items: group.items.filter(i => i.show) }))
  .filter(group => group.items.length !== 0));

const adminItems = computed(() => [
  { to: '/users', label: t('nav.users'), show: can('user.list') },
  { to: '/field-data/form-builder', label: t('nav.formBuilder'), show: true },
  { to: '/field-data/templates', label: t('nav.templates'), show: can('project.create') },
  { to: '/field-data/catalog', label: t('nav.catalog'), show: can('project.create') },
  { to: '/field-data/dhis2', label: t('nav.dhis2'), show: can('project.create') },
  { to: '/field-data/webhooks', label: t('nav.webhooks'), show: can('config.set') },
  { to: '/system/audits', label: t('nav.audits'), show: can('audit.read') },
  { to: '/field-data/operations', label: t('nav.operations'), show: can('backup.run') },
  { to: '/field-data/backups', label: t('nav.backups'), show: can('backup.run') }
].filter(i => i.show));

const isActive = (item) => {
  if (item.exact) return route.path === item.to;
  if (route.path === item.to || route.path.startsWith(`${item.to}/`)) return true;
  return (item.prefixes ?? []).some(p => route.path.startsWith(p));
};
const adminActive = computed(() => adminItems.value.some(isActive));
</script>

<i18n lang="json5">
{
  "en": {
    "platform": "Field operations",
    "primaryNavigation": "Primary navigation",
    "openMenu": "Open navigation",
    "closeMenu": "Close navigation",
    "accountSettings": "Account",
    "group": {
      "data": "Data",
      "quality": "Quality",
      "operations": "Field operations",
      "admin": "Admin"
    },
    "nav": {
      "home": "Home",
      "projects": "Projects",
      "submissions": "Submissions",
      "maps": "Map",
      "dashboard": "Statistics",
      "analysis": "Analysis",
      "explore": "Data explorer",
      "report": "Reports",
      "media": "Media",
      "review": "Review",
      "cleaning": "Cleaning",
      "cases": "Cases",
      "assignments": "Assignments",
      "team": "Teams",
      "users": "Users",
      "formBuilder": "Form builder",
      "templates": "Project templates",
      "catalog": "Public catalogue",
      "dhis2": "DHIS2 mapping",
      "webhooks": "Webhooks",
      "audits": "Audit log",
      "operations": "Operations",
      "backups": "Backups"
    }
  }
}
</i18n>

<style lang="scss">
#fd-sidebar {
  width: 232px;
  flex: 0 0 232px;
  background: var(--night);
  color: var(--night-text);
  height: 100vh;
  position: sticky;
  top: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--night-line) transparent;

  a { text-decoration: none; }
  :focus-visible { outline: 2px solid var(--brand-200); outline-offset: 2px; box-shadow: none; }

  .fd-brand {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 18px 16px 14px;
  }
  .fd-brand-link { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; color: #fff; }
  .fd-brand-mark {
    width: 34px; height: 34px; flex: none; border-radius: 9px; background: #fff;
    display: flex; align-items: center; justify-content: center;
    img { width: 28px; height: 28px; }
  }
  .fd-brand-text { display: flex; flex-direction: column; line-height: 1.2; min-width: 0; }
  .fd-brand-name { color: #fff; font-weight: 650; font-size: 15px; }
  .fd-brand-sub { font-size: 12px; color: var(--night-muted); }

  .fd-menu-toggle {
    display: none;
    width: 44px; height: 44px; border: 1px solid var(--night-line); border-radius: 8px;
    background: transparent; color: #fff; align-items: center; justify-content: center;
    svg { width: 20px; height: 20px; }
  }

  .fd-nav { flex: 1 1 auto; padding: 4px 12px 16px; }
  .fd-nav-heading {
    font-size: 12px; font-weight: 600; color: var(--night-muted);
    margin: 16px 10px 4px;
  }
  .fd-nav-item {
    display: flex; align-items: center; gap: 10px;
    min-height: 38px; padding: 0 10px; border-radius: 8px; margin-bottom: 1px;
    color: var(--night-text); font-size: 14px; font-weight: 500;
    cursor: pointer;
    transition: background-color .12s ease, color .12s ease;
    &:hover { background: var(--night-raised); color: #fff; }
    &.active { background: var(--night-raised); color: #fff; font-weight: 600; }
    .fd-nav-icon { width: 18px; height: 18px; flex-shrink: 0; opacity: 0.8; }
    &.active .fd-nav-icon { opacity: 1; color: var(--brand-200); }
    .fd-nav-label { flex: 1; min-width: 0; }
  }

  .fd-nav-admin {
    margin-top: 12px; border: 0; padding: 0; background: transparent; border-radius: 0;
    > summary { list-style: none; font-weight: 500; }
    > summary::-webkit-details-marker { display: none; }
    .fd-nav-chevron { width: 16px; height: 16px; opacity: 0.7; transition: transform .15s ease; }
    &[open] .fd-nav-chevron { transform: rotate(90deg); }
    &[open] > summary { margin-bottom: 2px; }
  }
  .fd-nav-sub { padding-left: 38px; min-height: 34px; font-size: 13.5px; }

  .fd-account {
    display: flex; align-items: center; gap: 10px;
    margin: 0 12px 14px; padding: 12px 10px 0;
    border-top: 1px solid var(--night-line);
    color: var(--night-text);
    &:hover .fd-account-name, &.active .fd-account-name { color: #fff; text-decoration: underline; }
  }
  .fd-avatar {
    width: 32px; height: 32px; flex: none; border-radius: 999px;
    background: var(--night-line); color: #fff; font-size: 13px; font-weight: 600;
    display: flex; align-items: center; justify-content: center;
  }
  .fd-account-text { display: flex; flex-direction: column; line-height: 1.25; min-width: 0; }
  .fd-account-name { color: #fff; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .fd-account-sub { font-size: 12px; color: var(--night-muted); }
}

@media (max-width: 900px) {
  .fd-shell #fd-sidebar {
    width: 100%; flex-basis: auto; height: auto; position: sticky; top: 0; z-index: 1000;
    overflow: visible;
    .fd-brand { padding: 10px 16px; }
    .fd-menu-toggle { display: inline-flex; }
    .fd-nav, .fd-account { display: none; }
    &.mobile-open {
      max-height: 100vh; overflow-y: auto;
      .fd-nav { display: block; }
      .fd-account { display: flex; }
    }
    .fd-nav-item { min-height: 44px; }
  }
}
@media print {
  #fd-sidebar { display: none; }
}
</style>
