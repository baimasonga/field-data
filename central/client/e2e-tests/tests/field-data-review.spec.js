/* global document */
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';

const appUrl = process.env.ODK_URL || 'http://127.0.0.1:8989';
const caseId = '11111111-1111-4111-8111-111111111111';
const versionId = '22222222-2222-4222-8222-222222222222';
const backcheckId = '33333333-3333-4333-8333-333333333333';
const etag = revision => `"review-case-${revision}"`;

const setup = async (page, { comparisonUnavailable = false, failComparison = false, staleAssignment = false, canOverride = false, readOnly = false, noProjects = false, failQueue = false, failAssignment = false, manageQuality = false, delayOpen = false, failMetrics = false, delayMetrics = false, manageProject = false, failOutcomes = false, emptyProject = false } = {}) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let releaseOpen;
  const openWait = delayOpen ? new Promise(resolve => { releaseOpen = resolve; }) : null;
  let releaseMetrics;
  const metricsWait = delayMetrics ? new Promise(resolve => { releaseMetrics = resolve; }) : null;
  const state = { assets: [], assetHistory: [], assetTasks: [], assetWrites: [], assetFailures: 0, assetConflict: false, mappingRevision: 0, mappingHistory: [], mappingRequests: [], mappingFailures: 0, mappingConflict: false, comparisonFailures: failComparison ? 1 : 0, comparisonRequests: 0, staleWrites: 0, conflictFailures: staleAssignment ? 1 : 0, status: 'open', assignedTo: null, revision: 1, backchecks: [], decisions: [], mutations: [], queueRequests: [], queueFailures: failQueue ? 1 : 0, assignmentFailures: failAssignment ? 1 : 0, metricsFailures: failMetrics ? 2 : 0 };
  Object.assign(state, { queueCalls: [], queueFailures_: 0, queueGate: null, queuePaged: false, queueTasks: [] });
  Object.assign(state, { findings: [], findingsCalls: [], findingsFailures: 0, findingsPaged: false, collectorGroups: [], collectorCalls: [], workload: false, search: null, searchCalls: [], searchFailures: 0, projection: null, projectionCalls: [], projectionFailures: 0, investigations: [], investigationWrites: [], investigationFailures: 0, outcomesCalls: 0, outcomesFailures: failOutcomes ? 1 : 0, investigationStale: false, assetOperations: [], identityWrites: [], listMerged: false, duplicatePairs: [], duplicateDismissed: [], duplicateWrites: [] });
  await page.addInitScript(() => globalThis.localStorage.setItem('sessionExpires', String(Date.now() + 3600000)));
  await page.route('**/client-config.json', route => route.fulfill({ json: {} }));
  await page.route('**/version.txt', route => route.fulfill({ body: 'test' }));
  await page.route('**/v1/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const respond = (json, revision) => route.fulfill({ json, headers: revision ? { etag: etag(revision) } : {} });
    if (path === '/v1/sessions/restore') return respond({ expiresAt: '2099-01-01T00:00:00Z', csrf: 'test' });
    if (path === '/v1/users/current') return respond({ id: 1, displayName: 'Test reviewer', email: 'reviewer@example.test', verbs: manageQuality ? ['project.create'] : [], preferences: { site: {}, projects: {} } });
    if (path === '/v1/projects') return respond(noProjects ? [] : [
      { id: 7, name: 'Health project', verbs: readOnly ? ['submission.read'] : ['submission.read', 'submission.update', ...(manageProject ? ['project.update'] : [])], formList: emptyProject ? [] : [{ xmlFormId: 'health', name: 'Health survey' }, { xmlFormId: 'nutrition', name: 'Nutrition survey' }] },
      { id: 8, name: 'Water project', verbs: ['submission.read'], formList: [{ xmlFormId: 'water', name: 'Water survey' }] }
    ]);
    if (path === '/v1/field-data/review') {
      if (!manageQuality) throw new Error('Legacy review API must not be used');
      state.qualityLoaded = true;
      return respond({ items: [], counts: { pending: 0, flagged: 0 }, rules: [], qualitySummary: [] });
    }
    if (path === '/v1/field-data/review-queue/metrics') {
      if (state.metricsFailures-- > 0) return route.fulfill({ status: 503, json: { message: 'Unavailable' } });
      const selected = url.searchParams.get('projectId') === '7' && url.searchParams.get('xmlFormId') === 'health';
      if (delayMetrics && selected) await metricsWait;
      return respond({ counts: { open: selected && state.status === 'open' ? 1 : 0,
        inReview: selected && state.status === 'in-review' ? 1 : 0,
        resolved: selected && state.status === 'resolved' ? 1 : 0, superseded: 0 },
      staleWrites: { total: selected ? state.staleWrites : 0,
        byOperation: selected && state.staleWrites > 0 ? [{ operation: 'assignment', count: state.staleWrites }] : [] },
      oldestActiveSeconds: selected ? 7200 : null, averageFirstAssignmentSeconds: null,
      averageResolutionSeconds: null, assignedCaseCount: 0,
      backchecks: { pending: state.backchecks.filter(b => b.status === 'requested').length, overdue: 0 },
      activeReasons: selected ? [{ reasonCode: 'provenance-degraded', count: 1 }] : [] });
    }
    if (path === '/v1/projects/7/app-users') return respond([{ id: 42, displayName: 'Collector' }]);
    // K2 cited search.
    if (/^\/v1\/projects\/\d+\/search$/.test(path)) {
      state.searchCalls.push(url.searchParams.get('q'));
      if (state.searchFailures-- > 0) return route.fulfill({ status: 500, json: { message: 'Failed' } });
      const empty = { assets: [], facts: [], findings: [], decisions: [] };
      return respond({ q: url.searchParams.get('q'), ordering: state.searchOrdering, results: state.search ?? empty, more: { assets: 0, facts: 0, findings: 0, decisions: 0, ...state.searchMore } });
    }
    // F5 collector groups: those whose strongest connection meets the minimum.
    if (/^\/v1\/projects\/\d+\/findings\/collectors$/.test(path)) {
      const minLinks = Number(url.searchParams.get('minLinks') ?? 3);
      state.collectorCalls.push(minLinks);
      const groups = path.startsWith('/v1/projects/7/') ? state.collectorGroups.filter((g) => g.connections.some((c) => c.links >= minLinks)) : [];
      return respond({ minLinks, links: state.collectorGroups.reduce((n, g) => n + g.findingsTotal, 0), groups });
    }
    // F3 findings inbox: filtered by the query, as the server does.
    if (/^\/v1\/projects\/\d+\/findings(\/summary)?$/.test(path)) {
      state.findingsCalls.push(Object.fromEntries([...url.searchParams.keys()].map((k) => [k, url.searchParams.getAll(k)])));
      if (state.findingsFailures > 0) { state.findingsFailures -= 1; return route.fulfill({ status: 503, json: { message: 'Unavailable' } }); }
      const rows = path.startsWith('/v1/projects/7/') ? state.findings : [];
      const open = rows.filter((f) => f.status !== 'resolved' && f.outcome !== 'withdrawn');
      if (path.endsWith('/summary')) {
        const byFamily = { travel: 0, location: 0, contradiction: 0, identity: 0, similarity: 0 };
        const byForm = new Map();
        for (const f of open) {
          byFamily[f.family] += 1;
          byForm.set(f.xmlFormId, { xmlFormId: f.xmlFormId, formName: f.formName, open: (byForm.get(f.xmlFormId)?.open ?? 0) + 1 });
        }
        return respond({ open: open.length, byFamily, byForm: [...byForm.values()] });
      }
      const statuses = url.searchParams.getAll('status'); const outcomes = url.searchParams.getAll('outcome');
      const wanted = rows.filter((f) => statuses.includes(f.status) && outcomes.includes(f.outcome)
        && (!url.searchParams.get('family') || f.family === url.searchParams.get('family'))
        && (!url.searchParams.get('xmlFormId') || f.xmlFormId === url.searchParams.get('xmlFormId')));
      const second = url.searchParams.get('cursor') === 'findings-2';
      const page = state.findingsPaged ? (second ? wanted.slice(2) : wanted.slice(0, 2)) : wanted;
      return respond({ items: page, nextCursor: state.findingsPaged && !second && wanted.length > 2 ? 'findings-2' : null });
    }
    const queueRoot = path.replace(/\/summary$/, '');
    if (/^\/v1\/field-data\/projects\/\d+\/reverification-tasks$/.test(queueRoot)) {
      state.queueCalls.push({ path: path.slice(queueRoot.length) || '/', ...Object.fromEntries(url.searchParams) });
      if (state.queueFailures_ > 0) { state.queueFailures_ -= 1; return route.fulfill({ status: 503, json: { message: 'Unavailable' } }); }
      if (state.queueMalformed) return respond({ unexpected: true });
      const rows = state.queueTasks;
      if (path.endsWith('/summary')) {
        const counts = { queued: 0, dispatched: 0, closed: 0, cancelled: 0, superseded: 0, overdue: 0 };
        const people = new Map();
        for (const task of rows) {
          counts[task.status] += 1;
          if (task.overdue) counts.overdue += 1;
          if (task.status === 'dispatched') {
            const row = people.get(task.assignee.id) ?? { assignee: task.assignee, open: 0, overdue: 0 };
            row.open += 1;
            if (task.overdue) row.overdue += 1;
            people.set(task.assignee.id, row);
          }
        }
        const everyone = new Map(rows.filter(task => task.assignee).map(task => [task.assignee.id, task.assignee]));
        return respond({ counts, workload: [...people.values()], collectors: [...everyone.values()], truncated: false });
      }
      const gate = state.queueGate;
      if (gate != null) { state.queueGate = null; await gate; }
      const wanted = rows.filter(task => (url.searchParams.get('status') == null || task.status === url.searchParams.get('status'))
        && (url.searchParams.get('overdue') !== 'true' || task.overdue)
        && (url.searchParams.get('assigneeId') == null || String(task.assignee?.id) === url.searchParams.get('assigneeId')));
      const second = url.searchParams.get('cursor') === 'page-2';
      const page = state.queuePaged ? (second ? wanted.slice(1) : wanted.slice(0, 1)) : wanted;
      return respond({ items: page, allowed: true, nextCursor: state.queuePaged && !second && wanted.length > 1 ? 'page-2' : null });
    }
    const taskRoot = '/v1/field-data/projects/7/reverification-tasks/';
    if (path.startsWith(taskRoot)) {
      const { task } = state;
      const snapshot = () => route.fulfill({ json: { task, events: state.taskEvents, candidates: state.taskCandidates,
        allowed: canOverride }, headers: { etag: `"task-${task.revision}"` } });
      if (req.method() === 'GET') return snapshot();
      const data = req.postDataJSON();
      state.taskWrites.push({ path, data, headers: req.headers() });
      if (state.taskConflict) { state.taskConflict = false; task.revision += 1; return route.fulfill({ status: 412, json: { message: 'Stale' } }); }
      expect(req.headers()['if-match']).toBe(`"task-${task.revision}"`);
      const reply = () => route.fulfill({ json: { id: task.id, status: task.status, revision: task.revision, replayed: false },
        headers: { etag: `"task-${task.revision}"` } });
      const event = action => state.taskEvents.push({ id: data.requestId, action, recordedAt: '2026-10-09T10:00:00Z', note: data.note,
        assigneeName: task.assignee?.displayName ?? null, reasonCode: data.reasonCode ?? null });
      if (path.endsWith('/dispatch')) {
        Object.assign(task, { status: 'dispatched', assignee: { id: data.assigneeId, displayName: 'Collector' },
          dispatchedAt: '2026-10-09T10:00:00Z', plannedVisitDate: data.plannedVisitDate ?? null, visitBy: data.visitBy ?? null, revision: task.revision + 1 });
        event('dispatch');
        return reply();
      }
      if (path.endsWith('/close')) {
        if (state.proofRejection) return route.fulfill({ status: 409, json: { message: state.proofRejection } });
        Object.assign(task, { status: 'closed', closureObservationId: data.observationId, revision: task.revision + 1 });
        event('close');
        return reply();
      }
      if (path.endsWith('/cancel')) {
        Object.assign(task, { status: 'cancelled', revision: task.revision + 1 });
        event('cancel');
        return reply();
      }
      return route.fulfill({ status: 404, json: {} });
    }
    // F7 outcomes, worked out from the investigations held here.
    if (path === '/v1/projects/7/investigations/outcomes') {
      state.outcomesCalls += 1;
      if (state.outcomesFailures-- > 0) return route.fulfill({ status: 500, json: { message: 'Failed' } });
      const keys = ['confirmed-issue', 'data-error', 'benign-pattern', 'insufficient-evidence', 'policy-exception', 'duplicate'];
      const zero = () => Object.fromEntries(keys.map((k) => [k, 0]));
      const closed = state.investigations.filter((v) => v.status === 'closed');
      const dispositions = zero();
      for (const v of closed) dispositions[v.disposition] += 1;
      const families = closed.length === 0 ? [] : [{ family: 'similarity', ...dispositions, total: closed.length }];
      const collectors = closed.length === 0 ? [] : [{ ...dispositions, actorId: 41, displayName: 'Aminata', total: closed.length },
        { ...dispositions, actorId: null, displayName: null, total: closed.length }];
      return respond({ status: { open: state.investigations.length - closed.length, closed: closed.length,
        reopened: state.investigations.filter((v) => v.events.some((e) => e.kind === 'reopened')).length },
      dispositions, timeToClose: closed.length === 0 ? null : { median: 2, longest: 5 },
      months: [{ month: '2026-09', ...zero() }, { month: '2026-10', ...dispositions }], families, collectors,
      collectorsOmitted: 0, hiddenFindings: closed.length === 0 ? 0 : 1, generatedAt: '2026-10-11T00:00:00.000Z' });
    }
    // Existing investigation tests receive an empty, permission-scoped F8 panel.
    if (/^\/v1\/projects\/7\/investigations\/[^/]+\/cases$/.test(path)) {
      const id = path.split('/')[5]; const inv = state.investigations.find(v => v.id === id);
      return respond({ revision: inv?.revision ?? 1, status: inv?.status ?? 'open', canLink: inv?.status !== 'closed', canRemove: inv?.status !== 'closed', eventCount: 0, items: [], history: [], hiddenLinks: 0, hiddenEvents: 0, nextBefore: null });
    }
    if (path === '/v1/projects/7/investigations/notifications') return respond({ items: state.investigationNotifications ?? [] });
    const notificationRead = /^\/v1\/projects\/7\/investigations\/notifications\/([^/]+)\/read$/.exec(path);
    if (notificationRead) {
      state.investigationNotificationReads = [...(state.investigationNotificationReads ?? []), notificationRead[1]];
      state.investigationNotifications = state.investigationNotifications.filter(item => item.id !== notificationRead[1]);
      return respond({ ok: true });
    }
    if (path === '/v1/projects/7/investigations/attachment-review') {
      if (req.method() === 'PUT') {
        state.attachmentReviewWrite = req.postDataJSON();
        state.attachmentReviewDays = state.attachmentReviewWrite.days;
      }
      const days = state.attachmentReviewDays ?? null;
      return respond({ days, items: days == null ? [] : (state.attachmentReviewItems ?? []), truncated: false });
    }
    const keepPath = /^\/v1\/projects\/7\/investigations\/([^/]+)\/attachments\/([^/]+)\/review$/.exec(path);
    if (keepPath) {
      const [, investigationId, id] = keepPath;
      const decision = req.postDataJSON();
      const attachment = state.investigationAttachments.find(item => item.investigationId === investigationId && item.id === id);
      Object.assign(attachment, { reviewDue: false, nextReviewDate: decision.nextReviewDate });
      state.attachmentReviewItems = state.attachmentReviewItems.filter(item => item.id !== investigationId);
      state.keepDecision = decision;
      return respond({ nextReviewDate: decision.nextReviewDate });
    }
    const attachmentsPath = /^\/v1\/projects\/7\/investigations\/([^/]+)\/attachments(?:\/([^/]+))?$/.exec(path);
    if (attachmentsPath) {
      const [, investigationId, id] = attachmentsPath;
      const attachments = state.investigationAttachments ?? [];
      if (id == null) return respond({ items: attachments.filter(item => item.investigationId === investigationId), maxBytes: 5242880, maxFiles: 10 });
      if (req.method() === 'PUT') {
        const name = decodeURIComponent(req.headers()['x-attachment-name']);
        const contents = req.postDataBuffer();
        state.investigationAttachmentBytes = contents;
        state.investigationAttachments = [...attachments, { id, investigationId, name, size: contents.length,
          addedByName: 'Test reviewer', addedAt: '2026-11-29T01:00:00Z' }];
        return route.fulfill({ status: 201, json: { replayed: false, removed: false } });
      }
      if (req.method() === 'DELETE') {
        state.investigationAttachments = attachments.filter(item => item.id !== id);
        return respond({ removed: true });
      }
      return route.fulfill({ contentType: 'application/octet-stream', body: state.investigationAttachmentBytes });
    }
    // F6 investigations, with revisions as the server keeps them.
    if (path === '/v1/projects/7/investigations/workload') {
      const open = state.investigations.filter(v => v.status === 'open');
      const count = list => ({ open: list.length, overdue: list.filter(v => v.dueDate && v.dueDate < '2026-11-08').length });
      const assigned = open.filter(v => v.assignedTo === 1);
      return respond({ total: count(open), unassigned: count(open.filter(v => v.assignedTo == null)), unavailable: { open: 0, overdue: 0 },
        managers: assigned.length ? [{ id: 1, name: 'Test reviewer', ...count(assigned) }] : [], omittedManagers: 0 });
    }
    if (path === '/v1/projects/7/investigations/assignees') return respond({ candidates: [{ id: 1, displayName: 'Test reviewer' }], truncated: false });
    const investigationPath = /^\/v1\/projects\/7\/investigations(?:\/([^/]+)(?:\/(notes|close|reopen|assignment))?)?$/.exec(path);
    if (investigationPath != null) {
      const [, id, action] = investigationPath;
      const summary = (v) => ({ id: v.id, title: v.title, status: v.status, disposition: v.disposition, revision: v.revision, findings: v.findings.length,
        assignedTo: v.assignedTo ?? null, dueDate: v.dueDate ?? null, overdue: v.status === 'open' && v.dueDate != null && v.dueDate < '2026-11-08' });
      if (req.method() === 'GET' && id == null) return respond(state.investigations.map(summary).filter(v =>
        (!url.searchParams.get('status') || v.status === url.searchParams.get('status')) &&
        (!url.searchParams.get('assignee') || (url.searchParams.get('assignee') === 'unassigned' ? v.assignedTo == null : v.assignedTo === Number(url.searchParams.get('assignee') === 'me' ? 1 : url.searchParams.get('assignee')))) &&
        (url.searchParams.get('overdue') !== 'true' || v.overdue)));
      const data = req.method() === 'POST' ? req.postDataJSON() : null;
      if (data != null) state.investigationWrites.push({ path, data, ifMatch: req.headers()['if-match'] ?? null });
      if (data != null && state.investigationFailures-- > 0) return route.fulfill({ status: 500, json: { message: 'Failed' } });
      const event = (kind, extra = {}) => ({ id: Date.now() + Math.random(), kind, actorName: 'Test reviewer', createdAt: '2026-10-10T12:00:00.000Z', note: null, disposition: null, findingIds: null, ...extra });
      if (id == null) {
        const v = { id: `inv-${state.investigations.length + 1}`, title: data.title, status: 'open', disposition: null, revision: 1, openedByName: 'Test reviewer',
          findings: data.findingIds.map((f) => ({ id: f, rule: 'near-duplicate', title: `Finding ${f}`, outcome: 'inconclusive', xmlFormId: 'health', instanceId: `uuid:${f}`, relatedInstanceId: null })),
          hiddenFindings: 0, events: [event('opened', { findingIds: data.findingIds })] };
        if (data.autoAssign) {
          Object.assign(v, { assignedTo: 1, assigneeName: 'Test reviewer', assigneeAvailable: true });
          v.events.push(event('note', { note: 'Automatically assigned to Test reviewer.' }));
        }
        state.investigations.unshift(v);
        return route.fulfill({ status: 201, json: v });
      }
      const v = state.investigations.find((x) => x.id === id);
      if (action == null) return respond(v);
      if (action !== 'notes') {
        if (state.investigationStale) { state.investigationStale = false; v.revision += 1; return route.fulfill({ status: 412, json: { message: 'Stale' } }); }
        expect(req.headers()['if-match']).toBe(`"investigation-${v.revision}"`);
        v.revision += 1;
      }
      if (action === 'notes') v.events.push(event('note', { note: data.note }));
      if (action === 'assignment') { v.assignedTo = data.assignedTo; v.assigneeName = data.assignedTo == null ? null : 'Test reviewer'; v.assigneeAvailable = data.assignedTo == null ? null : true; v.dueDate = data.dueDate; v.events.push(event('note', { note: `Assignment changed: ${v.assigneeName ?? 'Unassigned'}; due ${v.dueDate ?? 'not set'}. Reason: ${data.reason}` })); }
      if (action === 'close') { v.status = 'closed'; v.disposition = data.disposition; v.events.push(event('closed', { note: data.conclusion, disposition: data.disposition })); }
      if (action === 'reopen') { v.status = 'open'; v.disposition = null; v.events.push(event('reopened', { note: data.reason })); }
      return route.fulfill({ status: action === 'notes' ? 201 : 200, json: v });
    }
    // K3 asset status: the predicate list, then one predicate's projection.
    if (/^\/v1\/field-data\/projects\/\d+\/assets\/projection$/.test(path)) {
      const predicate = url.searchParams.get('predicate');
      state.projectionCalls.push(url.search);
      if (state.projectionFailures-- > 0) return route.fulfill({ status: 500, json: { message: 'Failed' } });
      const p = state.projection ?? { predicates: [], assets: [], summary: { byValue: [], byStatus: {} }, excluded: { notReadable: 0, sourceDeleted: 0 }, truncated: false };
      const areaPredicate = url.searchParams.get('areaPredicate');
      const { byArea, columns, ...plain } = p;
      const compared = url.searchParams.getAll('compare');
      return respond({ ...plain, predicate, areaPredicate, at: '2026-10-10T00:00:00.000Z', knownAt: '2026-10-10T00:00:00.000Z',
        ...(areaPredicate == null ? {} : { byArea }),
        ...(compared.length === 0 ? {} : { columns: columns.filter(column => [predicate, ...compared].includes(column.predicate)) }),
        assets: predicate == null ? [] : p.assets.filter((a) => !url.searchParams.get('assetType') || a.assetType === url.searchParams.get('assetType')) });
    }
    // K5 suggested duplicates.
    const duplicates = /^\/v1\/field-data\/projects\/\d+\/assets\/duplicates(?:\/dismissals(?:\/([^/]+)\/withdraw)?)?$/.exec(path);
    if (duplicates != null) {
      if (req.method() === 'GET') return respond({ pairs: state.duplicatePairs, total: state.duplicatePairs.length, truncated: false, capped: state.duplicateCapped === true, dismissed: state.duplicateDismissed });
      const withdrawId = duplicates[1];
      state.duplicateWrites.push({ path, data: withdrawId == null ? req.postDataJSON() : null });
      if (withdrawId != null) {
        const d = state.duplicateDismissed.find((x) => x.id === withdrawId);
        state.duplicateDismissed = state.duplicateDismissed.filter((x) => x !== d);
        state.duplicatePairs.push({ a: d.a, b: d.b, reasons: ['same-name'] });
        return respond({ id: withdrawId, withdrawn: true });
      }
      const data = req.postDataJSON();
      const pair = state.duplicatePairs.find((p) => p.a.id === data.assetIds[0] && p.b.id === data.assetIds[1]);
      state.duplicatePairs = state.duplicatePairs.filter((p) => p !== pair);
      state.duplicateDismissed.push({ id: 'dis-1', a: pair.a, b: pair.b, reason: data.reason, actorName: 'Test reviewer', createdAt: '2026-10-11T12:00:00.000Z' });
      return route.fulfill({ status: 201, json: { id: 'dis-1' } });
    }
    // K4 merges, splits and their undoing.
    const identity = /^\/v1\/field-data\/projects\/7\/assets\/(?:([^/]+)\/(operations|merge|split)|operations\/([^/]+)\/undo)$/.exec(path);
    if (identity != null) {
      const [, assetId, action, undoId] = identity;
      const byId = (id) => state.assets.find((a) => a.id === id);
      const label = (a) => ({ id: a.id, name: a.name, externalId: a.externalId });
      const view = (op) => ({ ...op, asset: label(byId(op.assetId)), otherAsset: label(byId(op.otherAssetId)),
        undoable: op.undoneAt == null && state.assetOperations.filter((o) => o.undoneAt == null).at(-1) === op });
      if (action === 'operations') return respond(state.assetOperations.filter((op) => [op.assetId, op.otherAssetId].includes(assetId)).map(view).reverse());
      const data = req.postDataJSON();
      state.identityWrites.push({ path, data, ifMatch: req.headers()['if-match'] ?? null });
      if (undoId != null) {
        const op = state.assetOperations.find((o) => o.id === undoId);
        Object.assign(op, { undoneAt: '2026-10-11T12:00:00.000Z', undoReason: data.reason, undoneByName: 'Test reviewer' });
        const other = byId(op.otherAssetId);
        if (op.kind === 'merge') Object.assign(other, { status: 'active', mergedIntoAsset: null });
        byId(op.assetId).revision += 1;
        return respond(op);
      }
      const asset = byId(assetId);
      if (req.headers()['if-match'] !== `"asset-${asset.revision}"`) return route.fulfill({ status: 412, json: { message: 'Stale' } });
      asset.revision += 1;
      let otherAssetId = data.mergedAssetId;
      if (action === 'merge') Object.assign(byId(otherAssetId), { status: 'merged', mergedIntoAsset: label(asset) });
      else {
        otherAssetId = '66666666-6666-4666-8666-666666666666';
        state.assets.push({ id: otherAssetId, name: data.name, externalId: data.externalId, assetType: data.assetType, revision: 1, status: 'active' });
      }
      const op = { id: `op-${state.assetOperations.length + 1}`, kind: action, assetId, otherAssetId, reason: data.reason,
        createdAt: '2026-10-11T11:00:00.000Z', undoneAt: null, undoReason: null, actorName: 'Test reviewer', undoneByName: null,
        observations: action === 'merge' ? 2 : data.observationIds.length };
      state.assetOperations.push(op);
      return route.fulfill({ status: 201, json: op, headers: { etag: `"asset-${asset.revision}"` } });
    }
    const assetRoot = '/v1/field-data/projects/7/assets';
    if (path.startsWith(assetRoot)) {
      const asset = state.assets.find(item => path.endsWith(`/${item.id}`)) ?? state.assets[0];
      if (req.method() === 'GET' && path !== assetRoot && state.assetGate != null) { const hold = state.assetGate; state.assetGate = null; await hold; }
      if (req.method() === 'GET' && path === assetRoot)
        return respond({ items: state.assets.filter((a) => state.listMerged || a.status !== 'merged'), allowed: canOverride, nextCursor: null });
      if (req.method() === 'GET') return respond({ asset, allowed: canOverride,
        history: state.assetHistory, facts: state.assetHistory.length ? [state.assetHistory[0]] : [],
        tasks: url.searchParams.get('knownAt') ? [] : state.assetTasks, at: '2026-10-09T09:00:00Z', knownAt: '2026-10-09T09:00:00Z' });
      const data = req.postDataJSON();
      state.assetWrites.push({ path, data, headers: req.headers() });
      if (state.assetFailures-- > 0) return route.fulfill({ status: 503, json: { message: 'Retry asset' } });
      if (path === assetRoot) {
        expect(data.xmlFormId).toBe('health');
        state.assets.push({ id: '55555555-5555-4555-8555-555555555555', ...data, revision: 1 });
        return respond(state.assets[0]);
      }
      if (path.endsWith('/observations')) {
        expect(req.headers()['if-match']).toBe(`"asset-${asset.revision}"`);
        if (state.assetConflict) { state.assetConflict = false; asset.revision += 1; return route.fulfill({ status: 412, json: { message: 'Stale' } }); }
        asset.revision += 1;
        state.assetHistory.unshift({ id: data.requestId, ...data, actorId: 1, recordedAt: '2026-10-09T08:00:00Z',
          integrityStatus: 'verified', sourceUrl: `/v1/field-data/claim-versions/${versionId}`,
          freshness: { status: 'expired', dueAt: '2026-01-11T00:00:00Z', expiresAt: '2026-01-13T00:00:00Z',
            limitations: 'Supervisor-defined age policy; no confidence or verification of field conditions.' } });
        return respond({ id: data.requestId, revision: asset.revision });
      }
      if (path.endsWith('/refresh')) {
        const generated = state.assetTasks.length ? 0 : 1;
        if (generated) state.assetTasks.push({ id: 'task-1', predicate: 'condition', status: 'queued', dueAt: '2026-01-11T00:00:00Z' });
        return respond({ generated });
      }
    }
    if (path === '/v1/field-data/review-queue') {
      state.queueRequests.push(Object.fromEntries(url.searchParams));
      if (state.queueFailures-- > 0) return route.fulfill({ status: 503, json: { message: 'Unavailable' } });
      if (delayOpen && url.searchParams.get('status') === 'open') await openWait;
      const matches = url.searchParams.get('projectId') === '7' && url.searchParams.get('xmlFormId') === 'health' && url.searchParams.get('status') === state.status;
      return respond({ items: matches ? [{ id: caseId, claimVersionId: versionId, revision: state.revision, status: state.status, priority: 'normal', reasonCodes: ['missing-evidence', 'provenance-degraded'], assignedTo: state.assignedTo, claim: { ordinal: 1, current: true, rootInstanceId: 'uuid:original' }, etag: etag(state.revision) }] : [], nextCursor: null });
    }
    if (path === `/v1/field-data/claim-versions/${versionId}/evidence`) return respond({ items: [{ id: 'evidence-1', sourceKind: 'submission-xml', integrityStatus: 'verified', downloadUrl: '/v1/field-data/evidence/evidence-1/content' }], nextCursor: null });
    if (path === `/v1/field-data/claim-versions/${versionId}/graph`) {
      state.graphRequests = (state.graphRequests || 0) + 1;
      if (state.graphWait) await state.graphWait;
      if (state.graphFailures-- > 0) return route.fulfill({ status: 503, json: { message: 'Unavailable' } });
      return respond({ generatedAt: '2026-10-09T09:00:00Z', complete: false,
        presence: { status: 'insufficient_evidence', limitations: 'Stored-byte integrity does not establish physical presence.' },
        limitations: ['Capture clock accuracy is unknown.'],
        nodes: [{ id: `claim-version:${versionId}`, sourceId: versionId, type: 'claim-version' },
          { id: 'evidence:original', sourceId: 'original', type: 'evidence', name: '<img src=x onerror=alert(1)>',
            integrityStatus: 'mismatch', sourceUrl: '/v1/field-data/evidence/original' }],
        edges: [{ id: 'relationship', from: 'evidence:original', to: `claim-version:${versionId}`, relation: 'contradicts' }],
        timeline: [{ id: 'capture', nodeId: `claim-version:${versionId}`, kind: 'reported-capture', timeBasis: 'reported', at: null }] });
    }
    if (path === `/v1/field-data/review-queue/${caseId}`) return respond({ claim: { id: versionId, provenance: { origin: 'collected', capturedAt: '2026-10-03T09:00:00Z', receivedAt: '2026-10-03T10:00:00Z', integrityHash: 'abcdef', degraded: null }, degraded: null }, decisions: state.decisions, reversalRequired: state.decisions.some(d => ['accepted', 'rejected'].includes(d.outcome)), overridePolicy: { allowed: canOverride, reasonCodes: canOverride ? ['verified-by-supervisor'] : [] } });
    if (path.endsWith('/comparison')) {
      state.comparisonRequests += 1;
      if (state.comparisonFailures-- > 0) return route.fulfill({ status: 503, json: { message: 'Unavailable' } });
      const source = { instanceId: 'original-version', current: true, formVersion: '1',
        provenance: { origin: 'collected', capturedAt: null, degraded: { capturedAt: 'unknown' } },
        integrityStatus: 'verified', xmlDownloadUrl: '/v1/original-version.xml' };
      return respond({ mapping: { revision: state.mappingRevision, etag: `"backcheck-mapping-${state.mappingRevision}"`,
        allowed: canOverride, history: state.mappingHistory },
        availablePaths: { original: ['/name[1]', '/note[1]'], backcheck: ['/name[1]', '/age[1]'] },
        comparisonMode: state.mappingRevision ? 'mapped' : 'exact-path', original: source, backcheck: { ...source, instanceId: 'linked-version', current: false,
        xmlDownloadUrl: '/v1/linked-version.xml' },
      ...(comparisonUnavailable ? { unavailableReason: 'source-integrity' } : state.mappingRevision && state.mappingHistory.length ? {
        summary: { same: 0, changed: 1, missingOriginal: 0, missingBackcheck: 0, unmappedOriginal: 1, unmappedBackcheck: 1 },
        rows: [{ path: 'mapped:/name[1]', originalPath: '/name[1]', backcheckPath: '/name[1]', label: 'Respondent',
          original: '<img src=x onerror=alert(1)>', backcheck: 'Corrected', status: 'changed' },
          { path: 'original:/note[1]', originalPath: '/note[1]', backcheckPath: null, original: 'Observed', backcheck: null, status: 'unmappedOriginal' }]
      } : {
        summary: { same: 0, changed: 1, missingOriginal: 1, missingBackcheck: 1 },
        rows: [{ path: '/name[1]', original: '<img src=x onerror=alert(1)>', backcheck: 'Corrected', status: 'changed' },
          { path: '/age[1]', original: null, backcheck: '', status: 'missingOriginal' },
          { path: '/note[1]', original: 'Observed', backcheck: null, status: 'missingBackcheck' }] }) });
    }
    // O4: with workload, the original collector, open counts and a suggestion.
    if (path.endsWith('/backcheck-forms') && state.workload) return respond([
      { id: 1, xmlFormId: 'health', name: 'Original', assignees: [
        { id: 41, name: 'First collector', pending: 0, overdue: 0, linkedRecently: 0, original: true, suggested: false },
        { id: 42, name: 'Second collector', pending: 2, overdue: 1, linkedRecently: 0, original: false, suggested: false },
        { id: 43, name: 'Replacement collector', pending: 0, overdue: 0, linkedRecently: 3, original: false, suggested: true }] },
      { id: 2, xmlFormId: 'verification', name: 'Verification', assignees: [
        { id: 42, name: 'Second collector', pending: 2, overdue: 1, linkedRecently: 0, original: false, suggested: true }] }]);
    if (path.endsWith('/backcheck-forms')) return respond([{ id: 1, xmlFormId: 'health', name: 'Original', assignees: [{ id: 42, name: 'Second collector' }, { id: 43, name: 'Replacement collector' }] }, { id: 2, xmlFormId: 'verification', name: 'Verification', assignees: [{ id: 43, name: 'Replacement collector' }] }]);
    if (path.endsWith('/backcheck-assignees')) return respond([{ id: 42, name: 'Second collector' }, { id: 43, name: 'Replacement collector' }]);
    if (req.method() === 'GET' && path.endsWith('/backchecks')) return respond(state.backchecks);
    if (req.method() === 'POST' && path.endsWith('/mapping')) {
      const data = req.postDataJSON();
      const headers = req.headers();
      state.mappingRequests.push({ data, headers });
      expect(headers['if-match']).toBe(`"backcheck-mapping-${state.mappingRevision}"`);
      expect(data.requestId).toMatch(/^[0-9a-f-]{36}$/);
      if (state.mappingConflict) {
        state.mappingRevision += 1;
        state.mappingConflict = false;
        return route.fulfill({ status: 412, json: { message: 'Stale mapping' } });
      }
      if (state.mappingFailures-- > 0) return route.fulfill({ status: 503, json: { message: 'Retry mapping' } });
      state.mappingRevision += 1;
      state.mappingHistory.unshift({ id: data.requestId, revision: state.mappingRevision,
        actorName: 'Supervisor', createdAt: '2026-10-09T08:00:00Z', note: data.note, pairs: data.pairs });
      return respond({ revision: state.mappingRevision });
    }
    if (['POST', 'PATCH'].includes(req.method())) {
      const data = req.postDataJSON();
      const headers = req.headers();
      state.mutations.push({ path, data, headers });
      expect(headers['if-match']).toBe(etag(state.revision));
      if (path.endsWith('/assignment') || path.endsWith('/decisions'))
        expect(headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
      if (path.endsWith('/assignment')) {
        if (state.conflictFailures-- > 0) {
          state.revision += 1;
          state.staleWrites += 1;
          return route.fulfill({ status: 412, json: { code: 412.1, message: 'Refresh and retry.' } });
        }
        if (state.assignmentFailures-- > 0) return route.fulfill({ status: 503, json: { message: 'Retry assignment' } });
        state.assignedTo = data.assignedTo;
        state.status = data.status;
      } else if (path.endsWith('/backchecks')) {
        expect(data.requestId).toMatch(/^[0-9a-f-]{36}$/);
        state.backchecks.push({ id: state.backchecks.length === 0 ? backcheckId : '44444444-4444-4444-8444-444444444444', status: 'requested', responseXmlFormId: data.responseXmlFormId, assignedTo: data.assignedTo, assigneeName: data.assignedTo === 43 ? 'Replacement collector' : 'Second collector', question: data.question });
      } else if (path.endsWith('/cancel')) {
        expect(data.requestId).toMatch(/^[0-9a-f-]{36}$/);
        state.backchecks[0] = { ...state.backchecks[0], status: 'cancelled',
          cancellationReason: data.reason, cancelledBy: 1, cancelledAt: '2026-10-08T10:00:00Z' };
      } else if (path.endsWith('/link')) {
        state.backchecks[0] = { ...state.backchecks[0], status: 'linked', responseInstanceId: data.instanceId, responseCapturedAt: null, responseDegraded: { capturedAt: 'unknown' } };
      } else if (path.endsWith('/decisions')) {
        expect(data.override).toBe(canOverride);
        state.decisions.push({ id: `decision-${state.decisions.length + 1}`, override: data.override, outcome: data.outcome, reasonCode: data.reasonCode, note: data.note, reviewerId: 1, createdAt: '2026-10-03T11:00:00Z' });
        state.status = data.outcome === 'needs-evidence' ? 'open' : 'resolved';
        state.assignedTo = null;
      } else throw new Error(`Unexpected mutation: ${path}`);
      state.revision += 1;
      return respond({ revision: state.revision }, state.revision);
    }
    return respond([]);
  });
  await page.goto(`${appUrl}/field-data/review`);
  await expect(page.getByRole('heading', { name: 'Review Queue', exact: true })).toBeVisible();
  return { state, errors, releaseOpen, releaseMetrics };
};

const openInspection = async page => {
  await page.getByText('Inspect evidence and decision history', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Claim provenance' })).toBeVisible();
};

test('a project without forms keeps its project-level panels', async ({ page }) => {
  const { errors } = await setup(page, { emptyProject: true, manageProject: true });
  await expect(page.locator('#review-claims')).toContainText('no forms', { ignoreCase: true });
  await expect(page.locator('#review-findings')).toBeVisible();
  await expect(page.locator('#review-sensor-keys')).toBeVisible();
  await expect(page.locator('.fd-review-toc')).toBeVisible();
  expect(errors).toEqual([]);
});

test('sidebar queue uses claim reviews with project and form selectors', async ({ page }) => {
  const { state, errors } = await setup(page);
  await expect(page.getByRole('button', { name: 'Assign to me' })).toBeVisible();
  await openInspection(page);
  await expect(page.getByText('collected', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download original' })).toHaveAttribute('href', '/v1/field-data/evidence/evidence-1/content');
  await expect(page.getByText('No prior decisions.')).toBeVisible();
  await page.locator('#review-form').selectOption('nutrition');
  await expect(page.getByText('No open claim review cases for this form.')).toBeVisible();
  await page.locator('#review-project').selectOption('8');
  await expect(page.locator('#review-form')).toHaveValue('water');
  await expect.poll(() => state.queueRequests.at(-1)?.projectId).toBe('8');
  expect(state.queueRequests.at(-1).xmlFormId).toBe('water');
  expect(errors).toEqual([]);
});

test('workload metrics show elapsed age and refresh when the form changes', async ({ page }) => {
  await setup(page, { readOnly: true });
  const metrics = page.getByRole('region', { name: 'Review workload' });
  await expect(metrics).toContainText('2 hr');
  await expect(metrics).toContainText('No data');
  await metrics.getByText('Reasons for active cases', { exact: true }).click();
  await expect(metrics).toContainText('provenance-degraded: 1');
  await page.locator('#review-form').selectOption('nutrition');
  await expect(metrics).toContainText('No active routing reasons.');
  await expect(metrics).not.toContainText('2 hr');
});

test('workload failure offers retry without hiding the review queue', async ({ page }) => {
  await setup(page, { failMetrics: true });
  await expect(page.getByRole('button', { name: 'Assign to me' })).toBeVisible();
  await page.getByRole('button', { name: 'Retry workload' }).click();
  await expect(page.getByRole('region', { name: 'Review workload' })).toContainText('2 hr');
});

test('late workload response cannot replace the selected form totals', async ({ page }) => {
  const { releaseMetrics } = await setup(page, { delayMetrics: true });
  await expect(page.getByRole('button', { name: 'Assign to me' })).toBeVisible();
  await page.locator('#review-form').selectOption('nutrition');
  const metrics = page.getByRole('region', { name: 'Review workload' });
  await expect(metrics).toContainText('No data');
  const oldResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/metrics') && url.searchParams.get('xmlFormId') === 'health';
  });
  releaseMetrics();
  await oldResponse;
  await expect(metrics).not.toContainText('2 hr');
});

test('read-only reviewer can inspect but cannot assign or decide', async ({ page }) => {
  const { errors } = await setup(page, { readOnly: true });
  await expect(page.locator('#fd-sidebar').getByRole('link', { name: 'Review', exact: true })).toBeVisible();
  await openInspection(page);
  await expect(page.getByRole('button', { name: 'Assign to me' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Accept claim' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('reviewer assigns, requests and links a back-check, then records a decision', async ({ page }) => {
  const { state, errors } = await setup(page);
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await page.getByRole('button', { name: 'In review', exact: true }).click();
  await openInspection(page);
  await page.getByLabel('App User', { exact: true }).selectOption('42');
  await page.getByLabel('What should they verify?').fill('Verify the visit date.');
  await page.getByRole('button', { name: 'Request back-check', exact: true }).click();
  await expect.poll(() => state.backchecks.length).toBe(1);
  await openInspection(page);
  await page.getByLabel('Decision reason', { exact: true }).fill('Verified the original and field result.');
  await expect(page.getByRole('button', { name: 'Accept claim', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Reject claim', exact: true })).toBeDisabled();
  await page.getByLabel('Synced back-check submission ID').fill('uuid:backcheck');
  await page.getByRole('button', { name: 'Link field result' }).click();
  await expect.poll(() => state.backchecks[0].status).toBe('linked');
  await openInspection(page);
  await expect(page.getByRole('link', { name: 'uuid:backcheck', exact: true })).toHaveAttribute('href', '/projects/7/forms/health/submissions/uuid%3Abackcheck');
  await expect(page.getByText(/Capture time: unknown/)).toBeVisible();
  await page.getByLabel('Reason code', { exact: true }).selectOption('provenance-degraded');
  await page.getByRole('button', { name: 'Accept claim', exact: true }).click();
  await expect.poll(() => state.status).toBe('resolved');
  await page.getByRole('button', { name: 'Resolved', exact: true }).click();
  await openInspection(page);
  await expect(page.getByText(/accepted · provenance-degraded/)).toBeVisible();
  expect(state.mutations.map(mutation => mutation.headers['if-match'])).toEqual([etag(1), etag(2), etag(3), etag(4)]);
  expect(errors).toEqual([]);
});

test('reviewer cancels a pending visit with a reason and retains it when requesting a replacement', async ({ page }) => {
  const { state, errors } = await setup(page);
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await page.getByRole('button', { name: 'In review', exact: true }).click();
  await openInspection(page);
  await page.getByLabel('App User', { exact: true }).selectOption('42');
  await page.getByLabel('What should they verify?').fill('Verify the visit date.');
  await page.getByRole('button', { name: 'Request back-check', exact: true }).click();
  await expect.poll(() => state.backchecks.length).toBe(1);
  await openInspection(page);
  const cancel = page.getByRole('button', { name: 'Cancel back-check', exact: true });
  await expect(cancel).toBeDisabled();
  await page.getByLabel('Cancellation reason', { exact: true }).fill('Collector is unavailable.');
  await cancel.click();
  await expect.poll(() => state.backchecks[0].status).toBe('cancelled');
  await openInspection(page);
  await expect(page.getByText('Cancellation reason: Collector is unavailable.')).toBeVisible();
  await expect(page.getByLabel('Synced back-check submission ID')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Request back-check', exact: true })).toBeVisible();
  await page.getByLabel('App User', { exact: true }).selectOption('43');
  await page.getByLabel('What should they verify?').fill('Arrange a replacement visit.');
  await page.getByRole('button', { name: 'Request back-check', exact: true }).click();
  await expect.poll(() => state.backchecks.length).toBe(2);
  expect(state.backchecks.map(backcheck => backcheck.assignedTo)).toEqual([42, 43]);
  await openInspection(page);
  await expect(page.getByText('Cancellation reason: Collector is unavailable.')).toBeVisible();
  expect(state.mutations.map(mutation => mutation.headers['if-match']))
    .toEqual([etag(1), etag(2), etag(3), etag(4)]);
  expect(errors).toEqual([]);
});

test('queue failure offers retry', async ({ page }) => {
  await setup(page, { failQueue: true });
  await expect(page.getByText('Review cases could not be loaded.')).toBeVisible();
  await page.locator('.review-queue').getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('button', { name: 'Assign to me' })).toBeVisible();
});

test('unchanged assignment retry reuses its idempotency key', async ({ page }) => {
  const { state } = await setup(page, { failAssignment: true });
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await expect.poll(() => state.mutations.length).toBe(1);
  await expect(page.getByRole('button', { name: 'Assign to me' })).toBeEnabled();
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await expect.poll(() => state.mutations.length).toBe(2);
  expect(state.mutations[0].headers['idempotency-key']).toBe(state.mutations[1].headers['idempotency-key']);
});

test('empty permissions show an explicit empty state', async ({ page }) => {
  const { state, errors } = await setup(page, { noProjects: true });
  await expect(page.getByText('No projects with submission read access are available.')).toBeVisible();
  expect(state.queueRequests).toHaveLength(0);
  expect(errors).toEqual([]);
});


test('late response from an old status cannot overwrite the selected queue', async ({ page }) => {
  const { state, releaseOpen, errors } = await setup(page, { delayOpen: true });
  await expect.poll(() => state.queueRequests.length).toBe(1);
  await page.getByRole('button', { name: 'In review', exact: true }).click();
  await expect(page.getByText('No in-review claim review cases for this form.')).toBeVisible();
  const oldResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/review-queue') && url.searchParams.get('status') === 'open';
  });
  releaseOpen();
  await (await oldResponse).finished();
  await expect(page.getByText('No in-review claim review cases for this form.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Assign to me' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('administrator retains submission quality rules as a secondary tool', async ({ page }) => {
  const { state } = await setup(page, { manageQuality: true });
  await expect(page.getByRole('button', { name: 'Assign to me' })).toBeVisible();
  expect(state.qualityLoaded).toBeUndefined();
  await page.getByText('Submission quality checks and rules', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Submission quality review' })).toBeVisible();
  await expect(page.getByText('Quality rules', { exact: true })).toBeVisible();
  expect(state.qualityLoaded).toBe(true);
});


test('supervisor can explicitly accept with an audited override', async ({ page }) => {
  const { state } = await setup(page, { canOverride: true });
  await page.goto(`${appUrl}/field-data/review`);
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await page.getByRole('button', { name: 'In review', exact: true }).click();
  await openInspection(page);
  const accept = page.getByRole('button', { name: 'Accept with supervisor override' });
  await expect(accept).toBeDisabled();
  await page.getByLabel('Decision reason', { exact: true }).fill('Verified with the field supervisor.');
  await accept.click();
  await expect.poll(() => state.status).toBe('resolved');
  await page.getByRole('button', { name: 'Resolved', exact: true }).click();
  await openInspection(page);
  await expect(page.getByText(/Supervisor override · accepted/)).toBeVisible();
  expect(state.mutations.at(-1).data).toMatchObject({ outcome: 'accepted', override: true,
    reasonCode: 'verified-by-supervisor', note: 'Verified with the field supervisor.' });
});


test('stale assignment refreshes revision and form conflict totals before retry', async ({ page }) => {
  const { state, errors } = await setup(page, { staleAssignment: true });
  const metrics = page.getByRole('region', { name: 'Review workload' });
  await expect(metrics).toContainText('Stale write conflicts: 0');
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await expect(metrics).toContainText('Stale write conflicts: 1');
  await metrics.getByText('Stale write conflicts: 1', { exact: true }).click();
  await expect(metrics).toContainText('Assignment: 1');
  await expect(metrics).toContainText('Refresh the case before retrying.');
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await expect.poll(() => state.status).toBe('in-review');
  expect(state.mutations.map(m => m.headers['if-match'])).toEqual([etag(1), etag(2)]);
  expect(state.mutations[0].headers['idempotency-key']).not.toBe(state.mutations[1].headers['idempotency-key']);
  expect(errors).toEqual([]);
  await page.locator('#review-form').selectOption('nutrition');
  await expect(metrics).toContainText('Stale write conflicts: 0');
  await expect(metrics).toContainText('No stale write conflicts recorded.');
});


test('supervisor reopens a resolved case and replaces its decision without erasing history', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await page.getByRole('button', { name: 'In review', exact: true }).click();
  await openInspection(page);
  await page.getByLabel('Decision reason', { exact: true }).fill('Initial supervisor assessment.');
  await page.getByRole('button', { name: 'Accept with supervisor override' }).click();
  await page.getByRole('button', { name: 'Resolved', exact: true }).click();
  await openInspection(page);
  const reopen = page.getByRole('button', { name: 'Reopen for review', exact: true });
  await expect(reopen).toBeDisabled();
  await page.getByLabel('Reason for reopening').fill('New field information requires review.');
  await reopen.click();
  await expect.poll(() => state.status).toBe('open');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await page.getByRole('button', { name: 'In review', exact: true }).click();
  await openInspection(page);
  await expect(page.getByRole('button', { name: 'Accept claim', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reject claim', exact: true })).toHaveCount(0);
  await page.getByLabel('Decision reason', { exact: true }).fill('Original decision corrected after verification.');
  await page.getByRole('button', { name: 'Replace decision with rejection' }).click();
  await page.getByRole('button', { name: 'Resolved', exact: true }).click();
  await openInspection(page);
  expect(state.decisions.map(d => d.outcome)).toEqual(['accepted', 'needs-evidence', 'rejected']);
  await expect(page.getByText(/accepted · verified-by-supervisor/)).toBeVisible();
  await expect(page.getByText(/needs-evidence · reopen-for-review/)).toBeVisible();
  await expect(page.getByText(/rejected · reconsidered-decision/)).toBeVisible();
  expect(state.mutations.map(m => m.headers['if-match'])).toEqual([etag(1), etag(2), etag(3), etag(4), etag(5)]);
  expect(errors).toEqual([]);
});


test('ordinary reviewers cannot replace the terminal decision of a reopened case', async ({ page }) => {
  const { state } = await setup(page);
  state.decisions.push({ id: 'prior-decision', outcome: 'rejected', override: false,
    reasonCode: 'provenance-degraded', note: 'Original decision.', reviewerId: 1 });
  state.status = 'in-review';
  state.assignedTo = 1;
  await page.getByRole('button', { name: 'In review', exact: true }).click();
  await openInspection(page);
  await expect(page.getByText('This reopened case requires a supervisor to replace the earlier terminal decision.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept claim', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reject claim', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Replace decision with rejection' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reopen for review', exact: true })).toHaveCount(0);
});


test('read-only comparison shows pinned versions, safe answer text, missing values and mobile reflow', async ({ page }) => {
  const { state, errors } = await setup(page, { readOnly: true });
  state.backchecks.push({ id: backcheckId, status: 'linked', responseInstanceId: 'uuid:backcheck',
    question: 'Verify answers.', assigneeName: 'Independent checker' });
  await openInspection(page);
  expect(state.comparisonRequests).toBe(0);
  await page.getByRole('button', { name: 'Compare answers', exact: true }).click();
  const comparison = page.getByRole('region', { name: 'Back-check answer comparison' });
  await expect(comparison).toContainText('Changed: 1');
  await expect(comparison).toContainText('Not present');
  await expect(comparison).toContainText('Empty answer');
  await expect(comparison).toContainText('Historical version; newer edits are not included.');
  await expect(comparison).toContainText('Repeats align by position');
  await expect(comparison.getByRole('link', { name: 'Download back-check version XML' })).toHaveAttribute('href', '/v1/linked-version.xml');
  await expect(comparison.getByText('<img src=x onerror=alert(1)>', { exact: true })).toBeVisible();
  await expect(comparison.locator('img')).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 720 });
  await expect.poll(() => page.evaluate(() => globalThis.document.documentElement.scrollWidth <= 320)).toBe(true);
  await expect(comparison.getByText('Configure field mapping', { exact: true })).toHaveCount(0);
  expect(state.mutations).toEqual([]);
  expect(errors).toEqual([]);
});

test('comparison failure retries independently and unverified sources do not show answer rows', async ({ page }) => {
  const { state, errors } = await setup(page, { readOnly: true, failComparison: true, comparisonUnavailable: true });
  state.backchecks.push({ id: backcheckId, status: 'linked', responseInstanceId: 'uuid:backcheck',
    question: 'Verify answers.', assigneeName: 'Independent checker' });
  await openInspection(page);
  await page.getByRole('button', { name: 'Compare answers', exact: true }).click();
  await expect(page.getByText('Answer comparison could not be loaded. Retry to inspect the linked versions.')).toBeVisible();
  await page.getByRole('button', { name: 'Retry answer comparison', exact: true }).click();
  const comparison = page.getByRole('region', { name: 'Back-check answer comparison' });
  await expect(comparison).toContainText('source integrity could not be verified');
  await expect(comparison.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Claim provenance' })).toBeVisible();
  expect(errors).toEqual([]);
});


test('dedicated back-check form filters collectors and links to the selected form', async ({ page }) => {
  const { state, errors } = await setup(page);
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await page.getByRole('button', { name: 'In review', exact: true }).click();
  await openInspection(page);
  await page.getByLabel('App User', { exact: true }).selectOption('42');
  await page.getByLabel('Back-check form', { exact: true }).selectOption('verification');
  await expect(page.getByLabel('App User', { exact: true }).locator('option:checked'))
    .toHaveText('Choose a different collector');
  await expect(page.getByLabel('App User', { exact: true }).locator('option')).toHaveCount(2);
  await page.getByLabel('App User', { exact: true }).selectOption('43');
  await page.getByLabel('What should they verify?').fill('Verify the visit independently.');
  await page.getByRole('button', { name: 'Request back-check', exact: true }).click();
  await expect.poll(() => state.backchecks.length).toBe(1);
  expect(state.backchecks[0].responseXmlFormId).toBe('verification');
  await openInspection(page);
  await page.getByLabel('Synced back-check submission ID').fill('uuid:verification');
  await page.getByRole('button', { name: 'Link field result' }).click();
  await openInspection(page);
  await expect(page.getByRole('link', { name: 'uuid:verification', exact: true }))
    .toHaveAttribute('href', '/projects/7/forms/verification/submissions/uuid%3Averification');
  state.backchecks[0].seenAt = '2026-10-09T05:00:00Z';
  await page.getByRole('button', { name: 'Refresh back-checks' }).click();
  await expect(page.getByText('App User acknowledgment: 2026-10-09T05:00:00Z')).toBeVisible();
  expect(errors).toEqual([]);
});


test('supervisor saves an audited mapping with independent revisions and stable retry IDs', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  state.mappingFailures = 1;
  state.backchecks.push({ id: backcheckId, status: 'linked', responseInstanceId: 'uuid:backcheck',
    question: 'Verify answers.', assigneeName: 'Independent checker' });
  await openInspection(page);
  await page.getByRole('button', { name: 'Compare answers', exact: true }).click();
  const comparison = page.getByRole('region', { name: 'Back-check answer comparison' });
  await comparison.getByText('Configure field mapping', { exact: true }).click();
  await comparison.getByRole('button', { name: 'Add field pair' }).click();
  await comparison.getByLabel('Label', { exact: true }).fill('Respondent');
  await comparison.getByLabel('Original field path', { exact: true }).fill('/name[1]');
  await comparison.getByLabel('Back-check field path', { exact: true }).fill('/name[1]');
  await comparison.getByLabel('Reason for mapping change').fill('Equivalent respondent questions.');
  await comparison.getByRole('button', { name: 'Save field mapping' }).click();
  await expect(comparison.getByRole('alert')).toContainText('could not be saved');
  await comparison.getByRole('button', { name: 'Save field mapping' }).click();
  await expect(comparison).toContainText('Field mapping revision: 1');
  await expect(comparison).toContainText('Review decisions are unchanged.');
  await expect(comparison).toContainText('Unmapped original: 1');
  await expect(comparison.getByRole('cell', { name: 'Unmapped original', exact: true })).toBeVisible();
  expect(state.mappingRequests[0].data.requestId).toBe(state.mappingRequests[1].data.requestId);
  expect(state.mappingHistory[0].pairs).toEqual([{ label: 'Respondent', originalPath: '/name[1]', backcheckPath: '/name[1]' }]);
  await comparison.getByText('Mapping history (latest 100 revisions)', { exact: true }).click();
  await expect(comparison).toContainText('Equivalent respondent questions.');
  await page.setViewportSize({ width: 320, height: 720 });
  await expect.poll(() => page.evaluate(() => globalThis.document.documentElement.scrollWidth <= 320)).toBe(true);
  expect(state.revision).toBe(1);
  expect(state.decisions).toEqual([]);
  expect(errors).toEqual([]);
});

test('mapping conflict requires reload before another save', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  state.mappingConflict = true;
  state.backchecks.push({ id: backcheckId, status: 'linked', responseInstanceId: 'uuid:backcheck', question: 'Verify.', assigneeName: 'Checker' });
  await openInspection(page);
  await page.getByRole('button', { name: 'Compare answers', exact: true }).click();
  const comparison = page.getByRole('region', { name: 'Back-check answer comparison' });
  await comparison.getByText('Configure field mapping', { exact: true }).click();
  await comparison.getByLabel('Reason for mapping change').fill('Keep all fields unmapped.');
  await comparison.getByRole('button', { name: 'Save field mapping' }).click();
  await expect(comparison.getByRole('alert')).toContainText('Another supervisor changed this mapping');
  await page.getByRole('button', { name: 'Compare answers', exact: true }).click();
  await expect(comparison).toContainText('Field mapping revision: 1');
  expect(errors).toEqual([]);
});


test('asset passport registration, dated evidence, task generation and mobile history', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  await openInspection(page);
  await page.getByRole('button', { name: 'Use as asset observation source' }).click();
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  await assets.getByRole('button', { name: 'Load assets', exact: true }).click();
  await expect(assets).toContainText('No accessible assets');
  await assets.getByText('Register physical asset', { exact: true }).click();
  await assets.getByLabel('Asset name', { exact: true }).fill('Water point');
  await assets.getByLabel('Asset type', { exact: true }).fill('water-point');
  await assets.getByLabel('External asset identifier').fill('WP-01');
  await assets.getByRole('button', { name: 'Register asset', exact: true }).click();
  await expect(assets.getByRole('heading', { name: 'Water point · WP-01' })).toBeVisible();
  await assets.getByText('Record asset observation', { exact: true }).click();
  await expect(assets.getByLabel('Source claim version ID')).toHaveValue(versionId);
  await assets.getByLabel('Fact / predicate').fill('condition');
  await assets.getByLabel('Observed value').fill('<img src=x onerror=alert(1)>');
  await assets.getByLabel('Valid from (ISO date and time)').fill('2026-01-01T00:00:00Z');
  await assets.getByLabel('Validity in days').fill('10');
  await assets.getByLabel('Grace period in days').fill('2');
  await assets.getByLabel('Observation reason').fill('Recorded from inspected source.');
  state.assetFailures = 1;
  await assets.getByRole('button', { name: 'Save observation' }).click();
  await expect(assets.getByRole('alert')).toContainText('Asset request failed');
  await assets.getByRole('button', { name: 'Save observation' }).click();
  await expect(assets).toContainText('expired');
  expect(state.assetWrites[1].data.requestId).toBe(state.assetWrites[2].data.requestId);
  await expect(assets.locator('img')).toHaveCount(0);
  await assets.getByRole('button', { name: 'Generate due re-verification tasks' }).click();
  await expect(assets).toContainText('Generated 1 new re-verification tasks.');
  await assets.getByRole('button', { name: 'Generate due re-verification tasks' }).click();
  await expect(assets).toContainText('Generated 0 new re-verification tasks.');
  await assets.getByText('Observation history', { exact: true }).click();
  await expect(assets).toContainText('Recorded from inspected source.');
  await page.setViewportSize({ width: 320, height: 720 });
  await expect.poll(() => page.evaluate(() => globalThis.document.documentElement.scrollWidth <= 320)).toBe(true);
  expect(state.decisions).toEqual([]);
  expect(errors).toEqual([]);
});

test('asset viewers cannot register or write observations', async ({ page }) => {
  const { state, errors } = await setup(page, { readOnly: true });
  state.assets.push({ id: '55555555-5555-4555-8555-555555555555', name: 'Water point', externalId: 'WP-01', assetType: 'water-point', revision: 1 });
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  await assets.getByRole('button', { name: 'Load assets', exact: true }).click();
  await expect(assets.getByText('Register physical asset', { exact: true })).toHaveCount(0);
  await assets.getByLabel('Asset', { exact: true }).selectOption(state.assets[0].id);
  await expect(assets.getByText('Record asset observation', { exact: true })).toHaveCount(0);
  await expect(assets.getByRole('button', { name: 'Generate due re-verification tasks' })).toHaveCount(0);
  expect(state.assetWrites).toEqual([]);
  expect(errors).toEqual([]);
});


test('asset stale-write recovery reloads the current revision before another observation', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  state.assets.push({ id: '55555555-5555-4555-8555-555555555555', name: 'Water point', externalId: 'WP-01', assetType: 'water-point', revision: 1 });
  state.assetConflict = true;
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  await assets.getByRole('button', { name: 'Load assets', exact: true }).click();
  await assets.getByLabel('Asset', { exact: true }).selectOption(state.assets[0].id);
  await assets.getByText('Record asset observation', { exact: true }).click();
  await assets.getByLabel('Source claim version ID').fill(versionId);
  await assets.getByLabel('Fact / predicate').fill('condition');
  await assets.getByLabel('Observed value').fill('operating');
  await assets.getByLabel('Valid from (ISO date and time)').fill('2026-01-01T00:00:00Z');
  await assets.getByLabel('Observation reason').fill('Recorded source.');
  await assets.getByRole('button', { name: 'Save observation' }).click();
  await expect(assets.getByRole('alert')).toContainText('Another supervisor changed this asset');
  await assets.getByRole('button', { name: 'Query dated facts' }).click();
  await expect(assets).toContainText('Revision 2');
  expect(state.assetHistory).toEqual([]);
  expect(errors).toEqual([]);
});

test('evidence graph loads on demand, retries and shows safe source-linked replay on mobile', async ({ page }) => {
  const { state, errors } = await setup(page, { readOnly: true });
  await page.getByText('Inspect evidence and decision history', { exact: true }).click();
  const graph = page.locator('.evidence-graph');
  await expect(graph.getByRole('button', { name: 'Load evidence graph', exact: true })).toBeVisible();
  expect(state.graphRequests).toBeUndefined();
  state.graphFailures = 1;
  await graph.getByRole('button', { name: 'Load evidence graph', exact: true }).click();
  await expect(graph.getByRole('alert')).toContainText('could not be loaded');
  await graph.getByRole('button', { name: 'Load evidence graph', exact: true }).click();
  await expect(graph).toContainText('insufficient_evidence');
  await expect(graph).toContainText('projection is incomplete');
  await expect(graph).toContainText('Integrity: mismatch');
  await expect(graph).toContainText('contradicts');
  await expect(graph).toContainText('Time unknown');
  await expect(graph.locator('img')).toHaveCount(0);
  const target = await graph.getByRole('link', { name: 'evidence:original', exact: true }).getAttribute('href');
  await expect(graph.locator(`[id="${target.slice(1)}"]`)).toBeVisible();
  await page.setViewportSize({ width: 320, height: 720 });
  await expect.poll(() => page.evaluate(() => globalThis.document.documentElement.scrollWidth <= 320)).toBe(true);
  await graph.getByRole('button', { name: 'Refresh evidence graph', exact: true }).click();
  await expect(graph).toContainText('insufficient_evidence');
  expect(state.graphRequests).toBe(3);
  expect(state.mutations).toEqual([]);
  expect(errors).toEqual([]);
});

test('a delayed evidence graph cannot populate a different form', async ({ page }) => {
  const { state, errors } = await setup(page, { readOnly: true });
  let release;
  state.graphWait = new Promise(resolve => { release = resolve; });
  await openInspection(page);
  await page.getByRole('button', { name: 'Load evidence graph', exact: true }).click();
  await expect.poll(() => state.graphRequests).toBe(1);
  await page.locator('#review-form').selectOption('nutrition');
  const response = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/graph'));
  release();
  await response;
  await expect(page.locator('.evidence-graph')).toHaveCount(0);
  await expect(page.getByText('No open claim review cases for this form.')).toBeVisible();
  expect(errors).toEqual([]);
});

const taskId = '66666666-6666-4666-8666-666666666666';
const observationId = '77777777-7777-4777-8777-777777777777';
const seedTask = (state) => {
  state.assets.push({ id: '55555555-5555-4555-8555-555555555555', name: 'Water point', externalId: 'WP-01', assetType: 'water-point', revision: 3 });
  state.assetTasks.push({ id: taskId, predicate: 'condition', status: 'queued', dueAt: '2026-01-11T00:00:00Z' });
  state.task = { id: taskId, status: 'queued', revision: 1, predicate: 'condition', dueAt: '2026-01-11T00:00:00Z',
    assignee: null, visitBy: null, dispatchedAt: null, overdue: false, closureObservationId: null };
  state.taskEvents = [];
  state.taskCandidates = [{ claimVersionId: versionId, instanceId: 'visit-1', receivedAt: '2026-10-09T10:30:00Z', capturedAt: null }];
  state.taskWrites = [];
  state.taskConflict = false;
  state.proofRejection = null;
  state.assetHistory.push({ id: observationId, predicate: 'condition', state: 'known', value: 'needs repair', actorId: 1,
    validFrom: '2026-10-09T10:45:00Z', recordedAt: '2026-10-09T11:00:00Z', integrityStatus: 'verified',
    sourceUrl: `/v1/field-data/claim-versions/${versionId}`,
    freshness: { status: 'fresh', dueAt: '2027-01-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z', limitations: 'Supervisor-defined age policy.' } });
};
const openTask = async (page, state) => {
  await openInspection(page);
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  await assets.getByRole('button', { name: 'Load assets', exact: true }).click();
  await assets.getByLabel('Asset', { exact: true }).selectOption(state.assets[0].id);
  await assets.getByRole('button', { name: 'Manage' }).click();
  return assets;
};

test('supervisors dispatch a task, see why a closure is refused, and close it on collector evidence', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  seedTask(state);
  const assets = await openTask(page, state);
  await expect(assets.getByRole('group', { name: 'Dispatch to a collector' })).toBeVisible();
  await assets.getByLabel('App User').selectOption('42');
  await assets.getByLabel('Planned visit date (optional, UTC)').fill('2026-10-19');
  await assets.getByLabel('Visit by (optional)').fill('2026-10-20T17:00');
  await assets.getByLabel('Instruction shown to the collector').fill('Check the pump handle. <img src=x onerror=alert(1)>');
  await assets.getByRole('button', { name: 'Dispatch task' }).click();
  await expect(assets).toContainText('Assignment saved');
  expect(state.taskWrites[0].path).toMatch(/\/dispatch$/);
  expect(state.taskWrites[0].headers['if-match']).toBe('"task-1"');
  expect(state.taskWrites[0].data.assigneeId).toBe(42);
  expect(state.taskWrites[0].data.plannedVisitDate).toBe('2026-10-19');
  await expect(assets).toContainText('Planned visit 2026-10-19 (UTC)');
  await expect(assets).toContainText('Assigned to Collector');
  await expect(assets.locator('img')).toHaveCount(0);
  await expect(assets).toContainText('visit-1');

  // A refusal explains itself and leaves the task dispatched; the retry reuses its request ID.
  state.proofRejection = 'The linked observation is not acceptable field evidence for this task: received-before-dispatch.';
  await assets.getByLabel('Observation recorded from that submission').selectOption(observationId);
  await assets.getByLabel('Closing note').fill('Collector visit received.');
  await assets.getByRole('button', { name: 'Close task' }).click();
  await expect(assets.getByRole('alert')).toContainText('received-before-dispatch');
  await expect(assets).toContainText('Status: dispatched');
  state.proofRejection = null;
  await assets.getByRole('button', { name: 'Close task' }).click();
  await expect(assets).toContainText('Closed by a collector visit');
  const closes = state.taskWrites.filter(write => write.path.endsWith('/close'));
  expect(closes).toHaveLength(2);
  expect(closes[0].data.requestId).toBe(closes[1].data.requestId);
  await expect(assets.getByRole('group', { name: 'Close with visit evidence' })).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 720 });
  await expect.poll(() => page.evaluate(() => globalThis.document.documentElement.scrollWidth <= 320)).toBe(true);
  expect(errors).toEqual([]);
});

test('task stale-write recovery reloads the revision, and cancellation claims no visit', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  seedTask(state);
  const assets = await openTask(page, state);
  state.taskConflict = true;
  await assets.getByLabel('App User').selectOption('42');
  await assets.getByLabel('Instruction shown to the collector').fill('Visit the site.');
  await assets.getByRole('button', { name: 'Dispatch task' }).click();
  await expect(assets.getByRole('alert')).toContainText('Another supervisor changed this task');
  await assets.getByRole('button', { name: 'Dispatch task' }).click();
  await expect(assets).toContainText('Assignment saved');
  expect(state.taskWrites.map(write => write.headers['if-match'])).toEqual(['"task-1"', '"task-2"']);
  await assets.locator('select').filter({ hasText: 'Site not reachable' }).selectOption('access-blocked');
  await assets.getByLabel('Note', { exact: true }).fill('Road washed out.');
  await assets.getByRole('button', { name: 'Cancel task' }).click();
  await expect(assets).toContainText('Cancelled without a visit');
  await expect(assets).toContainText('does not show the asset was checked');
  expect(state.taskWrites[state.taskWrites.length - 1].data).toMatchObject({ reasonCode: 'access-blocked' });
  expect(errors).toEqual([]);
});

test('viewers can read a task but cannot dispatch, close or cancel it', async ({ page }) => {
  const { state, errors } = await setup(page, { readOnly: true });
  seedTask(state);
  const assets = await openTask(page, state);
  await expect(assets).toContainText('Status: queued');
  await expect(assets.getByRole('group', { name: 'Dispatch to a collector' })).toHaveCount(0);
  await expect(assets.getByRole('button', { name: 'Cancel task' })).toHaveCount(0);
  expect(state.taskWrites).toEqual([]);
  expect(errors).toEqual([]);
});

const queueTask = (over) => ({ id: crypto.randomUUID(), status: 'queued', revision: 1, reason: 'age-policy-review-due',
  dueAt: '2026-01-11T00:00:00Z', visitBy: null, dispatchedAt: null, closedAt: null, assetId: '55555555-5555-4555-8555-555555555555',
  assetName: 'Water point', externalId: 'WP-01', assetType: 'water-point', predicate: 'condition', xmlFormId: 'health',
  assignee: null, overdue: false, closureObservationId: null, ...over });
const seedQueue = (state, { paged = false } = {}) => {
  state.queueCalls = [];
  state.queueFailures_ = 0;
  state.queueGate = null;
  state.assetGate = null;
  state.queuePaged = paged;
  state.queueTasks = [
    queueTask({ id: 'a1111111-1111-4111-8111-111111111111', externalId: 'WP-01' }),
    queueTask({ id: 'a2222222-2222-4222-8222-222222222222', status: 'dispatched', externalId: 'WP-02', assignee: { id: 42, displayName: 'Collector' },
      visitBy: '2026-09-01T00:00:00Z', overdue: true }),
    queueTask({ id: 'a3333333-3333-4333-8333-333333333333', status: 'dispatched', externalId: 'PU-07', assetName: 'Pump', xmlFormId: 'nutrition',
      assetId: '66666666-6666-4666-8666-666666666667', assignee: { id: 42, displayName: 'Collector' }, visitBy: '2027-01-01T00:00:00Z' }),
    queueTask({ id: 'a4444444-4444-4444-8444-444444444444', status: 'dispatched', externalId: 'WP-04', assignee: { id: 43, displayName: 'Second collector' },
      visitBy: '2027-01-01T00:00:00Z' }),
    queueTask({ id: 'a5555555-5555-4555-8555-555555555555', status: 'cancelled', externalId: 'WP-05',
      assignee: { id: 44, displayName: 'Retired collector' } })
  ];
};
const queuePanel = page => page.getByRole('region', { name: 'Re-verification queue' });
// The panel loads when the page opens, before a test can seed data, so seed and then refresh.
const showSeededQueue = async (page, state, options) => {
  seedQueue(state, options);
  await queuePanel(page).getByRole('button', { name: 'Refresh queue' }).click();
  return queuePanel(page);
};

test('project queue shows counts and workload, and its filters ask the server for exactly what was chosen', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const queue = await showSeededQueue(page, state);
  await expect(queue).toContainText('1 waiting for dispatch');
  await expect(queue).toContainText('3 dispatched');
  await expect(queue).toContainText('1 overdue');
  await expect(queue.getByText('Collector — 2 open (1 overdue)')).toBeVisible();
  await expect(queue.getByText('Second collector — 1 open')).toBeVisible();
  await expect(queue).toContainText('not a measure of performance');
  await expect(queue.locator('.queue-items li')).toHaveCount(5);

  await queue.getByLabel('Overdue only').check();
  await expect(queue.locator('.queue-items li')).toHaveCount(1);
  await expect(queue).toContainText('WP-02');
  expect(state.queueCalls.filter(call => call.path === '/').at(-1)).toMatchObject({ overdue: 'true' });
  await queue.getByLabel('Overdue only').uncheck();

  await queue.getByLabel('Collector').selectOption('43');
  await expect(queue.locator('.queue-items li')).toHaveCount(1);
  await expect(queue).toContainText('WP-04');
  expect(state.queueCalls.filter(call => call.path === '/').at(-1)).toMatchObject({ assigneeId: '43' });
  await queue.getByLabel('Collector').selectOption('');

  await queue.getByLabel('Status').selectOption('cancelled');
  await expect(queue.locator('.queue-items li')).toHaveCount(1);
  expect(state.queueCalls.filter(call => call.path === '/').at(-1)).toMatchObject({ status: 'cancelled' });
  await queue.getByLabel('Status').selectOption('');
  await expect(queue.locator('.queue-items li')).toHaveCount(5);
  expect(errors).toEqual([]);
});

test('queue explains an empty result, pages on request, and retries a failed load', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const queue = await showSeededQueue(page, state, { paged: true });
  await expect(queue.locator('.queue-items li')).toHaveCount(1);
  await queue.getByRole('button', { name: 'Load more' }).click();
  await expect(queue.locator('.queue-items li')).toHaveCount(5);
  await expect(queue.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  expect(state.queueCalls.filter(call => call.cursor === 'page-2')).toHaveLength(1);
  expect(state.queueCalls.filter(call => call.path === '/summary')).toHaveLength(1);

  state.queueTasks = [];
  await queue.getByRole('button', { name: 'Refresh queue' }).click();
  await expect(queue).toContainText('No tasks match these filters.');

  state.queueFailures_ = 2;
  await queue.getByRole('button', { name: 'Refresh queue' }).click();
  await expect(queue.getByRole('alert')).toContainText('could not be loaded');
  state.queueTasks = [queueTask({})];
  await queue.getByRole('button', { name: 'Retry' }).click();
  await expect(queue.locator('.queue-items li')).toHaveCount(1);
  await expect(queue.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a slow answer to an old filter cannot replace the rows for the current one', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const queue = await showSeededQueue(page, state);
  await expect(queue.locator('.queue-items li')).toHaveCount(5);
  let release;
  state.queueGate = new Promise((resolve) => { release = resolve; });
  await queue.getByLabel('Status').selectOption('cancelled'); // this answer is held back
  await expect.poll(() => state.queueCalls.filter(call => call.status === 'cancelled').length).toBe(1);
  await queue.getByLabel('Status').selectOption('dispatched'); // this one answers at once
  await expect(queue.locator('.queue-items li')).toHaveCount(3);
  release();
  await page.waitForTimeout(300);
  await expect(queue.locator('.queue-items li')).toHaveCount(3);
  await expect(queue).not.toContainText('WP-05');
  expect(errors).toEqual([]);
});

test('opening a task from the queue shows its asset on the right form, ready to manage', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const queue = await showSeededQueue(page, state);
  state.assets.push({ id: '66666666-6666-4666-8666-666666666667', name: 'Pump', externalId: 'PU-07', assetType: 'pump', revision: 2, xmlFormId: 'nutrition' });
  state.assetTasks.push({ id: 'a3333333-3333-4333-8333-333333333333', predicate: 'condition', status: 'dispatched', dueAt: '2026-01-11T00:00:00Z' });
  await expect(page.locator('#review-form')).toHaveValue('health');
  await queue.locator('.queue-items li', { hasText: 'PU-07' }).getByRole('button', { name: 'Open asset' }).click();
  await expect(page.locator('#review-form')).toHaveValue('nutrition');
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  await expect(assets.getByRole('heading', { name: 'Pump · PU-07' })).toBeVisible();
  await expect(assets.getByRole('button', { name: 'Manage' })).toBeVisible();
  // A later, manual change of form does not keep trying to open that asset.
  await page.locator('#review-form').selectOption('health');
  await expect(assets.getByRole('heading', { name: 'Pump · PU-07' })).toHaveCount(0);
  await expect(assets.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a queue answer in an unexpected shape shows a retryable error instead of breaking the page', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const queue = await showSeededQueue(page, state);
  await expect(queue.locator('.queue-items li')).toHaveCount(5);
  state.queueMalformed = true;
  await queue.getByRole('button', { name: 'Refresh queue' }).click();
  await expect(queue.getByRole('alert')).toContainText('could not be loaded');
  await expect(page.getByRole('heading', { name: 'Re-verification queue' })).toBeVisible();
  state.queueMalformed = false;
  await queue.getByRole('button', { name: 'Retry' }).click();
  await expect(queue.locator('.queue-items li')).toHaveCount(5);
  expect(errors).toEqual([]);
});

test('opening a task from the queue shows the current state even after an earlier dated-facts query', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const queue = await showSeededQueue(page, state);
  state.assets.push({ id: '55555555-5555-4555-8555-555555555555', name: 'Water point', externalId: 'WP-01', assetType: 'water-point', revision: 2 });
  state.assetTasks.push({ id: 'a2222222-2222-4222-8222-222222222222', predicate: 'condition', status: 'dispatched', dueAt: '2026-01-11T00:00:00Z' });
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  await queue.locator('.queue-items li', { hasText: 'WP-01' }).getByRole('button', { name: 'Open asset' }).click();
  await expect(assets.getByRole('button', { name: 'Manage' })).toBeVisible();
  // Ask what was known at an earlier time: the server then shows only tasks that already existed.
  await assets.getByLabel('Known at (optional ISO date and time)').fill('2026-01-01T00:00:00Z');
  await assets.getByRole('button', { name: 'Query dated facts' }).click();
  await expect(assets.getByRole('button', { name: 'Manage' })).toHaveCount(0);
  // Navigating from the queue is a request for the present, not for that old view.
  await queue.locator('.queue-items li', { hasText: 'WP-02' }).getByRole('button', { name: 'Open asset' }).click();
  await expect(assets.getByRole('button', { name: 'Manage' })).toBeVisible();
  await expect(assets.getByLabel('Known at (optional ISO date and time)')).toHaveValue('');
  expect(errors).toEqual([]);
});

test('a request to open an asset while the panel is busy is carried out afterwards, not lost', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const queue = await showSeededQueue(page, state);
  state.assets.push({ id: '55555555-5555-4555-8555-555555555555', name: 'Water point', externalId: 'WP-01', assetType: 'water-point', revision: 2 },
    { id: '77777777-7777-4777-8777-777777777777', name: 'Borehole', externalId: 'BH-09', assetType: 'borehole', revision: 2 });
  state.queueTasks.push(queueTask({ id: 'a6666666-6666-4666-8666-666666666666', externalId: 'BH-09', assetName: 'Borehole',
    assetId: '77777777-7777-4777-8777-777777777777' }));
  await queue.getByRole('button', { name: 'Refresh queue' }).click();
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  let release;
  state.assetGate = new Promise((resolve) => { release = resolve; });
  await queue.locator('.queue-items li', { hasText: 'WP-01' }).getByRole('button', { name: 'Open asset' }).click();
  await expect(assets.getByText('Loading or saving asset records…')).toBeVisible();
  // The panel is still loading the first asset when the second request arrives.
  await queue.locator('.queue-items li', { hasText: 'BH-09' }).getByRole('button', { name: 'Open asset' }).click();
  release();
  await expect(assets.getByRole('heading', { name: 'Borehole · BH-09' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the collector filter offers collectors whose work is all closed or cancelled', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const queue = await showSeededQueue(page, state);
  await expect(queue.getByText('Retired collector —')).toHaveCount(0); // no open work, so not in the workload list
  await queue.getByLabel('Status').selectOption('cancelled');
  await queue.getByLabel('Collector').selectOption({ label: 'Retired collector' });
  await expect(queue.locator('.queue-items li')).toHaveCount(1);
  await expect(queue).toContainText('WP-05');
  expect(state.queueCalls.filter(call => call.path === '/').at(-1)).toMatchObject({ status: 'cancelled', assigneeId: '44' });
  expect(errors).toEqual([]);
});

const finding = (id, extra) => ({ id, xmlFormId: 'health', formName: 'Health survey', rule: 'implausible-travel', family: 'travel',
  ruleVersion: 1, instanceId: `uuid:${id}`, relatedInstanceId: null, outcome: 'concern', status: 'open', decision: null, note: null,
  decidedAt: null, decidedByName: null, createdAt: '2026-10-09T10:00:00Z', title: null, kind: null, ...extra });

test('findings inbox lists findings across forms, filters them and links to the Verification page', async ({ page }) => {
  const { state, errors } = await setup(page);
  state.findings.push(
    finding(1, { rule: 'contradiction:abc', family: 'contradiction', title: 'No electricity but a fridge' }),
    finding(2, { xmlFormId: 'nutrition', formName: 'Nutrition survey', rule: 'identity-reused:k1', family: 'identity', title: 'Household code', kind: 'reused', relatedInstanceId: 'uuid:first', status: 'investigating' }),
    finding(3, { rule: 'outside-project-area', family: 'location', status: 'resolved', decision: 'explained', note: 'Border village' })
  );
  const inbox = page.locator('.findings-inbox');
  await inbox.getByRole('button', { name: 'Refresh findings' }).click();
  await expect(inbox.locator('.counts')).toContainText('2 open');
  await expect(inbox.locator('.counts')).toContainText('1 contradictions · 1 identity');
  const items = inbox.locator('.findings-items li');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Contradiction: No electricity but a fridge');
  await expect(items.nth(0)).toContainText('Worth a look · Not yet reviewed');
  await expect(items.nth(1)).toContainText('Repeated identity: Household code');
  await expect(items.nth(1)).toContainText('Nutrition survey');
  await expect(items.nth(1).getByRole('link', { name: 'Open on the Verification page' })).toHaveAttribute('href', '/projects/7/forms/nutrition/verification');
  await expect(items.nth(1).getByRole('link', { name: 'Related submission' })).toHaveAttribute('href', '/projects/7/forms/nutrition/submissions/uuid%3Afirst');

  await inbox.getByLabel('Show').selectOption('resolved');
  await expect(items).toHaveCount(1);
  await expect(items.nth(0)).toContainText('Outside the project area');
  await expect(items.nth(0)).toContainText('Reviewed · Explained — Border village');
  expect(state.findingsCalls.at(-2)).toMatchObject({ status: ['resolved'], outcome: ['concern', 'inconclusive', 'withdrawn'] });

  await inbox.getByLabel('Show').selectOption('open');
  await inbox.getByLabel('Check').selectOption('identity');
  await expect(items).toHaveCount(1);
  await inbox.getByLabel('Form').selectOption('health');
  await expect(inbox.getByText('No findings match these filters.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('findings inbox pages, recovers from a failure, and fits a narrow screen', async ({ page }) => {
  const { state, errors } = await setup(page);
  state.findingsPaged = true;
  state.findings.push(finding(1), finding(2), finding(3));
  state.findingsFailures = 1;
  const inbox = page.locator('.findings-inbox');
  await inbox.getByRole('button', { name: 'Refresh findings' }).click();
  await expect(inbox.getByRole('alert')).toContainText('The findings could not be loaded');
  await inbox.getByRole('button', { name: 'Retry' }).click();
  await expect(inbox.locator('.findings-items li')).toHaveCount(2);
  await inbox.getByRole('button', { name: 'Load more' }).click();
  await expect(inbox.locator('.findings-items li')).toHaveCount(3);
  await expect(inbox.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 360)).toBe(true);
  expect(errors).toEqual([]);
});

test('collector groups show who keeps matching whom, with links to the findings', async ({ page }) => {
  const { state, errors } = await setup(page);
  state.collectorGroups.push({
    members: [{ actorId: 42, displayName: 'Bockarie', links: 6 }, { actorId: 41, displayName: 'Aminata', links: 3 }, { actorId: 43, displayName: 'Christiana', links: 3 }],
    connections: [
      { a: 41, b: 42, links: 3, byRule: { 'near-duplicate': 2, identity: 1 } },
      { a: 42, b: 43, links: 3, byRule: { 'repeated-location': 3 } }
    ],
    forms: [{ xmlFormId: 'health', formName: 'Health survey' }],
    findings: [{ id: 1, xmlFormId: 'health', rule: 'identity-reused:k1', instanceId: 'uuid:copy', relatedInstanceId: 'uuid:orig', relatedXmlFormId: 'nutrition' }],
    findingsShown: 1, findingsTotal: 6
  });
  const section = page.locator('.collector-groups');
  await expect(section).toContainText('not a finding against anyone');
  await expect(section.locator('.collector-groups-empty')).toContainText('No collectors are linked by 3 or more findings');
  await section.getByRole('button', { name: 'Refresh' }).click();
  const group = section.locator('.collector-group');
  await expect(group).toHaveCount(1);
  await expect(group.locator('.collector-group-head')).toContainText('Bockarie, Aminata, Christiana · 6 linking findings · Health survey');
  await expect(group.locator('.collector-group-connections li').nth(0)).toContainText('Aminata and Bockarie: 3 (2 near-duplicate answers, 1 shared identity key)');
  await expect(group.locator('.collector-group-connections li').nth(1)).toContainText('Bockarie and Christiana: 3 (3 identical location)');
  await group.getByText('Findings (1 of 6)').click();
  const item = group.locator('.collector-group-findings li');
  await expect(item).toContainText('Shared identity key');
  await expect(item.getByRole('link', { name: 'uuid:copy' })).toHaveAttribute('href', '/projects/7/forms/health/submissions/uuid%3Acopy');
  await expect(item.getByRole('link', { name: 'uuid:orig' })).toHaveAttribute('href', '/projects/7/forms/nutrition/submissions/uuid%3Aorig');
  await expect(item.getByRole('link', { name: 'Verification' })).toHaveAttribute('href', '/projects/7/forms/health/verification');

  // A higher minimum leaves no group, and says so.
  await section.getByLabel('Connect collectors linked by at least').selectOption('4');
  await expect(section.locator('.collector-groups-empty')).toContainText('No collectors are linked by 4 or more findings');
  expect(state.collectorCalls.at(-1)).toBe(4);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 360)).toBe(true);
  expect(errors).toEqual([]);
});

test('the back-check request shows each collector\'s open work and preselects the least loaded', async ({ page }) => {
  const { state, errors } = await setup(page);
  state.workload = true;
  await page.getByRole('button', { name: 'Assign to me' }).click();
  await page.getByRole('button', { name: 'In review', exact: true }).click();
  await openInspection(page);
  const select = page.getByLabel('App User', { exact: true });
  await expect(select.locator('option:checked')).toHaveText('Replacement collector — 0 open (suggested)');
  await expect(select.locator('option[value="42"]')).toHaveText('Second collector — 2 open, 1 overdue');
  await expect(select.locator('option[value="41"]')).toHaveText('First collector (collected this submission)');
  await expect(select.locator('option[value="41"]')).toBeDisabled();
  await expect(page.getByText('Suggested: the collector with the fewest open back-checks. You can choose another.')).toBeVisible();
  // Another form has other collectors: its own suggestion is preselected.
  await page.getByLabel('Back-check form', { exact: true }).selectOption('verification');
  await expect(select.locator('option:checked')).toHaveText('Second collector — 2 open, 1 overdue (suggested)');
  await page.getByLabel('Back-check form', { exact: true }).selectOption('health');
  await page.getByLabel('What should they verify?').fill('Verify the visit independently.');
  await page.getByRole('button', { name: 'Request back-check', exact: true }).click();
  await expect.poll(() => state.backchecks.length).toBe(1);
  expect(state.backchecks[0].assignedTo).toBe(43);
  expect(errors).toEqual([]);
});

test('searching the project records shows each kind with its citation', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const assetId = '55555555-5555-4555-8555-555555555555';
  state.assets.push({ id: assetId, name: 'Kissy water point', externalId: 'WP-01', assetType: 'water-point', revision: 2 });
  state.assetTasks.push({ id: 'a2222222-2222-4222-8222-222222222222', predicate: 'condition', status: 'dispatched', dueAt: '2026-01-11T00:00:00Z' });
  const section = page.getByRole('region', { name: "Search the project's records" });
  await expect(section).toContainText('Submission answers are not searched');

  // Nothing found, then a failure, each said plainly.
  await section.getByLabel('Search for').fill('  nowhere ');
  await section.getByRole('button', { name: 'Search' }).click();
  await expect(section.locator('.project-search-empty')).toHaveText("Nothing in this project's records matches “nowhere”.");
  expect(state.searchCalls).toEqual(['nowhere']);
  state.searchFailures = 1;
  await section.getByRole('button', { name: 'Search' }).click();
  await expect(section.getByRole('alert')).toHaveText('The search could not be completed. Try again.');
  await expect(section.locator('.project-search-empty')).toHaveCount(0);

  state.search = {
    assets: [{ id: assetId, name: 'Kissy water point', externalId: 'WP-01', assetType: 'water-point',
      match: { field: 'name', excerpt: 'Kissy water point' }, source: { xmlFormId: 'health' } }],
    facts: [{ id: 'f1', assetId, assetName: 'Kissy water point', assetXmlFormId: 'health', predicate: 'condition', state: 'known', value: 'broken at Kissy',
      match: { field: 'value', excerpt: 'broken at Kissy' }, source: { xmlFormId: 'nutrition', instanceId: 'uuid:fact', claimVersionId: 'c1' } }],
    findings: [{ id: 9, rule: 'near-duplicate', title: 'Same household at Kissy', outcome: 'inconclusive', status: 'open',
      match: { field: 'title', excerpt: 'Same household at Kissy' }, source: { xmlFormId: 'health', instanceId: 'uuid:a', relatedInstanceId: 'uuid:b' } }],
    decisions: [{ id: 'd1', caseId: 'c', outcome: 'needs-evidence', reasonCode: 'provenance-degraded',
      match: { field: 'note', excerpt: '…shared phone at Kissy market…' }, source: { xmlFormId: 'health', instanceId: 'uuid:dec', claimVersionId: 'c2' } }]
  };
  state.searchMore = { findings: 3 };
  state.searchOrdering = 'literal-relevance@1';
  await section.getByLabel('Search for').fill('kissy');
  await section.getByRole('button', { name: 'Search' }).click();
  await expect(section.getByRole('alert')).toHaveCount(0);
  await expect(section.locator('.project-search-assets h3')).toHaveText('Assets (1)');
  await expect(section.locator('.project-search-assets li')).toContainText('Kissy water point · water-point · WP-01');
  const fact = section.locator('.project-search-facts li');
  await expect(fact).toContainText('Kissy water point: condition broken at Kissy');
  await expect(fact).toContainText('Matched in value: “broken at Kissy”');
  await expect(fact.getByRole('link', { name: 'uuid:fact' })).toHaveAttribute('href', '/projects/7/forms/nutrition/submissions/uuid%3Afact');
  const finding = section.locator('.project-search-findings');
  await expect(finding.locator('h3')).toHaveText('Findings (4)');
  await expect(finding.getByRole('link', { name: 'uuid:b' })).toHaveAttribute('href', '/projects/7/forms/health/submissions/uuid%3Ab');
  await expect(finding.getByRole('link', { name: 'Verification' })).toHaveAttribute('href', '/projects/7/forms/health/verification');
  await expect(finding.locator('.project-search-more')).toHaveText('3 more not shown in this order. Add words to narrow the search.');
  await expect(section.locator('.project-search-order')).toHaveText('Within each group: exact matches first, then starts with, then contains. Ties show newest first.');
  const decision = section.locator('.project-search-decisions li');
  await expect(decision).toContainText('needs-evidence · provenance-degraded');
  await expect(decision).toContainText('Matched in note: “…shared phone at Kissy market…”');
  await expect(decision.getByRole('link', { name: 'uuid:dec' })).toHaveAttribute('href', '/projects/7/forms/health/submissions/uuid%3Adec');

  // Opening the asset from a fact shows it in the asset panel.
  await fact.getByRole('button', { name: 'Open asset' }).click();
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  await expect(assets.getByRole('button', { name: 'Manage' })).toBeVisible();

  // Too short a query is not sent.
  await section.getByLabel('Search for').fill(' k ');
  await section.getByRole('button', { name: 'Search' }).click();
  await expect(section.getByRole('alert')).toHaveText('Enter 2 to 100 characters to search for.');
  expect(state.searchCalls).toEqual(['nowhere', 'nowhere', 'kissy']);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 360)).toBe(true);
  expect(errors).toEqual([]);
});

test('cited search keeps server relevance order and supports older responses', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  state.searchOrdering = 'literal-relevance@1';
  state.search = { assets: [
    { id: 'first', name: 'Pump', externalId: 'P-1', assetType: 'equipment', source: { xmlFormId: 'health' } },
    { id: 'second', name: 'Pump at Kissy', externalId: 'P-2', assetType: 'equipment', source: { xmlFormId: 'health' } }
  ], facts: [], findings: [], decisions: [] };
  state.searchMore = { assets: 1 };
  const section = page.getByRole('region', { name: "Search the project's records" });
  await section.getByLabel('Search for').fill('pump');
  await section.getByRole('button', { name: 'Search' }).click();
  await expect(section.locator('.project-search-assets li strong')).toHaveText(['Pump', 'Pump at Kissy']);
  await expect(section.locator('.project-search-order')).toContainText('exact matches first');
  await expect(section.locator('.project-search-more')).toHaveText('1 more not shown in this order. Add words to narrow the search.');
  delete state.searchOrdering;
  await section.getByRole('button', { name: 'Search' }).click();
  await expect(section.locator('.project-search-order')).toHaveCount(0);
  await expect(section.locator('.project-search-more')).toHaveText('1 more not shown, newest first. Add words to narrow the search.');
  expect(errors).toEqual([]);
});

test('asset status shows one fact for every asset, counting only current values', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const assetId = '55555555-5555-4555-8555-555555555555';
  state.assets.push({ id: assetId, name: 'Kissy water point', externalId: 'WP-01', assetType: 'water-point', revision: 2 });
  state.assetTasks.push({ id: 'a2222222-2222-4222-8222-222222222222', predicate: 'condition', status: 'dispatched', dueAt: '2026-01-11T00:00:00Z' });
  const fresh = { status: 'fresh', dueAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-11T00:00:00Z' };
  state.projection = {
    predicates: ['condition', 'depth'],
    assets: [
      { id: assetId, name: 'Kissy water point', externalId: 'WP-01', assetType: 'water-point', xmlFormId: 'health',
        fact: { value: 'broken', state: 'known', validFrom: '2026-09-01T00:00:00.000Z', freshness: fresh } },
      { id: 'b1', name: 'Lumley school', externalId: 'SC-02', assetType: 'school', xmlFormId: 'health',
        fact: { value: 'operating', state: 'known', validFrom: '2026-01-01T00:00:00.000Z', freshness: { ...fresh, status: 'expired' } } },
      { id: 'b2', name: 'Wellington pump', externalId: 'WP-03', assetType: 'water-point', xmlFormId: 'health', fact: null }
    ],
    summary: { byValue: [{ value: 'broken', count: 1 }], byStatus: { fresh: 1, 'review-due': 0, expired: 1, unknown: 0, 'source-unverified': 0, 'not-yet-valid': 0, none: 1 } },
    excluded: { notReadable: 0, sourceDeleted: 2 },
    truncated: false
  };
  state.projectionCalls = [];
  await page.reload();
  const section = page.getByRole('region', { name: 'Asset status across the project' });
  await expect(section.locator('.asset-status-summary')).toHaveText('Current: 1 broken. Also: 1 expired, 1 with no fact.');
  await expect(section.locator('.asset-status-excluded')).toHaveText('Not shown: 2 resting on a deleted Submission.');
  expect(state.projectionCalls).toEqual(['', '?predicate=condition']);
  const rows = section.locator('tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('broken');
  await expect(rows.nth(0)).toContainText('Fresh');
  await expect(rows.nth(0)).toContainText('2026-09-01');
  await expect(rows.nth(1)).toContainText('Expired');
  await expect(rows.nth(2)).toContainText('No fact');

  // Filters go to the server; "as of" is the end of that day.
  await section.getByLabel('Asset type (optional)').fill('water-point');
  await section.getByLabel('As of (optional)').fill('2026-10-01');
  await section.getByRole('button', { name: 'Show' }).click();
  await expect(rows).toHaveCount(2);
  expect(state.projectionCalls.at(-1)).toBe('?predicate=condition&assetType=water-point&at=2026-10-01T23%3A59%3A59Z');

  // A failure says so and keeps the form.
  state.projectionFailures = 1;
  await section.getByRole('button', { name: 'Show' }).click();
  await expect(section.getByRole('alert')).toHaveText('Asset status could not be loaded. Try again.');
  await expect(section.locator('table')).toHaveCount(0);
  await section.getByRole('button', { name: 'Show' }).click();
  await expect(section.getByRole('alert')).toHaveCount(0);

  await rows.nth(0).getByRole('button', { name: 'Open asset' }).click();
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  await expect(assets.getByRole('button', { name: 'Manage' })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 360)).toBe(true);
  expect(errors).toEqual([]);
});

test('asset status groups by area, an area being another recorded fact (K6)', async ({ page }) => {
  const { state, errors } = await setup(page);
  const status = (value) => ({ fresh: 0, 'review-due': 0, expired: 0, unknown: 0, 'source-unverified': 0, 'not-yet-valid': 0, none: 0, ...value });
  state.projection = {
    predicates: ['condition', 'district'],
    assets: [{ id: 'a1', name: 'Kissy water point', externalId: 'WP-01', assetType: 'water-point', xmlFormId: 'health',
      fact: { value: 'broken', state: 'known', validFrom: '2026-09-01T00:00:00.000Z', freshness: { status: 'fresh' } } }],
    summary: { byValue: [{ value: 'broken', count: 1 }], byStatus: status({ fresh: 1 }) },
    byArea: [
      { area: 'Bo', assets: 3, areaNotCurrent: 1, byValue: [{ value: 'broken', count: 1 }, { value: 'operating', count: 1 }], byStatus: status({ fresh: 2, expired: 1 }) },
      { area: 'Kenema', assets: 1, areaNotCurrent: 0, byValue: [], byStatus: status({ none: 1 }) },
      { area: null, assets: 1, areaNotCurrent: 0, byValue: [{ value: 'operating', count: 1 }], byStatus: status({ fresh: 1 }) }
    ],
    excluded: { notReadable: 0, sourceDeleted: 0 },
    truncated: false
  };
  state.projectionCalls = [];
  await page.reload();
  const section = page.getByRole('region', { name: 'Asset status across the project' });
  await expect(section.locator('.asset-status-summary')).toContainText('Current: 1 broken.');
  await expect(section.locator('.asset-status-areas')).toHaveCount(0);
  // The fact being shown is not offered as its own area.
  await expect(section.getByLabel('By area (optional)').locator('option')).toHaveText(['No grouping', 'district']);
  await section.getByLabel('By area (optional)').selectOption('district');
  await section.getByRole('button', { name: 'Show' }).click();
  expect(state.projectionCalls.at(-1)).toBe('?predicate=condition&areaPredicate=district');
  const areas = section.getByRole('table', { name: 'By district' });
  await expect(areas.locator('tbody tr')).toHaveText([
    /Bo\s*3\s*1 broken, 1 operating\s*1/, /Kenema\s*1\s*—\s*1/, /No district recorded\s*1\s*1 operating\s*0/
  ]);
  await expect(section.locator('.asset-status-area-note')).toContainText('1 asset is placed by such a fact.');
  await expect(section.locator('.asset-status-table tbody tr')).toHaveCount(1);
  // Choosing the area's fact as the fact clears the grouping, and it stays cleared.
  await section.getByLabel('Fact').selectOption('district');
  await expect(section.getByLabel('By area (optional)')).toHaveValue('');
  await section.getByLabel('Fact').selectOption('condition');
  await expect(section.getByLabel('By area (optional)')).toHaveValue('');
  await section.getByRole('button', { name: 'Show' }).click();
  await expect(section.locator('.asset-status-areas')).toHaveCount(0);
  expect(state.projectionCalls.at(-1)).toBe('?predicate=condition');
  // Grouping again, then back to no grouping.
  await section.getByLabel('By area (optional)').selectOption('district');
  await section.getByRole('button', { name: 'Show' }).click();
  await expect(section.locator('.asset-status-areas')).toHaveCount(1);
  await section.getByLabel('By area (optional)').selectOption('');
  await section.getByRole('button', { name: 'Show' }).click();
  await expect(section.locator('.asset-status-areas')).toHaveCount(0);
  expect(state.projectionCalls.at(-1)).toBe('?predicate=condition');
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 360)).toBe(true);
  expect(errors).toEqual([]);
});

test('asset status says when no asset has a recorded fact', async ({ page }) => {
  const { state, errors } = await setup(page);
  const section = page.getByRole('region', { name: 'Asset status across the project' });
  await expect(section.locator('.asset-status-empty')).toHaveText('No asset in this project has a recorded fact yet.');
  await expect(section.locator('form')).toHaveCount(0);
  expect(state.projectionCalls).toEqual(['']);
  expect(errors).toEqual([]);
});

test('a manager opens an investigation from a collector group, notes, closes and reopens it', async ({ page }) => {
  const { state, errors } = await setup(page, { manageProject: true });
  const section = page.getByRole('region', { name: 'Investigations' });
  await expect(section.locator('.investigations-empty')).toContainText('No investigation has been opened');
  await expect(section.locator('.investigation-outcomes')).toHaveCount(0);
  expect(state.outcomesCalls).toBe(1);
  state.collectorGroups.push({
    members: [{ actorId: 42, displayName: 'Bockarie', links: 3 }, { actorId: 41, displayName: 'Aminata', links: 3 }],
    connections: [{ a: 41, b: 42, links: 3, byRule: { 'near-duplicate': 3 } }],
    forms: [{ xmlFormId: 'health', formName: 'Health survey' }],
    findings: [{ id: 11, xmlFormId: 'health', rule: 'near-duplicate', instanceId: 'uuid:a', relatedInstanceId: 'uuid:b', relatedXmlFormId: 'health' },
      { id: 12, xmlFormId: 'health', rule: 'near-duplicate', instanceId: 'uuid:c', relatedInstanceId: 'uuid:d', relatedXmlFormId: 'health' }],
    findingsShown: 2, findingsTotal: 3
  });
  const groups = page.locator('.collector-groups');
  await groups.getByRole('button', { name: 'Refresh' }).click();
  await groups.getByRole('button', { name: 'Open an investigation' }).click();

  // Prefilled from the group; a failed attempt is retried with the same request ID.
  await expect(section.getByLabel('Title')).toHaveValue('Collectors Bockarie, Aminata');
  await expect(section.locator('.investigations-new')).toContainText('2 findings to include.');
  const autoAssign = section.getByRole('checkbox', { name: /Automatically assign/ });
  await expect(autoAssign).not.toBeChecked();
  await autoAssign.check();
  state.investigationFailures = 1;
  await section.getByRole('button', { name: 'Open investigation' }).click();
  await expect(section.getByRole('alert')).toHaveText('The investigation could not be saved. Try again.');
  await section.getByRole('button', { name: 'Open investigation' }).click();
  await expect(section.locator('.investigations-new')).toHaveCount(0);
  const [first, second] = state.investigationWrites;
  expect(second.data).toEqual({ requestId: first.data.requestId, title: 'Collectors Bockarie, Aminata', findingIds: [11, 12], autoAssign: true });
  const record = section.getByRole('article', { name: 'Collectors Bockarie, Aminata' });
  await expect(record.locator('.investigation-status')).toHaveText('Open · opened by Test reviewer');
  await expect(record.getByRole('link', { name: 'uuid:11' })).toHaveAttribute('href', '/projects/7/forms/health/submissions/uuid%3A11');
  await expect(section.locator('.investigations-list li')).toContainText('Open · 2 findings');

  await expect(record.getByLabel('Assigned manager')).toHaveValue('1');
  await expect(record).toContainText('Automatically assigned to Test reviewer.');
  await record.getByLabel('Due date').fill('2027-01-30');
  await record.getByLabel('Reason for assignment change').fill('Review the evidence');
  await record.getByRole('button', { name: 'Save assignment' }).click();
  await expect(record).toContainText('Assigned to Test reviewer · Due 2027-01-30');
  const workload = section.locator('.investigation-workload');
  await workload.locator('summary').click();
  await expect(workload).toContainText('1 open · 0 overdue');
  await expect(workload.locator('tr', { hasText: 'Test reviewer' })).toContainText('1');
  expect(state.investigationWrites.at(-1)).toMatchObject({ data: { assignedTo: 1, dueDate: '2027-01-30', reason: 'Review the evidence' }, ifMatch: '"investigation-1"' });
  await section.getByRole('combobox', { name: 'Assigned to', exact: true }).selectOption('me');
  await expect(section.locator('.investigations-list li')).toHaveCount(1);
  await section.getByLabel('Overdue only').check();
  await expect(section.locator('.investigations-empty')).toHaveText('No investigations match these filters.');
  await section.getByLabel('Overdue only').uncheck();
  await section.getByRole('combobox', { name: 'Assigned to', exact: true }).selectOption('');
  await expect(section.locator('.investigations-list li')).toHaveCount(1);

  await record.getByLabel('Note').fill('Both work the same villages.');
  await record.getByRole('button', { name: 'Add note' }).click();
  await expect(record.locator('.investigation-history li')).toHaveCount(4);
  expect(state.investigationWrites.at(-1).ifMatch).toBe(null);

  // A stale revision reloads the record; the retry then closes it.
  await record.getByLabel('Disposition').selectOption('benign-pattern');
  await record.getByLabel('Conclusion').fill('A shared household listing.');
  state.investigationStale = true;
  await record.getByRole('button', { name: 'Close investigation' }).click();
  await expect(section.getByRole('alert')).toHaveText('The investigation was changed by someone else; it has been reloaded.');
  await record.getByRole('button', { name: 'Close investigation' }).click();
  await expect(record.locator('.investigation-status')).toContainText('Closed: Benign pattern');
  await expect(workload).toContainText('0 open · 0 overdue');
  expect(state.investigationWrites.at(-1)).toMatchObject({ data: { disposition: 'benign-pattern', conclusion: 'A shared household listing.' }, ifMatch: '"investigation-3"' });
  await expect(record.locator('.investigation-history li').last()).toContainText('Closed: Benign pattern');

  // F7: how investigations ended, reloaded after the closure.
  const ended = section.locator('.investigation-outcomes');
  await ended.locator('summary').click();
  await expect(ended.locator('.outcomes-status')).toHaveText(/0 open · 1 closed · 0 ever reopened\s+· days to close: median 2, longest 5/);
  await expect(ended.locator('.outcomes-dispositions tr', { hasText: 'Benign pattern' })).toContainText('1');
  await expect(ended.getByRole('table', { name: /by kind of check/ }).locator('tbody tr')).toHaveText([/Similar answers\s*0\s*0\s*1\s*0\s*0\s*0\s*1/]);
  await expect(ended.getByRole('table', { name: /each collector/ }).locator('tbody td:first-child')).toHaveText(['Aminata', 'Unknown']);
  await expect(ended.getByRole('table', { name: /month of closing/ }).locator('tbody tr')).toHaveCount(2);
  await expect(ended.locator('.outcomes-note')).toHaveText('1 findings on Forms you may not read are left out of the tables by kind and by collector.');
  await expect(ended.locator('.outcomes-lead')).toContainText('not shown to have done anything wrong');

  await record.getByLabel('Reason to reopen').fill('New backcheck results.');
  await record.getByRole('button', { name: 'Reopen' }).click();
  await expect(record.locator('.investigation-status')).toContainText('Open');
  await expect(record.locator('.investigation-history li').last()).toContainText('New backcheck results.');
  await expect(ended.locator('.outcomes-status')).toHaveText('1 open · 0 closed · 1 ever reopened');
  await expect(ended.locator('.outcomes-tables')).toHaveCount(0);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 360)).toBe(true);
  expect(errors).toEqual([]);
});

test('opening an assignment notification loads the case and clears the unread alert', async ({ page }) => {
  const { state, errors } = await setup(page, { manageProject: true });
  const notifications = page.getByRole('region', { name: 'Investigation notifications' });
  await expect(notifications).toContainText('No unread investigation notifications.');
  const id = 'inv-notification';
  state.investigations.push({ id, title: 'Review a field finding', status: 'open', revision: 1, findings: [], events: [],
    assignedTo: 1, assigneeName: 'Test reviewer', assigneeAvailable: true });
  state.investigationNotifications = [
    { id: 'alert-1', investigationId: id, kind: 'assignment', createdAt: '2026-11-28T14:00:00Z' },
    { id: 'alert-2', investigationId: id, kind: 'overdue', dueDate: '2026-11-27', createdAt: '2026-11-28T00:00:00Z' }
  ];
  await notifications.getByRole('button', { name: 'Refresh notifications' }).click();
  await notifications.getByRole('button', { name: 'Open assigned investigation' }).click();
  await expect(page.getByRole('article', { name: 'Review a field finding' })).toBeVisible();
  await notifications.getByRole('button', { name: 'Open overdue investigation (due 2026-11-27)' }).click();
  await expect(notifications).toContainText('No unread investigation notifications.');
  expect(state.investigationNotificationReads).toEqual(['alert-1', 'alert-2']);
  expect(errors).toEqual([]);
});

test('a project manager sets a retention review period and opens a case with due files', async ({ page }) => {
  const { state, errors } = await setup(page, { manageProject: true });
  const id = 'retention-case';
  const title = 'Review retained evidence';
  state.investigations.push({ id, title, status: 'closed', revision: 1, findings: [], events: [], assignedTo: null });
  state.attachmentReviewItems = [{ id, title, status: 'closed', dueFiles: 1 }];
  state.investigationAttachments = [{ id: 'retained-file', investigationId: id, name: 'evidence.pdf', size: 32, reviewDue: true }];
  await page.getByText('Attachment retention review', { exact: true }).click();
  await expect(page.getByText('Retention review is off.')).toBeVisible();
  await page.getByLabel('Review period in days').fill('30');
  await page.getByLabel('Reason for changing the review period').fill('Review case files monthly');
  await page.getByRole('button', { name: 'Save review period' }).click();
  const queue = page.locator('.attachment-review');
  await queue.getByRole('button', { name: title }).click();
  expect(state.attachmentReviewWrite).toEqual({ days: 30, expectedDays: null, reason: 'Review case files monthly' });
  const attachments = page.getByRole('region', { name: 'Investigation attachments' });
  await attachments.getByRole('button', { name: 'Load attachments' }).click();
  await expect(attachments).toContainText('Due for retention review');
  await attachments.getByRole('button', { name: 'Keep evidence.pdf' }).click();
  await attachments.getByLabel('Next review date (UTC)').fill('2099-01-01');
  await attachments.getByLabel('Reason for keeping the file').fill('Retain for scheduled audit');
  await attachments.getByRole('button', { name: 'Save retention decision' }).click();
  await expect(attachments).toContainText('Next review 2099-01-01 UTC');
  expect(state.keepDecision).toEqual({ nextReviewDate: '2099-01-01', reason: 'Retain for scheduled audit' });
  await queue.getByRole('button', { name: 'Refresh retention review' }).click();
  await expect(queue).toContainText('No active attachments are due for review.');
  expect(errors).toEqual([]);
});

test('investigation attachments can be added, downloaded and removed from the case', async ({ page }) => {
  const { state, errors } = await setup(page, { manageProject: true });
  state.investigations.push({ id: 'attachment-case', title: 'Review field evidence', status: 'open', revision: 1,
    findings: [], events: [], assignedTo: null });
  await page.reload();
  await page.getByRole('button', { name: 'Review field evidence' }).click();
  const attachments = page.getByRole('region', { name: 'Investigation attachments' });
  await attachments.getByRole('button', { name: 'Load attachments' }).click();
  await expect(attachments).toContainText('No files attached.');
  await attachments.getByLabel('Evidence file').setInputFiles({
    name: 'visit.pdf', mimeType: 'application/pdf', buffer: Buffer.from('Field visit record')
  });
  await attachments.getByRole('button', { name: 'Attach file' }).click();
  await expect(attachments).toContainText('Test reviewer');
  expect(state.investigationAttachmentBytes.toString()).toBe('Field visit record');
  const [download] = await Promise.all([page.waitForEvent('download'), attachments.getByRole('button', { name: 'Download visit.pdf' }).click()]);
  expect(download.suggestedFilename()).toBe('visit.pdf');
  await attachments.getByRole('button', { name: 'Remove visit.pdf' }).click();
  await attachments.getByRole('button', { name: 'Confirm removal' }).click();
  await expect(attachments).toContainText('Attachment removed.');
  await expect(attachments).toContainText('No files attached.');
  expect(errors).toEqual([]);
});

test('a failure to load how investigations ended is reported and the list still shows', async ({ page }) => {
  const { state, errors } = await setup(page, { manageProject: true, failOutcomes: true });
  const section = page.getByRole('region', { name: 'Investigations' });
  await expect(section.getByRole('alert')).toHaveText('How investigations ended could not be loaded. Try again.');
  await expect(section.locator('.investigations-empty')).toContainText('No investigation has been opened');
  await expect(section.locator('.investigation-outcomes')).toHaveCount(0);
  expect(state.outcomesCalls).toBe(1);
  expect(errors).toEqual([]);
});

test('investigations are not offered to those who may not manage the project', async ({ page }) => {
  const { state, errors } = await setup(page);
  state.collectorGroups.push({ members: [{ actorId: 42, displayName: 'Bockarie', links: 3 }], connections: [{ a: 41, b: 42, links: 3, byRule: { 'near-duplicate': 3 } }],
    forms: [{ xmlFormId: 'health', formName: 'Health survey' }], findings: [], findingsShown: 0, findingsTotal: 3 });
  await page.locator('.collector-groups').getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('.collector-group')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Open an investigation' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Investigations' })).toHaveCount(0);
  expect(state.investigationWrites).toEqual([]);
  expect(state.outcomesCalls).toBe(0);
  expect(errors).toEqual([]);
});

test('a manager merges a duplicate asset into another and undoes it', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const kept = '55555555-5555-4555-8555-555555555555';
  const duplicate = '77777777-7777-4777-8777-777777777777';
  state.assets.push({ id: kept, name: 'Kissy water point', externalId: 'WP-01', assetType: 'water-point', revision: 2, status: 'active' },
    { id: duplicate, name: 'Kissy well', externalId: 'WP-02', assetType: 'water-point', revision: 1, status: 'active' });
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  await assets.getByRole('button', { name: 'Load assets', exact: true }).click();
  await assets.getByLabel('Asset', { exact: true }).selectOption(kept);
  await expect(assets.getByRole('heading', { name: 'Kissy water point · WP-01' })).toBeVisible();
  await expect(assets.locator('.asset-identity-history')).toHaveCount(0);

  await assets.getByText('Merge another asset into this one').click();
  const mergeForm = assets.locator('.asset-identity-merge');
  await expect(mergeForm.locator('option')).toHaveText(['Choose an asset', 'Kissy well · WP-02']);
  await mergeForm.getByLabel('Asset to merge into this one').selectOption(duplicate);
  await mergeForm.getByLabel('Reason').fill('Registered twice.');
  await mergeForm.getByRole('button', { name: 'Merge' }).click();
  const history = assets.locator('.asset-identity-history');
  await expect(history).toContainText('Merged Kissy well · WP-02 into this asset (2 observations)');
  expect(state.identityWrites[0]).toMatchObject({ data: { mergedAssetId: duplicate, reason: 'Registered twice.' }, ifMatch: '"asset-2"' });
  expect(state.identityWrites[0].data.requestId).toMatch(/^[0-9a-f-]{36}$/);
  // The merged asset is no longer offered.
  await expect(assets.getByLabel('Asset', { exact: true }).locator('option')).toHaveText(['Choose an asset', 'Kissy water point · WP-01']);

  await history.getByLabel('Reason to undo').fill('Different wells after all.');
  await history.getByRole('button', { name: 'Undo' }).click();
  await expect(history).toContainText('Undone by Test reviewer on 2026-10-11: Different wells after all.');
  await expect(history.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await expect(assets.getByLabel('Asset', { exact: true }).locator('option')).toHaveCount(3);
  // The same merge asked for again after the undo is a new request, not a replay of the undone one.
  await mergeForm.getByLabel('Asset to merge into this one').selectOption(duplicate);
  await mergeForm.getByLabel('Reason').fill('Registered twice.');
  await mergeForm.getByRole('button', { name: 'Merge' }).click();
  await expect(history.locator('li')).toHaveCount(2);
  const merges = state.identityWrites.filter((w) => w.path.endsWith('/merge'));
  expect(merges).toHaveLength(2);
  expect(merges[1].data.requestId).not.toBe(merges[0].data.requestId);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 360)).toBe(true);
  expect(errors).toEqual([]);
});

test('a manager splits observations into a new asset; a merged asset points to where it went', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true });
  const kept = '55555555-5555-4555-8555-555555555555';
  const merged = '88888888-8888-4888-8888-888888888888';
  state.assets.push({ id: kept, name: 'Pump house', externalId: 'PH-1', assetType: 'pump', revision: 3, status: 'active' },
    { id: merged, name: 'Old record', externalId: 'PH-OLD', assetType: 'pump', revision: 2, status: 'merged',
      mergedIntoAsset: { id: kept, name: 'Pump house', externalId: 'PH-1', status: 'active' } });
  state.listMerged = true;
  const record = (id, predicate, value) => ({ id, predicate, state: 'known', value, validFrom: '2026-01-01T00:00:00Z', recordedAt: '2026-01-02T00:00:00Z',
    actorId: 1, note: 'From the visit.', integrityStatus: 'verified', sourceUrl: '/v1/x', freshness: { status: 'fresh' } });
  state.assetHistory.push(record('o1', 'condition', 'operating'), record('o2', 'depth', '30'));
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  await assets.getByRole('button', { name: 'Load assets', exact: true }).click();

  await assets.getByLabel('Asset', { exact: true }).selectOption(merged);
  await expect(assets.locator('.asset-identity-merged')).toContainText('This asset was merged into Pump house · PH-1.');
  await expect(assets.getByText('Record asset observation')).toHaveCount(0);
  await expect(assets.getByText('Merge another asset into this one')).toHaveCount(0);
  await assets.locator('.asset-identity-merged').getByRole('button', { name: 'Pump house · PH-1' }).click();
  await expect(assets.getByRole('heading', { name: 'Pump house · PH-1' })).toBeVisible();

  await assets.getByText('Split observations into a new asset').click();
  const split = assets.locator('.asset-identity-split');
  await split.getByLabel('New asset name').fill('Second pump');
  await split.getByLabel('New asset type').fill('pump');
  await split.getByLabel('New external identifier').fill('PH-2');
  await split.getByLabel('Reason').fill('Two pumps in one record.');
  await split.getByRole('button', { name: 'Split' }).click();
  await expect(assets.locator('.asset-identity-error')).toHaveText('Choose at least one observation to move.');
  expect(state.identityWrites).toEqual([]);
  await split.getByLabel('depth: 30').check();
  await split.getByRole('button', { name: 'Split' }).click();
  await expect(assets.locator('.asset-identity-history')).toContainText('Split 1 observations into Second pump · PH-2');
  expect(state.identityWrites.at(-1)).toMatchObject({ ifMatch: '"asset-3"',
    data: { observationIds: ['o2'], name: 'Second pump', assetType: 'pump', externalId: 'PH-2', reason: 'Two pumps in one record.' } });
  expect(errors).toEqual([]);
});

test('possible duplicate assets show their reasons; a manager opens one and marks a pair as not the same', async ({ page }) => {
  const { state, errors } = await setup(page, { canOverride: true, manageProject: true });
  const a = { id: '55555555-5555-4555-8555-555555555555', name: 'Kissy water point', externalId: 'WP-01', assetType: 'water-point', xmlFormId: 'health' };
  const b = { id: '99999999-9999-4999-8999-999999999999', name: 'Kissy well', externalId: 'wp 01', assetType: 'water-point', xmlFormId: 'health' };
  state.assets.push({ ...a, revision: 2, status: 'active' }, { ...b, revision: 1, status: 'active' });
  state.duplicatePairs.push({ a, b, reasons: ['external-id', 'same-source'] });
  await page.reload();
  const section = page.getByRole('region', { name: 'Possible duplicate assets' });
  await expect(section).toContainText('Nothing is merged automatically');
  const pair = section.locator('.duplicate-pair');
  await expect(pair.locator('.duplicate-pair-reasons li')).toHaveText(['External IDs match apart from case, spaces or punctuation', 'Facts recorded from the same submission']);

  // Opening an asset shows its passport, where it can be merged.
  await pair.getByRole('button', { name: 'Kissy well · wp 01' }).click();
  const assets = page.getByRole('region', { name: 'Asset passports and re-verification' });
  await expect(assets.getByRole('heading', { name: 'Kissy well · wp 01' })).toBeVisible();

  await pair.getByLabel('Why they are not the same').fill('Two wells on one compound.');
  await pair.getByRole('button', { name: 'Not the same' }).click();
  await expect(section.locator('.duplicate-assets-empty')).toHaveText('No possible duplicates among the assets you can see.');
  expect(state.duplicateWrites[0].data).toEqual({ assetIds: [a.id, b.id], reason: 'Two wells on one compound.' });
  await section.getByText('Marked as not the same (1)').click();
  await expect(section.locator('.duplicate-assets-dismissed li')).toContainText('Two wells on one compound. (Test reviewer)');
  await section.getByRole('button', { name: 'Suggest again' }).click();
  await expect(section.locator('.duplicate-pair')).toHaveCount(1);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 360)).toBe(true);
  expect(errors).toEqual([]);
});

test('possible duplicates cannot be dismissed by those who may not manage the project', async ({ page }) => {
  const { state, errors } = await setup(page);
  const a = { id: 'a1', name: 'Pump', externalId: 'P-1', assetType: 'pump', xmlFormId: 'health' };
  const b = { id: 'b1', name: 'pump', externalId: 'P-2', assetType: 'pump', xmlFormId: 'health' };
  state.duplicatePairs.push({ a, b, reasons: ['same-name'] });
  state.duplicateCapped = true;
  await page.reload();
  const section = page.getByRole('region', { name: 'Possible duplicate assets' });
  await expect(section.locator('.duplicate-pair')).toContainText('Same name and type');
  await expect(section).toContainText('There are more possible duplicates than could be checked at once');
  await expect(section.getByRole('button', { name: 'Not the same' })).toHaveCount(0);
  expect(errors).toEqual([]);
});


test('duplicate asset locations compare explicit facts, clear stale results and handle denied or missing evidence on mobile', async ({ page }) => {
  const { state, errors } = await setup(page);
  const a = { id: '55555555-5555-4555-8555-555555555555', name: 'Pump', externalId: 'P-1', assetType: 'pump', xmlFormId: 'health' };
  const b = { ...a, id: '99999999-9999-4999-8999-999999999999', name: 'pump', externalId: 'P-2' };
  state.duplicatePairs.push({ a, b, reasons: ['same-name'] });
  let denied = false; let missing = false; const requests = [];
  await page.route('**/assets/*/location-comparison/*?*', async route => {
    const predicate = new URL(route.request().url()).searchParams.get('predicate'); requests.push(predicate);
    if (denied) return route.fulfill({ status: 404, json: { message: 'Unavailable' } });
    const side = { status: 'usable', citation: { observationId: 'retained-observation', sourceUrl: '/v1/field-data/claim-versions/77777777-7777-4777-8777-777777777777', validFrom: '2026-10-24T12:00:00Z', recordedAt: '2026-10-24T12:01:00Z', freshness: 'fresh' } };
    return route.fulfill({ json: { method: 'asset-recorded-location@1', predicate, a: side, b: missing ? { status: 'unknown', citation: null } : side, distanceMetres: missing ? null : 42.4, reportedAccuracyRangeMetres: missing ? null : { minimum: 12.4, maximum: 72.4 } } });
  });
  await page.reload(); const section = page.getByRole('region', { name: 'Recorded asset location comparison' });
  expect(requests).toEqual([]);
  await section.getByRole('button', { name: 'Compare recorded locations' }).click();
  await expect(section).toContainText('Straight-line separation: 42 metres'); await expect(section).toContainText('12–73 metres');
  await expect(section.getByRole('link', { name: 'Source claim' }).first()).toHaveAttribute('href', /claim-versions/);
  await expect(section).toContainText('Nearness does not prove the same asset');
  await section.getByLabel('Location fact name').fill('survey position'); await expect(section).not.toContainText('Straight-line separation');
  missing = true; await section.getByRole('button', { name: 'Compare recorded locations' }).click();
  await expect(section).toContainText('Distance withheld'); await expect(section).toContainText('unknown');
  denied = true; await section.getByRole('button', { name: 'Compare recorded locations' }).click();
  await expect(section.getByRole('alert')).toContainText('Location comparison could not be loaded'); await expect(section).not.toContainText('Distance withheld');
  denied = false; missing = false; await section.getByRole('button', { name: 'Compare recorded locations' }).click();
  await expect(section).toContainText('Straight-line separation');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true);
  await expect(page.getByRole('button', { name: 'Not the same', exact: true })).toHaveCount(0);
  expect(requests).toEqual(['location', 'survey position', 'survey position', 'survey position']); expect(errors).toEqual([]);
});

test('referenced asset photos verify bytes, label equality honestly and clear previews after tampering or denied access', async ({ page }) => {
  const { state, errors } = await setup(page);
  const a = { id: '55555555-5555-4555-8555-555555555555', name: 'First pump', externalId: 'P-1', assetType: 'pump', xmlFormId: 'health' };
  const b = { ...a, id: '99999999-9999-4999-8999-999999999999', name: 'Second pump', externalId: 'P-2' };
  state.duplicatePairs.push({ a, b, reasons: ['same-name'] });
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yX3cAAAAASUVORK5CYII=', 'base64');
  const make = value => ({ name: 'scene.jpg', contentType: 'image/png', size: value.length, sha256: createHash('sha256').update(value).digest('hex'), base64: value.toString('base64') });
  let mode = 'equal'; const requests = [];
  await page.route('**/assets/*/photo-comparison/*?*', route => {
    const predicate = new URL(route.request().url()).searchParams.get('predicate'); requests.push(predicate);
    if (mode === 'denied') return route.fulfill({ status: 404, json: { message: 'Unavailable' } });
    const side = { status: 'usable', citation: { observationId: 'photo-observation', sourceUrl: '/v1/field-data/claim-versions/77777777-7777-4777-8777-777777777777', validFrom: '2026-10-24T12:00:00Z', recordedAt: '2026-10-24T12:01:00Z', freshness: 'fresh' }, photo: make(bytes) };
    const other = mode === 'missing' ? { status: 'attachment-missing', citation: side.citation } : { ...side, photo: mode === 'different' ? make(Buffer.concat([bytes, Buffer.from('different bytes')])) : { ...side.photo, sha256: mode === 'tampered' ? 'a'.repeat(64) : side.photo.sha256 } };
    return route.fulfill({ json: { method: 'asset-referenced-photo@1', checkedAt: '2026-10-24T12:05:00Z', predicate, a: side, b: other } });
  });
  await page.reload(); const section = page.getByRole('region', { name: 'Referenced asset photo comparison' });
  expect(requests).toEqual([]); await section.getByRole('button', { name: 'Compare referenced photos' }).click();
  await expect(section).toContainText('identical bytes'); await expect(section.getByRole('img')).toHaveCount(2);
  await expect(section.getByRole('img').first()).toHaveJSProperty('naturalWidth', 1);
  await expect(section).toContainText('File equality does not prove asset identity');
  await expect(section).toContainText('Attachment snapshot checked at 2026-10-24T12:05:00Z');
  mode = 'different'; await section.getByRole('button', { name: 'Compare referenced photos' }).click(); await expect(section).toContainText('different bytes');
  await section.getByLabel('Photo fact name').fill('reference image'); await expect(section.getByRole('img')).toHaveCount(0);
  mode = 'missing'; await section.getByRole('button', { name: 'Compare referenced photos' }).click(); await expect(section).toContainText('attachment-missing'); await expect(section).toContainText('byte comparison unavailable');
  mode = 'tampered'; await section.getByRole('button', { name: 'Compare referenced photos' }).click(); await expect(section.getByRole('alert')).toContainText('could not be loaded or verified'); await expect(section.getByRole('img')).toHaveCount(0);
  mode = 'denied'; await section.getByRole('button', { name: 'Compare referenced photos' }).click(); await expect(section.getByRole('img')).toHaveCount(0);
  mode = 'equal'; await section.getByRole('button', { name: 'Compare referenced photos' }).click(); await expect(section.getByRole('img')).toHaveCount(2);
  await page.setViewportSize({ width: 320, height: 800 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true);
  expect(requests).toEqual(['photo', 'photo', 'reference image', 'reference image', 'reference image', 'reference image']); expect(errors).toEqual([]);
});

test('asset status compares several facts with independent summaries, citations and historical cutoffs', async ({ page }) => {
  const { state, errors } = await setup(page);
  const assetId = '55555555-5555-4555-8555-555555555555';
  const source = '77777777-7777-4777-8777-777777777777';
  const statuses = patch => ({ fresh: 0, 'review-due': 0, expired: 0, unknown: 0, 'source-unverified': 0, 'not-yet-valid': 0, none: 0, ...patch });
  const summary = { byValue: [{ value: 'broken', count: 1 }], byStatus: statuses({ fresh: 1 }) };
  const depth = { byValue: [], byStatus: statuses({ expired: 1 }) };
  const fact = (value, status = 'fresh') => ({ value, state: 'known', validFrom: '2026-09-01T00:00:00Z',
    claimVersionId: source, integrityStatus: 'verified', freshness: { status } });
  const area = summary => [{ area: 'Bo', assets: 1, areaNotCurrent: 0, ...summary }];
  state.projection = { predicates: ['condition', 'depth', 'district', 'operator', 'yield', 'quality', 'extra', '__v_raw'],
    summary, byArea: area(summary), excluded: { notReadable: 0, sourceDeleted: 0 }, truncated: false,
    columns: [{ predicate: 'condition', summary, byArea: area(summary) }, { predicate: 'depth', summary: depth, byArea: area(depth) },
      { predicate: 'operator', summary: { byValue: [], byStatus: statuses({ none: 1 }) }, byArea: area({ byValue: [], byStatus: statuses({ none: 1 }) }) },
      { predicate: '__v_raw', summary, byArea: area(summary) }],
    assets: [{ id: assetId, name: 'Kissy water point', externalId: 'WP-01', assetType: 'water-point', xmlFormId: 'health',
      fact: fact('broken'), facts: { condition: fact('broken'), depth: fact('<img src=x onerror=alert(1)>', 'expired'), operator: null, __v_raw: fact('Literal metadata name') } }] };
  await page.reload();
  const section = page.getByRole('region', { name: 'Asset status across the project' });
  await expect(section.locator('.asset-status-table')).toBeVisible();
  await section.getByLabel('depth', { exact: true }).check();
  await section.getByLabel('operator', { exact: true }).check();
  await section.getByLabel('__v_raw', { exact: true }).check();
  await expect(section.getByLabel('By area (optional)').getByRole('option', { name: 'depth', exact: true })).toHaveCount(0);
  await expect(section.getByLabel('By area (optional)').getByRole('option', { name: 'operator', exact: true })).toHaveCount(0);
  await section.getByLabel('By area (optional)').selectOption('district');
  await section.getByLabel('As of (optional)').fill('2026-09-30');
  await section.getByLabel('Known by (optional)').fill('2026-10-01');
  await section.getByRole('button', { name: 'Show' }).click();
  const query = new URLSearchParams(state.projectionCalls.at(-1));
  expect(query.getAll('compare')).toEqual(['depth', 'operator', '__v_raw']);
  expect(query.get('at')).toBe('2026-09-30T23:59:59Z'); expect(query.get('knownAt')).toBe('2026-10-01T23:59:59Z');
  const table = section.getByRole('table', { name: 'Asset facts side by side' });
  await expect(table.getByRole('columnheader')).toHaveText(['Asset', 'condition', 'depth', 'operator', '__v_raw', 'Open']);
  await expect(table).toContainText('Literal metadata name');
  await expect(table).toContainText('Expired'); await expect(table).toContainText('No fact');
  await expect(table.getByRole('link', { name: 'depth source for Kissy water point' })).toHaveAttribute('href', `/v1/field-data/claim-versions/${source}`);
  await expect(table.locator('img')).toHaveCount(0);
  await expect(section.getByRole('table', { name: 'Current knowledge by fact' })).toContainText('1 expired');
  await expect(section.getByRole('table', { name: 'depth by district' })).toContainText('Bo');
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth)).toBe(true);
  await section.getByLabel('yield', { exact: true }).check();
  await expect(section.getByLabel('extra', { exact: true })).toBeDisabled();
  await section.getByLabel('yield', { exact: true }).uncheck();
  await section.getByLabel('__v_raw', { exact: true }).uncheck();
  await section.getByLabel('depth', { exact: true }).uncheck(); await section.getByLabel('operator', { exact: true }).uncheck();
  await section.getByLabel('By area (optional)').selectOption('');
  await section.getByRole('button', { name: 'Show' }).click();
  await expect(section.locator('.asset-status-matrix')).toHaveCount(0); await expect(section.locator('.asset-status-table')).toBeVisible();
  expect(errors).toEqual([]);
});


// The case-link fixture keeps mutation identity separate from the shared investigation revision.
const setupCaseLinks = async page => {
  const { state, errors } = await setup(page, { manageProject: true });
  const inv = { id: '44444444-4444-4444-8444-444444444444', title: 'Village review', status: 'open', disposition: null, revision: 1, openedByName: 'Test reviewer', findings: [], hiddenFindings: 0, events: [] };
  state.investigations.push(inv);
  const row = { id: caseId, xmlFormId: 'health', instanceId: 'uuid:source', versionInstanceId: 'original-version', status: 'in-review', ordinal: 1, current: false, submissionReviewState: null };
  const f = { items: [], history: [], writes: [], seen: new Map(), hidden: false, loseResponse: false, stale: false, paged: false, historyPaged: false, candidateCalls: [] };
  const snapshot = before => ({ revision: inv.revision, status: inv.status, canLink: inv.status === 'open', canRemove: inv.status === 'open', eventCount: f.history.length,
    items: f.items.map(item => f.hidden ? { linkId: item.linkId, available: false } : item),
    history: (before ? f.history.slice(1) : f.history).map(e => f.hidden ? { id: e.id, action: e.action, investigationRevision: e.investigationRevision, available: false } : e),
    nextBefore: f.historyPaged && !before ? 2 : null });
  await page.route('**/v1/projects/7/investigations/*/cases**', async route => {
    const req = route.request(); const url = new URL(req.url()); const suffix = url.pathname.split('/cases')[1];
    const respond = json => route.fulfill({ json });
    if (req.method() === 'POST') {
      const body = req.postDataJSON(); const header = req.headers()['if-match']; f.writes.push({ body, header, suffix });
      if (f.seen.has(body.requestId)) { expect({ body, header, suffix }).toEqual(f.seen.get(body.requestId)); return respond({ revision: inv.revision, replayed: true }); }
      if (f.stale) { f.stale = false; inv.revision += 1; return route.fulfill({ status: 412, json: { message: 'Stale revision' } }); }
      expect(header).toBe(`"investigation-${inv.revision}"`); inv.revision += 1;
      const removing = suffix.endsWith('/remove'); const linkId = removing ? f.items[0].linkId : `55555555-5555-4555-8555-${String(inv.revision).padStart(12, '0')}`;
      const event = { id: `event-${inv.revision}`, linkId, action: removing ? 'removed' : 'linked', investigationRevision: inv.revision, available: true, case: row, actorName: 'Test reviewer', createdAt: '2026-10-16T12:00:00.000Z', reason: body.reason };
      f.history.unshift(event); f.items = removing ? [] : [{ linkId, available: true, case: row, actorName: 'Test reviewer', linkedAt: event.createdAt, reason: body.reason }];
      f.seen.set(body.requestId, { body, header, suffix });
      if (f.loseResponse) { f.loseResponse = false; return route.abort('failed'); }
      return respond({ revision: inv.revision, replayed: false });
    }
    if (suffix === '/candidates') {
      f.candidateCalls.push(url.search);
      const more = url.searchParams.has('cursor');
      return respond({ items: f.hidden ? [] : [{ ...row, instanceId: more ? 'uuid:next-source' : row.instanceId, linked: f.items.length > 0 }], nextCursor: f.paged && !more ? 'next-page' : null });
    }
    if (suffix) {
      if (f.hidden) return route.fulfill({ status: 404, json: { message: 'Unavailable' } });
      return respond({ linkId: f.items[0].linkId, case: row, decisions: [{ id: 'decision-1', outcome: 'needs-evidence', reasonCode: 'unclear', note: 'Check the household again.', reviewerName: 'Independent reviewer', createdAt: '2026-10-16T12:00:00.000Z' }], decisionsOmitted: 0,
        backchecks: f.instrumentBackchecks ?? [{ id: backcheckId, status: 'linked', question: 'Confirm household details.', responseXmlFormId: 'health', responseInstanceId: 'uuid:response', responseCurrent: false }], hiddenBackchecks: 1, backchecksOmitted: 0 });
    }
    return respond(snapshot(url.searchParams.get('before')));
  });
  await page.reload();
  await page.getByRole('button', { name: 'Village review', exact: true }).click();
  const region = page.getByRole('region', { name: 'Related review cases' });
  await expect(region).toContainText('No review case is linked.');
  const link = async () => {
    await region.getByRole('button', { name: 'Search readable cases', exact: true }).click();
    await region.getByLabel('Case to link').selectOption(caseId);
    await region.getByLabel('Reason for linking', { exact: true }).fill('Related household evidence.');
    await region.getByRole('button', { name: 'Link review case', exact: true }).click();
  };
  return { f, inv, region, errors, state, link };
};

test('case links retry a lost response exactly, inspect live decisions and backchecks, remove and relink', async ({ page }) => {
  const { f, region, link, state, errors } = await setupCaseLinks(page);
  f.loseResponse = true; await link();
  await expect(region.getByRole('alert')).toContainText('could not be confirmed');
  await expect(region.getByLabel('Reason for linking', { exact: true })).toBeDisabled();
  await region.getByRole('button', { name: 'Retry same case link', exact: true }).click();
  await expect(region.locator('.linked-cases > li')).toHaveCount(1);
  expect(f.writes[1]).toEqual(f.writes[0]); expect(f.history).toHaveLength(1);
  const oldLink = f.items[0].linkId;
  await region.getByRole('button', { name: 'Inspect linked case' }).click();
  await expect(region).toContainText('Check the household again.');
  await expect(region).toContainText('1 backchecks withheld');
  await expect(region.getByRole('link', { name: 'Open source submission' })).toHaveAttribute('href', '/projects/7/forms/health/submissions/uuid%3Asource');
  await region.getByRole('button', { name: 'Compare answers', exact: true }).click();
  await expect(region.getByRole('region', { name: 'Back-check answer comparison' })).toContainText('Changed: 1');
  expect(state.comparisonRequests).toBe(1);
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true);
  await region.getByRole('button', { name: 'Remove this case link' }).click();
  await region.getByLabel('Reason for removing this link').fill('Investigation now has sufficient context.');
  await region.getByRole('button', { name: 'Confirm link removal' }).click();
  await expect(region).toContainText('No review case is linked.');
  await link(); await expect(region.locator('.linked-cases > li')).toHaveCount(1);
  expect(f.items[0].linkId).not.toBe(oldLink); expect(f.history.map(e => e.action)).toEqual(['linked', 'removed', 'linked']);
  await region.locator('summary').click();
  await expect(region.locator('.case-link-history li')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('case links withhold revoked sources and clear inspection before allowing opaque removal', async ({ page }) => {
  const { f, region, link, errors } = await setupCaseLinks(page); await link();
  await region.getByRole('button', { name: 'Inspect linked case' }).click();
  await expect(region).toContainText('Independent reviewer'); f.hidden = true;
  await region.getByRole('button', { name: 'Inspect linked case' }).click();
  await expect(region.getByRole('alert')).toContainText('could not be opened');
  await expect(region.locator('.case-inspection')).toHaveCount(0);
  await region.getByRole('button', { name: 'Refresh linked cases' }).click();
  await expect(region).toContainText('Linked case unavailable.');
  await region.locator('summary').click();
  await expect(region).not.toContainText('uuid:source'); await expect(region).not.toContainText('Related household evidence.');
  await expect(region).not.toContainText('Test reviewer');
  await region.getByRole('button', { name: 'Remove this case link' }).click();
  await region.getByLabel('Reason for removing this link').fill('Remove inaccessible association.');
  await region.getByRole('button', { name: 'Confirm link removal' }).click();
  await expect(region).toContainText('No review case is linked.'); expect(f.history).toHaveLength(2); expect(errors).toEqual([]);
});

test('case links paginate candidates and history and refresh stale writes before a new request', async ({ page }) => {
  const { f, inv, region, link, errors } = await setupCaseLinks(page); f.paged = true;
  await region.getByRole('button', { name: 'Search readable cases' }).click();
  await region.getByLabel('Find review cases').fill('changed query');
  await expect(region.getByRole('button', { name: 'Next candidate page' })).toBeDisabled();
  await region.getByLabel('Find review cases').fill('');
  await region.getByRole('button', { name: 'Next candidate page' }).click();
  await expect(region.getByLabel('Case to link')).toContainText('uuid:next-source'); expect(f.candidateCalls.at(-1)).toContain('cursor=next-page');
  f.stale = true; await link();
  await expect(region.getByRole('alert')).toContainText('Refresh linked cases');
  const rejected = f.writes[0]; await region.getByRole('button', { name: 'Refresh linked cases' }).click();
  await link(); await expect(region.locator('.linked-cases > li')).toHaveCount(1);
  expect(f.writes[1].body.requestId).not.toBe(rejected.body.requestId); expect(f.writes[1].header).toBe('"investigation-2"');
  f.history.push({ ...f.history[0], id: 'earlier-event', reason: 'Earlier association reason.' }); f.historyPaged = true;
  await region.getByRole('button', { name: 'Refresh linked cases' }).click(); await region.locator('summary').click();
  await region.getByRole('button', { name: 'Load earlier case link history' }).click();
  await expect(region.locator('.case-link-history li')).toHaveCount(1); await expect(region.locator('.case-link-history')).toContainText('Earlier association reason.');
  inv.status = 'closed'; await region.getByRole('button', { name: 'Refresh linked cases' }).click();
  await expect(region.getByRole('button', { name: 'Search readable cases' })).toHaveCount(0);
  await expect(region.getByRole('button', { name: 'Remove this case link' })).toHaveCount(0);
  await expect(region.getByRole('button', { name: 'Inspect linked case' })).toBeVisible(); expect(errors).toEqual([]);
});


const setupInstrument = async page => {
  const context = await setupCaseLinks(page); const { f, region, link, inv } = context;
  const fixture = { canRequest: true, items: [{ findingId: 11, ruleVersion: 2, label: 'Similar answers', question: 'Collect the key survey answers independently without showing the earlier answers.' },
    { findingId: 12, ruleVersion: 1, label: 'Visit location', question: 'Confirm where the visit took place and record legitimate reasons for an uncertain location.' }],
  caseRevision: 4, writes: [], seen: new Map(), lostResponse: false, stale: false, unavailable: false, denyWrite: false, delay: null };
  await page.route('**/v1/projects/7/investigations/*/cases/*/instrument**', async route => {
    if (route.request().method() === 'GET') {
      if (fixture.delay) await fixture.delay;
      if (fixture.unavailable) return route.fulfill({ status: 404, json: { message: 'Unavailable' } });
      return route.fulfill({ json: { templateVersion: 'investigation-backcheck@1', investigationRevision: inv.revision, caseRevision: fixture.caseRevision, items: fixture.items, omitted: 0, canGenerateForm: fixture.canGenerateForm ?? false, canRequest: fixture.canRequest } });
    }
    const body = route.request().postDataJSON(); const header = route.request().headers()['if-match']; fixture.writes.push({ body, header });
    if (fixture.denyWrite) return route.fulfill({ status: 404, json: { message: 'Source or response form unavailable' } });
    if (fixture.seen.has(body.requestId)) { expect({ body, header }).toEqual(fixture.seen.get(body.requestId)); return route.fulfill({ status: 201, json: { id: backcheckId, replayed: true } }); }
    if (fixture.stale) { fixture.stale = false; fixture.caseRevision += 1; return route.fulfill({ status: 412, json: { message: 'Changed' } }); }
    expect(header).toBe(`"review-case-${fixture.caseRevision}"`); expect(body.investigationRevision).toBe(inv.revision);
    fixture.seen.set(body.requestId, { body, header }); fixture.caseRevision += 1; fixture.canRequest = false;
    f.instrumentBackchecks = [{ id: backcheckId, status: 'requested', responseXmlFormId: body.responseXmlFormId, question: body.question }];
    if (fixture.lostResponse) { fixture.lostResponse = false; return route.abort('failed'); }
    return route.fulfill({ status: 201, json: { id: backcheckId, replayed: false } });
  });
  await page.route('**/v1/field-data/review-queue/*/backcheck-forms', route => route.fulfill({ json: [
    { id: 1, xmlFormId: 'health', name: 'Original', assignees: [{ id: 41, name: 'Original collector', original: true, pending: 0 }, { id: 42, name: 'Independent collector', original: false, suggested: true, pending: 2 }] },
    { id: 2, xmlFormId: 'verification', name: 'Verification', assignees: [{ id: 43, name: 'Replacement collector', original: false, suggested: true, pending: 0 }] }
  ] }));
  await link(); await region.getByRole('button', { name: 'Inspect linked case' }).click();
  const instrument = region.getByRole('region', { name: 'Targeted backcheck instrument' });
  const prepare = async () => {
    await instrument.getByRole('button', { name: /Prepare targeted backcheck|Refresh instrument/ }).click();
    await instrument.getByLabel('Similar answers', { exact: false }).check();
    await instrument.getByRole('button', { name: 'Draft verification questions' }).click();
    await instrument.getByLabel('Response form', { exact: true }).selectOption('health');
  };
  return { ...context, fixture, instrument, prepare };
};

test('targeted instrument drafts neutral questions, resets collectors for the response form and safely retries a lost request', async ({ page }) => {
  const { fixture, instrument, prepare, region, errors } = await setupInstrument(page); await prepare();
  await expect(instrument.getByLabel('Questions for the independent visit')).toHaveValue(/without showing the earlier answers/);
  await expect(instrument.getByLabel('Independent collector')).toHaveValue('42');
  await expect(instrument.getByRole('option', { name: /original collector unavailable/ })).toHaveJSProperty('disabled', true);
  await instrument.getByLabel('Response form', { exact: true }).selectOption('verification');
  await expect(instrument.getByLabel('Independent collector')).toHaveValue('43');
  await instrument.getByLabel('Visit location', { exact: false }).check();
  await expect(instrument.getByRole('button', { name: 'Request targeted backcheck' })).toBeDisabled();
  await instrument.getByRole('button', { name: 'Draft verification questions' }).click();
  await instrument.getByLabel('Questions for the independent visit').fill('Confirm the household independently; allow corrections and uncertainty.');
  await instrument.getByLabel('Visit due date (optional)').fill('2026-11-01');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true);
  fixture.lostResponse = true; await instrument.getByRole('button', { name: 'Request targeted backcheck' }).click();
  await expect(instrument.getByRole('alert')).toContainText('could not be confirmed');
  await expect(instrument.getByLabel('Questions for the independent visit')).toBeDisabled();
  await instrument.getByRole('button', { name: 'Retry same backcheck request' }).click();
  await expect(region).toContainText('Confirm the household independently; allow corrections and uncertainty.');
  expect(fixture.writes[1]).toEqual(fixture.writes[0]); expect(fixture.seen.size).toBe(1);
  expect(fixture.writes[0]).toMatchObject({ header: '"review-case-4"', body: { findingIds: [11,12], responseXmlFormId: 'verification', assignedTo: 43, dueAt: '2026-11-01T23:59:59Z' } });
  expect(errors).toEqual([]);
});

test('same-form peer targeting labels the selected side and dispatches neutral questions without peer identifiers', async ({ page }) => {
  const { fixture, instrument, prepare, region, errors } = await setupInstrument(page);
  fixture.items[0].targetSide = 'peer';
  await prepare();
  await expect(instrument.getByLabel('Similar answers', { exact: false }).locator('..')).toContainText('Peer record');
  await expect(instrument).toContainText('eligible peer');
  const question = await instrument.getByLabel('Questions for the independent visit').inputValue();
  expect(question).toContain('without showing the earlier answers');
  await instrument.getByRole('button', { name: 'Request targeted backcheck' }).click();
  await expect(region).toContainText(question);
  expect(fixture.writes[0].body.findingIds).toEqual([11]);
  expect(fixture.writes[0].body).not.toHaveProperty('targetSide');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true); expect(errors).toEqual([]);
});

test('cross-form peer targeting identifies the scope without revealing the primary form or respondent', async ({ page }) => {
  const { fixture, instrument, prepare, region, errors } = await setupInstrument(page);
  fixture.items[0].targetSide = 'peer'; fixture.items[0].targetScope = 'cross-form';
  await prepare();
  await expect(instrument.getByLabel('Similar answers', { exact: false }).locator('..')).toContainText('Cross-form peer record');
  await expect(instrument).toContainText('another readable form');
  await instrument.getByRole('button', { name: 'Request targeted backcheck' }).click();
  await expect(region).toContainText('without showing the earlier answers');
  expect(fixture.writes[0].body.findingIds).toEqual([11]); expect(fixture.writes[0].body).not.toHaveProperty('primaryFormId');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true); expect(errors).toEqual([]);
});

test('targeted instrument refreshes stale state and creates a fresh identity before another request', async ({ page }) => {
  const { fixture, instrument, prepare, region, errors } = await setupInstrument(page); await prepare(); fixture.stale = true;
  await instrument.getByRole('button', { name: 'Request targeted backcheck' }).click();
  await expect(instrument.getByRole('alert')).toContainText('Refresh the instrument');
  await prepare(); await instrument.getByRole('button', { name: 'Request targeted backcheck' }).click();
  await expect(region.locator('.linked-cases')).toContainText('requested');
  expect(fixture.writes[1].body.requestId).not.toBe(fixture.writes[0].body.requestId); expect(fixture.writes[1].header).toBe('"review-case-5"');
  await instrument.getByRole('button', { name: 'Prepare targeted backcheck' }).click();
  await expect(instrument).toContainText('no pending backcheck'); await expect(instrument.getByRole('button', { name: 'Request targeted backcheck' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('targeted instrument clears unavailable and delayed private drafts when linked source inspection is refreshed', async ({ page }) => {
  const { fixture, instrument, prepare, region, errors } = await setupInstrument(page); await prepare(); fixture.unavailable = true;
  await instrument.getByRole('button', { name: 'Refresh instrument' }).click();
  await expect(region.getByRole('alert')).toContainText('Instrument access changed'); await expect(region.locator('.case-inspection')).toHaveCount(0);
  fixture.unavailable = false;
  await region.getByRole('button', { name: 'Refresh linked cases' }).click();
  await region.getByRole('button', { name: 'Inspect linked case' }).click();
  let release; fixture.delay = new Promise(resolve => { release = resolve; });
  await instrument.getByRole('button', { name: 'Prepare targeted backcheck' }).click();
  await region.getByRole('button', { name: 'Refresh linked cases' }).click(); release();
  await expect(region.locator('.case-inspection')).toHaveCount(0);
  await expect(region.getByRole('region', { name: 'Targeted backcheck instrument' })).toHaveCount(0);
  expect(errors).toEqual([]);
});


test('targeted instrument clears cached inspection after a request loses source or response-form access', async ({ page }) => {
  const { fixture, instrument, prepare, region, errors } = await setupInstrument(page); await prepare(); fixture.denyWrite = true;
  await instrument.getByRole('button', { name: 'Request targeted backcheck' }).click();
  await expect(region.getByRole('alert')).toContainText('Instrument access changed');
  await expect(region.locator('.case-inspection')).toHaveCount(0);
  await expect(region).not.toContainText('uuid:source'); await expect(region).not.toContainText('Related household evidence.');
  expect(fixture.seen.size).toBe(0); expect(errors).toEqual([]);
});

const setupGeneratedResponseForm = async page => {
  const context = await setupInstrument(page); const { fixture, prepare } = context; fixture.canGenerateForm = true;
  const generation = { status: 200, input: null, validated: null, saved: null, created: 0, valid: true };
  const definition = { schemaVersion: 2, title: 'Independent verification', formId: 'verification_generated', lists: { yes_no: [{ name: 'yes', label: 'Yes' }, { name: 'no', label: 'No' }] }, questions: [
    { id: 'visit_consent', name: 'visit_consent', type: 'select_one', label: 'Does the respondent agree to this visit?', listName: 'yes_no', required: true },
    { id: 'verification_1', name: 'verification_1', type: 'text', label: 'Record independent answers and legitimate explanations.', relevant: "${visit_consent} = 'yes'" },
    { id: 'visit_notes', name: 'visit_notes', type: 'text', label: 'Corrections or uncertainty', relevant: "${visit_consent} = 'yes'" }
  ] };
  await page.route('**/v1/projects/7/investigations/*/cases/*/instrument/form-definition', async route => {
    generation.input = route.request().postDataJSON();
    await route.fulfill({ status: generation.status, json: generation.status === 200 ? { templateVersion: 'investigation-backcheck@1', definition } : { message: 'Changed or unavailable' } });
  });
  await page.route('**/v1/field-data/form-builder/question-types', route => route.fulfill({ json: [{ name: 'text', needsChoices: false }, { name: 'note', needsChoices: false }, { name: 'select_one', needsChoices: true }] }));
  await page.route('**/v1/projects/7/form-builder/validate', route => { generation.validated = route.request().postDataJSON(); return route.fulfill({ json: { valid: generation.valid, diagnostics: generation.valid ? [] : [{ questionId: 'verification_1', path: '/verification_1', message: 'Review this question before creating the draft.' }] } }); });
  await page.route('**/v1/projects/7/form-builder/xlsform', route => route.fulfill({ body: Buffer.from('Browser XLSForm fixture; real compiler tested in API suite.'), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  await page.route('**/v1/projects/7/forms?*', route => {
    expect(route.request().method()).toBe('POST'); expect(new URL(route.request().url()).searchParams.has('publish')).toBe(false); generation.created += 1;
    return route.fulfill({ json: { xmlFormId: definition.formId, name: 'Reviewed verification', publishedAt: null } });
  });
  await page.route('**/v1/projects/7/forms/verification_generated/builder-definition', route => { generation.saved = route.request().postDataJSON(); return route.fulfill({ json: { success: true } }); });
  await prepare();
  return { ...context, generation };
};

test('generated response form opens an editable builder, preserves saved work and creates a draft without publishing', async ({ page }) => {
  const { instrument, generation, errors } = await setupGeneratedResponseForm(page);
  await page.evaluate(() => globalThis.sessionStorage.setItem('field-data:builder:v2:1:7', 'existing unsaved builder work'));
  await instrument.getByRole('button', { name: 'Generate response-form draft', exact: true }).click();
  const review = instrument.getByRole('region', { name: 'Generated response-form review' });
  await expect(review.getByLabel('Form title', { exact: true })).toHaveValue('Independent verification');
  expect(generation.input).toMatchObject({ caseRevision: 4, findingIds: [11], templateVersion: 'investigation-backcheck@1' });
  await review.getByLabel('Form title', { exact: true }).fill('Reviewed verification');
  await review.locator('#builder-question-verification_1').getByLabel('Label', { exact: true }).fill('Ask for an independent account and record uncertainty.');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true);
  expect(await page.evaluate(() => globalThis.sessionStorage.getItem('field-data:builder:v2:1:7'))).toBe('existing unsaved builder work');
  await review.getByRole('button', { name: 'Create Form', exact: true }).click();
  await expect(instrument.getByRole('link', { name: 'Review and publish response-form draft' })).toHaveAttribute('href', '/projects/7/forms/verification_generated/draft');
  expect(generation.created).toBe(1); expect(generation.saved.title).toBe('Reviewed verification');
  expect(generation.saved.questions.find(q => q.name === 'verification_1').label).toBe('Ask for an independent account and record uncertainty.');
  expect(await page.evaluate(() => globalThis.sessionStorage.getItem('field-data:builder:v2:1:7'))).toBe('existing unsaved builder work'); expect(errors).toEqual([]);
});

test('generated response form keeps compiler diagnostics reviewable and clears stale or denied generation', async ({ page }) => {
  const { instrument, generation, region, errors } = await setupGeneratedResponseForm(page); generation.status = 412;
  await instrument.getByRole('button', { name: 'Generate response-form draft', exact: true }).click();
  await expect(instrument.getByRole('alert')).toContainText('Refresh the instrument');
  await expect(instrument.getByRole('region', { name: 'Generated response-form review' })).toHaveCount(0);
  generation.status = 200; await instrument.getByRole('button', { name: 'Generate response-form draft', exact: true }).click();
  generation.valid = false;
  await instrument.getByRole('button', { name: 'Create Form', exact: true }).click();
  await expect(instrument.getByRole('region', { name: 'Compiler diagnostics' })).toContainText('Review this question before creating the draft.'); expect(generation.created).toBe(0);
  await instrument.getByRole('button', { name: 'Refresh instrument', exact: true }).click();
  await expect(instrument.getByRole('region', { name: 'Generated response-form review' })).toHaveCount(0);
  await instrument.getByLabel('Similar answers', { exact: false }).check(); generation.status = 404;
  await instrument.getByRole('button', { name: 'Generate response-form draft', exact: true }).click();
  await expect(region.getByRole('alert')).toContainText('Instrument access changed'); await expect(region.locator('.case-inspection')).toHaveCount(0);
  expect(errors).toEqual([]);
});

const setupKnowledge = async (page, canManage = true) => {
  const context = await setup(page, { manageProject: canManage });
  const source = { claimVersionId: versionId, xmlFormId: 'health', instanceId: 'uuid:one', url: `/v1/field-data/claim-versions/${versionId}` };
  const fact = value => ({ id: `observation-${value}`, value, state: 'known', validFrom: '2026-10-01T00:00:00Z', recordedAt: '2026-10-02T00:00:00Z', integrityStatus: 'verified', freshness: { status: 'fresh' }, source });
  const asset = { id: '55555555-5555-4555-8555-555555555555', name: 'Kissy pump', externalId: 'KP-1', assetType: 'pump', xmlFormId: 'health', facts: { condition: fact('broken'), location: fact('8.4 -13.2 0 10'), T: fact('1'), Y: fact('14'), C: fact('north') } };
  const state = { definitions: [], events: [], writes: [], requests: [], seen: new Map(), lostSave: false, denied: false, stale: false, canManage, asset, source };
  await page.route('**/v1/projects/7/knowledge**', async route => {
    const path = new URL(route.request().url()).pathname; const body = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
    state.requests.push({ path, body });
    if (state.denied) return route.fulfill({ status: 404, json: { message: 'Source access unavailable' } });
    if (path.endsWith('/knowledge')) return route.fulfill({ json: { method: 'knowledge-workspace@1', availablePredicates: ['condition', 'location', 'T', 'Y', 'C'], visibleAssets: 1, assets: [asset, { ...asset, id: '99999999-9999-4999-8999-999999999999', name: 'Second pump', externalId: 'KP-2' }], withheldAssets: 0, truncated: false, definitions: state.definitions, canManage: state.canManage } });
    if (path.endsWith('/history')) return route.fulfill({ json: { items: [...state.events].reverse(), nextBefore: null } });
    if (path.includes('/definitions/')) {
      const id = path.split('/').at(-1); state.writes.push({ id, body });
      const prior = state.seen.get(body.requestId); if (prior) { expect(body).toEqual(prior.body); return route.fulfill({ json: { ...prior.saved, replayed: true } }); }
      if (state.stale) { state.stale = false; return route.fulfill({ status: 412, json: { message: 'Definition changed' } }); }
      const saved = { id, title: body.title, definition: body.definition, revision: body.expectedRevision + 1, archived: body.archived };
      state.definitions = [...state.definitions.filter(item => item.id !== id), saved]; state.events.push({ revision: saved.revision, actorId: 1, reason: body.reason, snapshot: saved, createdAt: '2026-10-25T01:00:00Z' }); state.seen.set(body.requestId, { body, saved });
      if (state.lostSave) { state.lostSave = false; return route.abort('failed'); }
      return route.fulfill({ json: { ...saved, replayed: false } });
    }
    if (path.endsWith('/retrieval')) return route.fulfill({ json: { method: body.mode === 'semantic' ? 'request-local-latent-semantic@1' : 'literal-corpus@1', corpusDocuments: 12, latentDimensions: body.mode === 'semantic' ? 3 : 0, matched: 1, q: body.q, knownAt: '2026-10-25T01:00:00Z', queryTermsOutsideCorpus: [], limitations: 'Corpus association, not a confidence score. No external model is used.', corpus: { offset: body.offset ?? 0, sources: 100, totalSources: 200, nextOffset: body.offset ? null : 100, fieldsPerSource: 30, repeatValuesPerField: 8, documentLimit: 768, sourceXmlByteLimit: 262144 }, results: [{ id: 'answer-one', kind: 'answer', excerpt: 'Water access and pump repair recorded independently.', semanticCosine: body.mode === 'semantic' ? 0.81 : null, literalMatch: body.mode !== 'semantic', integrityStatus: 'verified', source: { ...source, path: '/household/member/water', repeatIndex: 2 } }] } });
    if (path.endsWith('/evaluate')) {
      const saved = state.definitions.find(item => item.id === body.definitionId); const definition = body.definition ?? saved.definition;
      const snapshot = { method: 'knowledge-snapshot@1', at: body.at ?? '2026-10-25T01:00:00Z', knownAt: body.knownAt ?? '2026-10-25T01:00:00Z', rebuiltAt: new Date().toISOString(), assets: [asset], withheldAssets: 0, truncated: false };
      let evaluation;
      if (definition.kind === 'geography') evaluation = { method: 'cited-asset-geography@1', type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-13.2, 8.4] }, properties: { assetId: asset.id, xmlFormId: 'health', name: asset.name, area: definition.areas[0]?.value ?? 'No areas supplied', reportedAccuracyM: 10, boundaryUncertain: true, accuracyKnown: true, source } }], areas: definition.areas, counts: { [definition.areas[0]?.value ?? 'No areas supplied']: 1 }, unavailable: [] };
      else if (definition.kind === 'decision') evaluation = { method: 'cited-decision-projection@1', rows: [{ assetId: asset.id, name: asset.name, status: 'review-action', priority: 1, matched: [{ ...definition.rules[0], source }], unavailable: [] }] };
      else { const approved = Object.values(definition.assumptions).every(Boolean); evaluation = { method: 'declared-backdoor-stratified-ate@1', estimate: approved ? { effect: 4, conditional95: [1, 7] } : null, eligible: 8, sharedOutcomeSourceGroups: 0, excluded: { unavailable: 1, invalidValue: 0, timing: 0 }, graph: { openBackdoorPaths: [] }, withheldReasons: approved ? [] : ['Required identification assumptions have not all been declared.'], targetPopulation: 'Complete visible assets only.', limitations: 'Conditional on unverified assumptions; not proof of causality.', strata: [{ values: ['north'], treated: 4, control: 4, difference: 4 }] }; }
      return route.fulfill({ json: { method: 'knowledge-evaluation@1', definition, definitionSource: saved ?? null, snapshot, evaluation } });
    }
    return route.fulfill({ status: 404, json: { message: 'Unknown fixture route' } });
  });
  const panel = page.getByRole('region', { name: 'Knowledge workspace', exact: true });
  await panel.getByRole('button', { name: 'Open Knowledge workspace', exact: true }).click();
  return { ...context, knowledge: state, panel };
};

test('Knowledge maps import named areas, retain points when optional tiles fail and export cited snapshots on mobile', async ({ page }) => {
  const { panel, knowledge, errors } = await setupKnowledge(page);
  const area = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'Kissy area' }, geometry: { type: 'Polygon', coordinates: [[[-14, 8], [-13, 8], [-13, 9], [-14, 9], [-14, 8]]] } }] };
  await panel.getByLabel('Import named area GeoJSON').setInputFiles({ name: 'areas.geojson', mimeType: 'application/geo+json', buffer: Buffer.from(JSON.stringify(area)) });
  await expect(panel.getByLabel('Area 1 name')).toHaveValue('Kissy area');
  await panel.getByRole('button', { name: 'Rebuild cited evaluation' }).click();
  const map = panel.getByRole('region', { name: 'Cited asset map' }); await expect(map).toContainText('Kissy area: 1 assets.');
  await map.getByRole('button', { name: 'Next asset' }).click(); await expect(map).toContainText('Selected: Kissy pump'); await expect(map).toContainText('boundary uncertain');
  await page.route('https://tile.openstreetmap.org/**', route => route.abort('failed'));
  await map.getByLabel('Load OpenStreetMap background (external tile requests)').click();
  await expect(map).toContainText('Background tiles unavailable'); await expect(map.locator('.leaflet-interactive').first()).toBeVisible();
  const download = page.waitForEvent('download'); await panel.getByRole('button', { name: 'Download cited asset GeoJSON' }).click();
  const fs = await import('node:fs/promises'); const exported = JSON.parse(await fs.readFile(await (await download).path(), 'utf8'));
  expect(exported.features[0].properties.source.claimVersionId).toBe(versionId);
  expect(knowledge.requests.find(item => item.path.endsWith('/evaluate')).body.definition.areas[0].value).toBe('Kissy area');
  await page.setViewportSize({ width: 320, height: 800 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true); expect(errors).toEqual([]);
});

test('Knowledge decision definitions retry exact lost saves, retain revision history and rebuild pinned source actions', async ({ page }) => {
  const { panel, knowledge, errors } = await setupKnowledge(page);
  await panel.getByRole('button', { name: 'Decision projections', exact: true }).click();
  await panel.getByLabel('Definition title').fill('Repair review'); await panel.getByLabel('Reason for this definition revision').fill('Review the condition and source before deciding a repair.');
  await panel.getByLabel('I intend to share this specification with project readers.').check(); knowledge.lostSave = true;
  await panel.getByRole('button', { name: 'Save shared definition', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('could not be confirmed'); await expect(panel.getByLabel('Rule 1 fact', { exact: true })).toBeDisabled();
  await panel.getByRole('button', { name: 'Retry same definition save' }).click();
  await expect(panel).toContainText('Loaded revision 1'); expect(knowledge.writes[1]).toEqual(knowledge.writes[0]); expect(knowledge.seen.size).toBe(1);
  await panel.getByRole('button', { name: 'Rebuild cited evaluation' }).click(); await expect(panel.getByRole('region', { name: 'Decision projection table' })).toContainText('Inspect evidence');
  expect(knowledge.requests.filter(item => item.path.endsWith('/evaluate')).at(-1).body.definitionId).toBe(knowledge.definitions[0].id);
  await panel.getByRole('button', { name: 'Inspect definition history' }).click(); await expect(panel).toContainText('Revision 1 ·');
  await panel.getByLabel('Rule 1 value', { exact: true }).fill('damaged'); await expect(panel.getByRole('region', { name: 'Decision projection table' })).toHaveCount(0);
  await panel.getByLabel('Reason for this definition revision').fill('Update the explicit condition code.'); await panel.getByLabel('I intend to share this specification with project readers.').check();
  await panel.getByRole('button', { name: 'Save definition revision', exact: true }).click(); await expect(panel).toContainText('Loaded revision 2');
  await panel.getByRole('button', { name: 'Inspect definition history' }).click(); await expect(panel.getByRole('button', { name: 'Load revision as draft' })).toHaveCount(2);
  expect(knowledge.definitions[0].definition.rules[0].value).toBe('damaged'); expect(errors).toEqual([]);
});

test('Knowledge causal contracts require explicit assumptions and expose withholding and overlap diagnostics', async ({ page }) => {
  const { panel, knowledge, errors } = await setupKnowledge(page);
  await panel.getByRole('button', { name: 'Causal contracts', exact: true }).click();
  await panel.getByLabel('Treatment fact', { exact: true }).fill('T'); await panel.getByLabel('Outcome fact', { exact: true }).fill('Y');
  await panel.getByLabel('Adjustment facts (comma separated, up to five)').fill('C');
  await panel.getByRole('button', { name: 'Propose confounder arrows for review' }).click();
  await panel.getByLabel('Assumption rationale').fill('Measured baseline categories are declared sufficient; timing and independent-unit assumptions require substantive review.');
  await panel.getByRole('button', { name: 'Rebuild cited evaluation' }).click(); await expect(panel).toContainText('Causal estimate withheld');
  const group = panel.getByRole('group', { name: 'Declared causal contract' }); const checks = group.locator('input[type="checkbox"]'); expect(await checks.count()).toBe(6);
  for (let i = 0; i < await checks.count(); i += 1) await checks.nth(i).check();
  await panel.getByRole('button', { name: 'Rebuild cited evaluation' }).click(); await expect(panel).toContainText('Conditional adjusted ATE: 4.0000');
  await expect(panel).toContainText('Conditional on unverified assumptions'); await expect(panel.getByRole('region', { name: 'Causal overlap diagnostics' })).toContainText('north');
  const body = knowledge.requests.filter(item => item.path.endsWith('/evaluate')).at(-1).body;
  expect(body.definition.edges).toEqual([['T', 'Y'], ['C', 'T'], ['C', 'Y']]);
  await checks.first().uncheck(); await expect(panel).not.toContainText('Conditional adjusted ATE');
  await panel.getByRole('button', { name: 'Rebuild cited evaluation' }).click(); await expect(panel).toContainText('Causal estimate withheld'); expect(errors).toEqual([]);
});

test('Knowledge retrieval preserves corpus cutoffs, displays repeat citations and clears data after access loss', async ({ page }) => {
  const { panel, knowledge, errors } = await setupKnowledge(page, false);
  await panel.getByRole('button', { name: 'Answer and semantic retrieval', exact: true }).click();
  await panel.getByLabel('Knowledge query').fill('pump'); await panel.getByLabel('Retrieval method').selectOption('semantic');
  await panel.getByRole('button', { name: 'Search cited knowledge', exact: true }).click();
  await expect(panel).toContainText('latent semantic association'); await expect(panel).toContainText('repeat position 2'); await expect(panel).toContainText('(not confidence)');
  await panel.getByRole('button', { name: 'Search next corpus window', exact: true }).click();
  const searches = knowledge.requests.filter(item => item.path.endsWith('/retrieval')); expect(searches[1].body.offset).toBe(100); expect(searches[1].body.knownAt).toBe('2026-10-25T01:00:00Z');
  await expect(panel.getByRole('button', { name: 'Save shared definition', exact: true })).toHaveCount(0);
  knowledge.denied = true; await panel.getByRole('button', { name: 'Search cited knowledge', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('could not be completed'); await expect(panel).not.toContainText('Water access and pump repair');
  await expect(panel.getByRole('button', { name: 'Open Knowledge workspace', exact: true })).toBeVisible(); expect(errors).toEqual([]);
});

test('Knowledge perceptual comparison finds similar content despite different encodings and withholds flat imagery', async ({ page }) => {
  const { state, errors } = await setup(page);
  const pictures = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64; const context = canvas.getContext('2d');
    for (let y = 0; y < 64; y += 1) for (let x = 0; x < 64; x += 1) { context.fillStyle = `rgb(${(x * 7 + y * 3) % 256},${(x * 2 + y * 11) % 256},${(x * 13 + y * 5) % 256})`; context.fillRect(x, y, 1, 1); }
    const png = canvas.toDataURL('image/png'); const jpeg = canvas.toDataURL('image/jpeg', 0.95);
    context.fillStyle = '#fff'; context.fillRect(0, 0, 64, 64); const flat = canvas.toDataURL('image/png');
    return { png, jpeg, flat };
  });
  const a = { id: '55555555-5555-4555-8555-555555555555', name: 'Pump photo A', externalId: 'PA', assetType: 'pump', xmlFormId: 'health' };
  const b = { ...a, id: '99999999-9999-4999-8999-999999999999', name: 'Pump photo B', externalId: 'PB' }; state.duplicatePairs.push({ a, b, reasons: ['same-name'] }); let flat = false;
  const photo = url => { const bytes = Buffer.from(url.split(',')[1], 'base64'); return { name: url.startsWith('data:image/jpeg') ? 'view.jpg' : 'view.png', contentType: url.startsWith('data:image/jpeg') ? 'image/jpeg' : 'image/png', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') }; };
  await page.route('**/assets/*/photo-comparison/*?*', route => route.fulfill({ json: { method: 'asset-referenced-photo@1', checkedAt: '2026-10-25T01:00:00Z', predicate: 'photo', a: { status: 'usable', citation: { observationId: 'photo-a', sourceUrl: `/v1/field-data/claim-versions/${versionId}`, validFrom: '2026-10-01T00:00:00Z', recordedAt: '2026-10-02T00:00:00Z', freshness: 'fresh' }, photo: photo(pictures.png) }, b: { status: 'usable', citation: { observationId: 'photo-b', sourceUrl: `/v1/field-data/claim-versions/${versionId}`, validFrom: '2026-10-01T00:00:00Z', recordedAt: '2026-10-02T00:00:00Z', freshness: 'fresh' }, photo: photo(flat ? pictures.flat : pictures.jpeg) } } }));
  await page.reload(); const panel = page.getByRole('region', { name: 'Referenced asset photo comparison' });
  await panel.getByRole('button', { name: 'Compare referenced photos' }).click();
  await expect(panel).toContainText('different bytes'); await expect(panel).toContainText('similar-visual-content'); await expect(panel).toContainText('not an identity probability');
  flat = true; await panel.getByRole('button', { name: 'Compare referenced photos' }).click(); await expect(panel).toContainText('inconclusive'); await expect(panel).toContainText('too little visual variation');
  expect(errors).toEqual([]);
});


test('Knowledge image review selects arbitrary assets and withholds identity decisions when photos are missing', async ({ page }) => {
  const { panel, state, errors } = await setupKnowledge(page);
  await page.route('**/assets/*/photo-comparison/*?*', route => route.fulfill({ json: { method: 'asset-referenced-photo@1', checkedAt: '2026-10-25T01:00:00Z', predicate: 'photo', a: { status: 'missing' }, b: { status: 'missing' } } }));
  await panel.getByRole('button', { name: 'Image identity review', exact: true }).click();
  await expect(panel.getByLabel('Facts valid at')).toHaveCount(0);
  await panel.getByLabel(/^First asset/).selectOption('55555555-5555-4555-8555-555555555555');
  await panel.getByLabel(/^Second asset/).selectOption('99999999-9999-4999-8999-999999999999');
  await expect(panel.getByRole('button', { name: 'Open first asset passport' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Record distinct asset identities' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Compare referenced photos' }).click();
  await expect(panel.getByLabel('I reviewed both cited photos and their source context.')).toBeDisabled();
  expect(state.duplicateWrites).toHaveLength(0);
  const dataUrl = await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 32; canvas.height = 32; return canvas.toDataURL('image/png'); });
  const bytes = Buffer.from(dataUrl.split(',')[1], 'base64');
  const photo = { name: 'view.png', contentType: 'image/png', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') };
  const side = { status: 'usable', citation: { observationId: 'photo-one', sourceUrl: `/v1/field-data/claim-versions/${versionId}`, validFrom: '2026-10-01T00:00:00Z', recordedAt: '2026-10-02T00:00:00Z', freshness: 'fresh' }, photo };
  await page.route('**/assets/*/photo-comparison/*?*', route => route.fulfill({ json: { method: 'asset-referenced-photo@1', checkedAt: '2026-10-25T01:00:00Z', predicate: 'photo', a: side, b: side } }));
  await page.route('**/assets/duplicates/dismissals', route => { state.duplicateWrites.push(route.request().postDataJSON()); return route.fulfill({ status: 201, json: { id: 'distinct-one' } }); });
  await panel.getByRole('button', { name: 'Compare referenced photos' }).click();
  await expect(panel.getByLabel('I reviewed both cited photos and their source context.')).toBeEnabled();
  await panel.getByLabel('I reviewed both cited photos and their source context.').check();
  await panel.getByLabel('Reason these assets are distinct').fill('Reviewed source context identifies two separately registered pumps.');
  await panel.getByRole('button', { name: 'Record distinct asset identities' }).click();
  await expect(panel).toContainText('Distinct-asset decision recorded.');
  expect(state.duplicateWrites).toHaveLength(1);
  await expect(panel.getByRole('button', { name: 'Record distinct asset identities' })).toBeDisabled();
  await panel.getByLabel(/^Second asset/).selectOption('55555555-5555-4555-8555-555555555555');
  await expect(panel).toContainText('Choose two different assets.');
  await expect(panel.getByRole('button', { name: 'Compare referenced photos' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Knowledge stale definition saves recover through a fresh workspace without replaying the rejected revision', async ({ page }) => {
  const { panel, knowledge, errors } = await setupKnowledge(page);
  await panel.getByRole('button', { name: 'Decision projections', exact: true }).click();
  await panel.getByLabel('Definition title').fill('Repair review');
  await panel.getByLabel('Reason for this definition revision').fill('Review the source before any action.');
  await panel.getByLabel('I intend to share this specification with project readers.').check();
  knowledge.stale = true;
  await panel.getByRole('button', { name: 'Save shared definition', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('Refresh the workspace before saving another revision.');
  await expect(panel.getByRole('button', { name: 'Retry same definition save' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Refresh workspace and discard unsaved changes' }).click();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  expect(knowledge.writes).toHaveLength(1); expect(knowledge.definitions).toHaveLength(0); expect(errors).toEqual([]);
});

const setupWitnessDelegation = async page => {
  const context = await setup(page, { manageProject: true });
  const { generateKeyPairSync, sign, randomUUID } = await import('node:crypto');
  const authority = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); const publicKey = authority.publicKey.export({ format: 'jwk' });
  const keyId = createHash('sha256').update(authority.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
  const state = { history: [], active: [], writes: [], seen: new Map(), lost: false, tamper: false, denied: false, issuer: 'https://field.example.test' };
  const attest = details => { const bytes = Buffer.from(JSON.stringify({ ...details, purpose: `field-data.witness-${details.kind === 'grant' ? 'delegation' : 'delegation-revocation'}@1`, issuer: state.issuer })); return { algorithm: 'ES256', keyId, publicKey, payload: bytes.toString('base64url'), signature: sign('sha256', bytes, { key: authority.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') }; };
  await page.route('**/forms/health/witness-delegations**', async route => {
    if (state.denied) return route.fulfill({ status: 403, json: { message: 'Access lost' } });
    if (route.request().method() === 'GET') return route.fulfill({ json: { method: 'form-witness-delegations@1', signingAvailable: true, candidates: [{ id: 9, displayName: 'Visiting witness' }], candidatesTruncated: false, active: state.active, history: { items: state.history.map(item => state.tamper ? { ...item, reason: 'Tampered reason' } : item), nextBefore: null } } });
    const body = route.request().postDataJSON(); const revoke = new URL(route.request().url()).pathname.endsWith('/revoke'); state.writes.push(body);
    if (state.seen.has(body.requestId)) { const prior = state.seen.get(body.requestId); expect(body).toEqual(prior.body); return route.fulfill({ json: { item: prior.item, replayed: true } }); }
    const id = randomUUID(); const details = { id, sequence: state.history.length + 1, kind: revoke ? 'revoke' : 'grant', projectId: 7, formId: 11, xmlFormId: 'health', delegationId: revoke ? state.active[0].id : id, delegateId: 9, delegateName: 'Visiting witness', reason: body.reason, requestId: body.requestId, ...(revoke ? { revokedAt: new Date().toISOString(), revokedBy: 1 } : { grantedAt: new Date().toISOString(), grantedBy: 1, expiresAt: body.expiresAt }) };
    const item = { ...details, attestation: attest(details) }; state.history.unshift(item); state.active = revoke ? [] : [item]; state.seen.set(body.requestId, { body, item });
    if (state.lost) { state.lost = false; return route.abort('failed'); }
    return route.fulfill({ json: { item, replayed: false } });
  });
  const panel = page.getByRole('region', { name: 'Form witness delegation', exact: true });
  await panel.getByRole('button', { name: 'Open witness delegation', exact: true }).click();
  return { ...context, delegation: state, panel };
};
test('Witness delegation grants bounded form permission, retries lost acknowledgements and records revocation on mobile', async ({ page }) => {
  const { panel, delegation, errors } = await setupWitnessDelegation(page);
  delegation.issuer = 'http://localhost:8989';
  await page.setViewportSize({ width: 320, height: 780 });
  await panel.getByLabel('Reader account', { exact: true }).selectOption('9');
  await panel.getByLabel('Permission expires (UTC)').fill('2026-10-26T12:00');
  await panel.getByLabel('Reason for delegated witnessing').fill('Approved witness review for this form only.');
  await panel.getByLabel('I authorize this reader to witness challenged photos for this form until expiry or revocation.').check();
  delegation.lost = true; await panel.getByRole('button', { name: 'Grant witness permission', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('could not be confirmed');
  await panel.getByRole('button', { name: 'Retry exact delegation change' }).click();
  await expect(panel.getByRole('alert')).toHaveCount(0); expect(delegation.writes[0]).toEqual(delegation.writes[1]);
  await expect(panel).toContainText('Visiting witness');
  await panel.getByLabel('Reason to revoke Visiting witness').fill('The approved witness visit has ended.');
  await panel.getByRole('button', { name: 'Revoke permission for Visiting witness', exact: true }).click();
  await expect(panel).toContainText('No active delegated witnesses.'); await expect(panel).toContainText('Revoked');
  const download = page.waitForEvent('download'); await panel.getByRole('button', { name: 'Download signed permission event' }).first().click();
  expect((await download).suggestedFilename()).toContain('witness-permission-'); expect(delegation.seen.size).toBe(2);
  delegation.tamper = true; await panel.getByRole('button', { name: 'Refresh witness delegations' }).click();
  await expect(panel.getByRole('alert')).toContainText('could not be loaded or verified');
  await expect(panel.getByRole('button', { name: 'Download signed permission event' })).toHaveCount(0); expect(errors).toEqual([]);
});
test('Witness delegation hides unverifiable or access-revoked history and is absent for project readers', async ({ page }) => {
  const { panel, delegation, errors } = await setupWitnessDelegation(page);
  delegation.denied = true; await panel.getByRole('button', { name: 'Refresh witness delegations' }).click();
  await expect(panel.getByRole('alert')).toContainText('could not be loaded or verified');
  await expect(panel.getByLabel('Reader account', { exact: true })).toHaveCount(0); expect(errors).toEqual([]);
  await setup(page); await expect(page.getByRole('region', { name: 'Form witness delegation', exact: true })).toHaveCount(0);
});

test('sensor key registry enrolls external keys with exact retries, signed history and permanent revocation', async ({ page }) => {
  const { errors } = await setup(page, { manageProject: true }); const { generateKeyPairSync, sign, randomUUID } = await import('node:crypto');
  const authority = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); const external = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); const publicKey = authority.publicKey.export({ format: 'jwk' });
  const keyId = createHash('sha256').update(authority.publicKey.export({ type: 'spki', format: 'der' })).digest('hex'); const deviceId = randomUUID(); const state = { devices: [], history: [], writes: [], seen: new Map(), lost: true, denied: false };
  const attest = (kind, data) => { const bytes = Buffer.from(JSON.stringify({ ...data, purpose: `field-data.sensor-${kind}@1`, issuer: 'https://field.example.test' })); return { algorithm: 'ES256', keyId, publicKey, payload: bytes.toString('base64url'), signature: sign('sha256', bytes, { key: authority.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') }; };
  await page.route('**/v1/projects/7/sensor-keys**', async route => {
    if (state.denied) return route.fulfill({ status: 403, json: { message: 'Access lost' } });
    if (route.request().method() === 'GET') return route.fulfill({ json: { method: 'sensor-key-registry@1', signingAvailable: true, revocationAvailable: true, devices: state.devices, history: { items: state.history, nextBefore: null } } });
    const body = route.request().postDataJSON(); state.writes.push(body); const previous = state.seen.get(body.requestId); if (previous) { expect(body).toEqual(previous.body); return route.fulfill({ json: { item: previous.item, replayed: true } }); }
    const revoke = new URL(route.request().url()).pathname.endsWith('/revoke');
    const details = revoke ? { projectId: 7, deviceId, keyHash: state.devices[0].keyHash, revokedBy: 1, revokedAt: new Date().toISOString(), reason: body.reason } : { projectId: 7, deviceId, publicKey: body.publicKey, keyHash: createHash('sha256').update(external.publicKey.export({ type: 'spki', format: 'der' })).digest('hex'), label: body.label, operatorLabel: body.operatorLabel, sensorKind: body.sensorKind, expiresAt: body.expiresAt, verificationNote: body.verificationNote, enrolledBy: 1, enrolledAt: new Date().toISOString() };
    const item = { id: revoke ? randomUUID() : deviceId, deviceId, kind: revoke ? 'revoke' : 'enroll', ...details, attestation: attest(revoke ? 'key-revocation' : 'enrollment', details) };
    state.history.unshift(item); state.devices = revoke ? [] : [item]; state.seen.set(body.requestId, { body, item });
    if (state.lost) { state.lost = false; return route.abort('failed'); } return route.fulfill({ json: { item, replayed: false } });
  });
  const panel = page.getByRole('region', { name: 'Sensor signing keys', exact: true }); await panel.getByRole('button', { name: 'Open sensor key registry', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 780 }); await panel.getByLabel('Sensor label', { exact: true }).fill('Range beacon'); await panel.getByLabel('External operator label').fill('Independent sensor operator');
  await panel.getByLabel('Public P-256 key JSON').fill(JSON.stringify(external.publicKey.export({ format: 'jwk' }))); await panel.getByLabel('Sensor key expires (UTC)').fill(new Date(Date.now() + 86400000).toISOString().slice(0,16));
  await panel.getByLabel('Provisioning and independence review note').fill('Checked the external operator provisioning record and reported independence.'); await panel.getByLabel('I checked the external public key, operator provenance and stated sensor type.').check();
  await panel.getByRole('button', { name: 'Enroll sensor signing key', exact: true }).click(); await expect(panel.getByRole('alert')).toContainText('could not be confirmed'); await panel.getByRole('button', { name: 'Retry exact sensor key change' }).click();
  await expect(panel.getByRole('alert')).toHaveCount(0); expect(state.writes[1]).toEqual(state.writes[0]);
  const download = page.waitForEvent('download'); await panel.getByRole('button', { name: 'Download signed enrollment' }).click(); expect((await download).suggestedFilename()).toContain('sensor-enrollment-');
  await panel.getByLabel('Revocation reason for Range beacon').fill('The external signing environment was compromised.'); await panel.getByRole('button', { name: 'Revoke sensor key Range beacon', exact: true }).click(); await expect(panel).toContainText('No active sensor keys.');
  state.denied = true; await panel.getByRole('button', { name: 'Refresh sensor key registry', exact: true }).click(); await expect(panel.getByRole('alert')).toContainText('could not be loaded or verified'); expect(errors).toEqual([]);
});
