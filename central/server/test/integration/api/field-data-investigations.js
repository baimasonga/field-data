// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
//
// Investigation records (F6): docs/field-intelligence/F6-investigations.md

require('should');
const assert = require('node:assert/strict');
const { sql } = require('slonik');
const { testService, testServiceFullTrx } = require('../setup');
const testData = require('../../data/xml');

const base = '/v1/projects/1/investigations';
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Findings on two forms of project 1 and one in another project.
const seed = async (service, { one }) => {
  const alice = await service.login('alice');
  await alice.post('/v1/projects/1/forms/simple/submissions').send(testData.instances.simple.one)
    .set('Content-Type', 'application/xml').expect(200);
  const flag = (projectId, xmlFormId, instanceId, title) => one(sql`INSERT INTO field_data_integrity_flags
      ("formId", rule, "ruleVersion", "instanceId", outcome, evidence)
    SELECT id, ${`manual-${title}`}, 1, ${instanceId}, 'inconclusive', ${JSON.stringify({ title })}::jsonb
    FROM forms WHERE "projectId" = ${projectId} AND "xmlFormId" = ${xmlFormId} RETURNING id`);
  const other = (await alice.post('/v1/projects').send({ name: 'Other' }).expect(200)).body;
  await alice.post(`/v1/projects/${other.id}/forms?publish=true`).send(testData.forms.simple).set('Content-Type', 'application/xml').expect(200);
  const f = {
    a: (await flag(1, 'simple', 'one', 'Same answers as two')).id,
    b: (await flag(1, 'simple', 'one', 'Shared phone number')).id,
    c: (await flag(1, 'withrepeat', 'rone', 'Identical location')).id,
    foreign: (await flag(other.id, 'simple', 'x', 'Elsewhere')).id
  };
  return { alice, f };
};

describe('api: investigation records (F6)', () => {
  it('filters the manager queue by assignee, state and overdue UTC date', testService(async (service, container) => {
    const { alice } = await seed(service, container);
    const aliceId = (await alice.get('/v1/users/current').expect(200)).body.id;
    const create = async (number, title) => (await alice.post(base).send({ requestId: uuid(number), title, findingIds: [] }).expect(201)).body;
    const late = await create(61, 'Late'); const future = await create(62, 'Future'); const unassigned = await create(63, 'Unassigned');
    const today = await create(64, 'Due today');
    const utcToday = await container.oneFirst(sql`SELECT to_char((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD')`);
    const assign = (inv, dueDate) => alice.post(`${base}/${inv.id}/assignment`).set('If-Match', '"investigation-1"')
      .send({ assignedTo: aliceId, dueDate, reason: 'Schedule review' }).expect(200);
    await assign(late, '2000-01-01'); await assign(future, '2099-01-01'); await assign(today, utcToday);
    const workload = await alice.get(`${base}/workload`).expect(200);
    assert.equal(workload.headers['cache-control'], 'private, no-store');
    assert.deepEqual(workload.body.total, { open: 4, overdue: 1 });
    assert.deepEqual(workload.body.unassigned, { open: 1, overdue: 0 });
    assert.deepEqual(workload.body.managers.find(person => person.id === aliceId), { id: aliceId, name: 'Alice', open: 3, overdue: 1 });
    const items = query => alice.get(base).query(query).expect(200).then(response => response.body);
    assert.deepEqual((await items({ overdue: 'true' })).map(row => row.id), [late.id]);
    assert.equal((await items({ overdue: 'true' }))[0].overdue, true);
    assert.deepEqual(new Set((await items({ assignee: 'me' })).map(row => row.id)), new Set([late.id, future.id, today.id]));
    assert.equal((await items({ assignee: 'me' })).find(row => row.id === today.id).overdue, false);
    assert.deepEqual((await items({ assignee: 'unassigned' })).map(row => row.id), [unassigned.id]);
    assert.deepEqual((await items({ assignee: String(aliceId), overdue: 'true', status: 'open' })).map(row => row.id), [late.id]);
    await alice.post(`${base}/${late.id}/close`).set('If-Match', '"investigation-2"').send({ disposition: 'data-error', conclusion: 'Resolved' }).expect(200);
    assert.deepEqual(await items({ overdue: 'true' }), []);
    assert.equal((await items({ status: 'closed' }))[0].overdue, false);
    assert.deepEqual((await alice.get(`${base}/workload`).expect(200)).body.total, { open: 3, overdue: 0 });
    for (const query of [{ overdue: 'yes' }, { assignee: '0' }, { assignee: '9999999999' }]) await alice.get(base).query(query).expect(400);
    const chelsea = await service.login('chelsea'); await chelsea.get(base).query({ overdue: 'true' }).expect(403);
  }));
  it('scopes attachment bytes and audit history to a case, with safe upload and removal retries', testService(async (service, container) => {
    const alice = await service.login('alice');
    const chelsea = await service.login('chelsea');
    const chelseaId = (await chelsea.get('/v1/users/current').expect(200)).body.id;
    const create = async id => (await alice.post(base).send({ requestId: uuid(id), title: `Evidence case ${id}` }).expect(201)).body;
    const record = await create(601);
    const other = await create(602);
    const casePath = `${base}/${record.id}`;
    const root = `${casePath}/attachments`;
    const path = `${root}/${uuid(603)}`;
    const name = 'Field résumé.pdf';
    const bytes = Buffer.from([37, 80, 68, 70, 0, 255, 19]);
    const put = (client, url, body = bytes, filename = name) => client.put(url).set('Content-Type', 'application/octet-stream')
      .set('X-Attachment-Name', encodeURIComponent(filename)).send(body);
    await put(chelsea, path).expect(403);
    await put(alice, path, bytes, '../private.pdf').expect(400);
    await put(alice, path, Buffer.alloc(5 * 1024 * 1024 + 1)).expect(400);
    await put(alice, path).expect(201);
    assert.equal((await put(alice, path).expect(200)).body.replayed, true);
    await put(alice, path, Buffer.from('changed upload')).expect(400);
    const list = await alice.get(root).expect(200);
    assert.equal(list.headers['cache-control'], 'private, no-store');
    assert.equal(list.body.items.length, 1);
    assert.equal(list.body.items[0].name, name);
    assert.equal(list.body.items[0].addedByName, 'Alice');
    assert.equal(list.body.items[0].size, bytes.length);
    assert.equal(Object.hasOwn(list.body.items[0], 'content'), false);
    await alice.get(`${base}/${other.id}/attachments/${uuid(603)}`).expect(404);
    await chelsea.get(path).expect(403);
    await alice.post(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);
    const download = await chelsea.get(path).expect(200);
    assert.deepEqual(download.body, bytes);
    assert.match(download.headers['content-disposition'], /^attachment;.*filename\*=UTF-8''Field%20r%C3%A9sum%C3%A9\.pdf$/);
    assert.equal(download.headers['x-content-type-options'], 'nosniff');
    assert.equal(download.headers['cache-control'], 'private, no-store');
    await alice.delete(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);
    await chelsea.get(path).expect(403);
    await alice.post(`${casePath}/close`).set('If-Match', '"investigation-1"')
      .send({ disposition: 'data-error', conclusion: 'Reviewed the evidence' }).expect(200);
    await alice.get(path).expect(200);
    await alice.delete(path).expect(409);
    await put(alice, `${root}/${uuid(604)}`).expect(409);
    await alice.post(`${casePath}/reopen`).set('If-Match', '"investigation-2"').send({ reason: 'Remove duplicate evidence' }).expect(200);
    await alice.delete(path).expect(200);
    await alice.delete(path).expect(200);
    assert.equal((await put(alice, path).expect(200)).body.removed, true);
    await alice.get(path).expect(404);
    assert.deepEqual((await alice.get(root).expect(200)).body.items, []);
    const { body: detail } = await alice.get(casePath).expect(200);
    assert.deepEqual(detail.events.filter(event => event.note?.startsWith('Attachment ')).map(event => event.note),
      [`Attachment added: ${name} (${bytes.length} bytes).`, `Attachment removed: ${name} (${bytes.length} bytes).`]);
    assert.equal(await container.oneFirst(sql`SELECT count(*)::integer FROM audits WHERE action LIKE 'field_data.investigation.attachment.%'`), 2);
    assert.equal(await container.oneFirst(sql`SELECT content IS NULL FROM field_data_investigation_attachments WHERE id = ${uuid(603)}`), true);
  }));
  it('lists case attachments due for a project retention review without deleting them', testService(async (service, container) => {
    const alice = await service.login('alice');
    const viewer = await service.login('chelsea');
    const review = `${base}/attachment-review`;
    await viewer.get(review).expect(403);
    const { body: investigation } = await alice.post(base).send({ requestId: uuid(610), title: 'Retention test' }).expect(201);
    const root = `${base}/${investigation.id}/attachments`;
    const file = `${root}/${uuid(612)}`;
    await alice.put(file).set('Content-Type', 'application/octet-stream').set('X-Attachment-Name', 'receipt.txt')
      .send(Buffer.from('evidence')).expect(201);
    await container.run(sql`UPDATE field_data_investigation_attachments SET "addedAt" = CURRENT_TIMESTAMP - interval '30 days'
      WHERE id = ${uuid(612)}`);
    assert.deepEqual((await alice.get(review).expect(200)).body, { days: null, items: [], truncated: false });
    await alice.put(review).send({ days: 0, expectedDays: null, reason: 'Invalid' }).expect(400);
    const policy = { days: 15, expectedDays: null, reason: 'Review old records' };
    await viewer.put(review).send(policy).expect(403);
    await alice.put(review).send(policy).expect(200);
    await alice.put(review).send(policy).expect(200);
    const due = (await alice.get(review).expect(200)).body;
    assert.equal(due.days, 15);
    assert.equal(due.items[0].id, investigation.id);
    assert.equal(due.items[0].dueFiles, 1);
    assert.equal((await alice.get(root).expect(200)).body.items[0].reviewDue, true);
    await alice.get(file).expect(200);
    const casePath = `${base}/${investigation.id}`;
    await alice.post(`${casePath}/close`).set('If-Match', '"investigation-1"')
      .send({ disposition: 'data-error', conclusion: 'Evidence still needed for audit' }).expect(200);
    const keepPath = `${file}/review`;
    const tomorrow = await container.oneFirst(sql`SELECT to_char((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date + 1, 'YYYY-MM-DD')`);
    const keep = { nextReviewDate: tomorrow, reason: 'Retain for the audit' };
    await viewer.post(keepPath).send(keep).expect(403);
    await alice.post(keepPath).send({ ...keep, nextReviewDate: '2026-02-30' }).expect(400);
    await alice.post(keepPath).send({ ...keep, nextReviewDate: '2000-01-01' }).expect(400);
    await alice.post(keepPath).send(keep).expect(200);
    await alice.post(keepPath).send(keep).expect(412);
    assert.deepEqual((await alice.get(review).expect(200)).body.items, []);
    const [retained] = (await alice.get(root).expect(200)).body.items;
    assert.equal(retained.reviewDue, false);
    assert.equal(retained.nextReviewDate, tomorrow);
    assert.equal(await container.oneFirst(sql`SELECT count(*)::integer FROM audits
      WHERE action = 'field_data.investigation.attachment.kept'`), 1);
    await alice.get(file).expect(200);
    await container.run(sql`UPDATE field_data_investigation_attachments
      SET "nextReviewDate" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date WHERE id = ${uuid(612)}`);
    assert.equal((await alice.get(review).expect(200)).body.items[0].dueFiles, 1);
    await alice.put(review).send({ days: 100, expectedDays: null, reason: 'Old setting' }).expect(412);
    await alice.put(review).send({ days: 100, expectedDays: 15, reason: 'New review period' }).expect(200);
    assert.deepEqual((await alice.get(review).expect(200)).body.items, []);
    assert.equal((await alice.get(root).expect(200)).body.items[0].reviewDue, false);
    await alice.put(review).send({ days: null, expectedDays: 100, reason: 'Disable review' }).expect(200);
    assert.equal((await alice.get(review).expect(200)).body.days, null);
    assert.equal(await container.oneFirst(sql`SELECT count(*)::integer FROM audits
      WHERE action = 'field_data.investigation.attachment_review.policy'`), 3);
  }));
  it('isolates assignment notifications, deduplicates retries and clears obsolete alerts', testService(async service => {
    const alice = await service.login('alice');
    const chelsea = await service.login('chelsea');
    const aliceId = (await alice.get('/v1/users/current').expect(200)).body.id;
    const chelseaId = (await chelsea.get('/v1/users/current').expect(200)).body.id;
    const inbox = `${base}/notifications`;
    const items = async client => (await client.get(inbox).expect(200)).body.items;
    await chelsea.get(inbox).expect(403);
    await alice.post(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);

    const creation = { requestId: uuid(501), title: 'Confidential test case', autoAssign: true };
    const created = await alice.post(base).send(creation).expect(201);
    assert.equal(created.body.assignedTo, aliceId);
    const recipient = alice;
    const other = chelsea;
    const [initial] = await items(recipient);
    assert.deepEqual(Object.keys(initial).sort(), ['createdAt', 'dueDate', 'id', 'investigationId', 'kind']);
    assert.equal(initial.investigationId, created.body.id);
    assert.deepEqual(await items(other), []);
    await other.post(`${inbox}/${initial.id}/read`).expect(200);
    await alice.post(base).send(creation).expect(201);
    assert.deepEqual(await items(recipient), [initial]);
    await recipient.post(`${inbox}/${initial.id}/read`).expect(200);
    await recipient.post(`${inbox}/${initial.id}/read`).expect(200);
    assert.deepEqual(await items(recipient), []);

    const path = `${base}/${created.body.id}`;
    const assign = (revision, assignedTo) => alice.post(`${path}/assignment`).set('If-Match', `"investigation-${revision}"`)
      .send({ assignedTo, dueDate: null, reason: 'Review the evidence' }).expect(200);
    await assign(1, chelseaId);
    await assign(2, aliceId);
    await assign(3, chelseaId);
    const [replacement] = await items(chelsea);
    assert.notEqual(replacement.id, initial.id);
    await assign(4, chelseaId);
    await chelsea.post(`${inbox}/${initial.id}/read`).expect(200);
    assert.deepEqual(await items(chelsea), [replacement]);
    await alice.delete(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);
    await chelsea.get(inbox).expect(403);
    await chelsea.get(path).expect(403);
    await chelsea.post(`${inbox}/${replacement.id}/read`).expect(403);
    await assign(5, aliceId);
    const [final] = await items(alice);
    assert.equal(final.investigationId, created.body.id);
    await alice.post(`${path}/close`).set('If-Match', '"investigation-6"')
      .send({ disposition: 'data-error', conclusion: 'Resolved after review' }).expect(200);
    assert.deepEqual(await items(alice), []);
  }));
  it('shows overdue reminders once per current assignment and due date', testService(async (service, { oneFirst }) => {
    const alice = await service.login('alice');
    const aliceId = (await alice.get('/v1/users/current').expect(200)).body.id;
    const chelsea = await service.login('chelsea');
    const chelseaId = (await chelsea.get('/v1/users/current').expect(200)).body.id;
    await alice.post(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);
    const { body: record } = await alice.post(base).send({ requestId: uuid(511), title: 'Check review deadline' }).expect(201);
    const path = `${base}/${record.id}`;
    const inbox = `${base}/notifications`;
    const reminders = async client => (await client.get(inbox).expect(200)).body.items.filter(item => item.kind === 'overdue');
    const assign = (revision, assignedTo, dueDate) => alice.post(`${path}/assignment`).set('If-Match', `"investigation-${revision}"`)
      .send({ assignedTo, dueDate, reason: 'Schedule investigation' }).expect(200);
    const today = await oneFirst(sql`SELECT to_char((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD')`);
    await assign(1, aliceId, today);
    assert.deepEqual(await reminders(alice), []);
    await assign(2, aliceId, '2020-01-01');
    const [first] = await reminders(alice);
    assert.equal(first.dueDate, '2020-01-01');
    assert.equal(first.createdAt, '2020-01-02T00:00:00.000Z');
    assert.deepEqual(await reminders(chelsea), []);
    await chelsea.post(`${inbox}/${first.id}/read`).expect(200);
    assert.deepEqual(await reminders(alice), [first]);
    await alice.post(`${inbox}/${first.id}/read`).expect(200);
    await assign(3, aliceId, '2020-01-01');
    assert.deepEqual(await reminders(alice), []);
    await assign(4, aliceId, '2020-01-02');
    const [changed] = await reminders(alice);
    assert.notEqual(changed.id, first.id);
    await alice.post(`${inbox}/${first.id}/read`).expect(200);
    assert.deepEqual(await reminders(alice), [changed]);
    await assign(5, chelseaId, '2020-01-02');
    assert.deepEqual(await reminders(alice), []);
    assert.equal((await reminders(chelsea)).length, 1);
    await assign(6, chelseaId, today);
    assert.deepEqual(await reminders(chelsea), []);
    await assign(7, chelseaId, '2020-01-03');
    assert.equal((await reminders(chelsea)).length, 1);
    await alice.post(`${path}/close`).set('If-Match', '"investigation-8"')
      .send({ disposition: 'data-error', conclusion: 'Reviewed case' }).expect(200);
    assert.deepEqual(await reminders(chelsea), []);
    await alice.post(`${path}/reopen`).set('If-Match', '"investigation-9"')
      .send({ reason: 'Further review required' }).expect(200);
    assert.equal((await reminders(chelsea)).length, 1);
    await alice.delete(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);
    await chelsea.get(inbox).expect(403);
  }));
  it('opts into workload-based assignment once and retains the manual override', testService(async (service, container) => {
    const { alice, f } = await seed(service, container);
    const chelsea = await service.login('chelsea');
    const chelseaId = (await chelsea.get('/v1/users/current').expect(200)).body.id;
    await alice.post(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);
    const ids = (await alice.get(`${base}/assignees`).expect(200)).body.candidates.map(candidate => candidate.id).sort((a, b) => a - b);
    assert.ok(ids.includes(chelseaId));
    const create = data => alice.post(base).send(data).expect(201);
    const first = { requestId: uuid(401), title: 'First automatic assignment', findingIds: [f.a], autoAssign: true };
    await alice.post(base).send({ ...first, autoAssign: 'true' }).expect(400);
    const one = (await create(first)).body;
    assert.equal(one.assignedTo, ids[0]);
    assert.match(one.events[1].note, /fewest open investigations \(0 before assignment\)/);
    const two = (await create({ ...first, requestId: uuid(402) })).body;
    assert.equal(two.assignedTo, ids[1]);
    const replay = await create(first);
    assert.equal(replay.headers['idempotency-status'], 'replayed');
    assert.equal(replay.body.id, one.id);
    assert.equal(replay.body.events.length, 2);
    await alice.post(base).send({ ...first, autoAssign: false }).expect(400);
    const manual = (await create({ ...first, requestId: uuid(403), autoAssign: false })).body;
    assert.equal(manual.assignedTo, null);
    assert.equal(manual.events.length, 1);
    const override = await alice.post(`${base}/${one.id}/assignment`).set('If-Match', '"investigation-1"')
      .send({ assignedTo: null, dueDate: null, reason: 'Rebalance after case review' }).expect(200);
    assert.equal(override.body.assignedTo, null);
    assert.equal((await container.oneFirst(sql`SELECT count(*)::integer FROM audits
      WHERE action = 'field_data.investigation.auto_assignment'`)), 2);
    await container.run(sql`UPDATE forms SET "deletedAt" = clock_timestamp() WHERE "projectId" = 1 AND "xmlFormId" = 'withrepeat'`);
    const unavailable = (await create({ ...first, requestId: uuid(404), findingIds: [f.c] })).body;
    assert.equal(unavailable.assignedTo, null);
    assert.match(unavailable.events[1].note, /no active manager/);
  }));
  it('balances concurrent automatic assignments against committed project workload', testServiceFullTrx(async service => {
    const alice = await service.login('alice');
    const chelsea = await service.login('chelsea');
    const chelseaId = (await chelsea.get('/v1/users/current').expect(200)).body.id;
    await alice.post(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);
    const { candidates } = (await alice.get(`${base}/assignees`).expect(200)).body;
    await Promise.all([411, 412, 413, 414].map(id => alice.post(base)
      .send({ requestId: uuid(id), title: `Concurrent investigation ${id}`, autoAssign: true }).expect(201)));
    const { managers, unassigned } = (await alice.get(`${base}/workload`).expect(200)).body;
    const counts = candidates.map(candidate => managers.find(manager => manager.id === candidate.id)?.open ?? 0);
    assert.equal(counts.reduce((total, count) => total + count, 0), 4);
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
    assert.equal(unassigned.open, 0);
  }));
  it('assigns an investigation to an eligible manager with a due date and auditable revisions', testService(async (service, container) => {
    const { alice } = await seed(service, container);
    const aliceId = (await alice.get('/v1/users/current').expect(200)).body.id;
    const candidates = (await alice.get(`${base}/assignees`).expect(200)).body;
    assert.ok(candidates.candidates.some(person => person.id === aliceId));
    const investigation = (await alice.post(base).send({ requestId: uuid(40), title: 'Assign', findingIds: [] }).expect(201)).body;
    const path = `${base}/${investigation.id}/assignment`;
    const assignment = { assignedTo: aliceId, dueDate: '2027-01-30', reason: 'Review the findings' };
    await alice.post(path).send(assignment).expect(428);
    await alice.post(path).set('If-Match', '"investigation-1"').send({ ...assignment, dueDate: '2027-02-30' }).expect(400);
    await alice.post(path).set('If-Match', '"investigation-1"').send({ ...assignment, assignedTo: 999999 }).expect(400);
    const saved = await alice.post(path).set('If-Match', '"investigation-1"').send(assignment).expect(200);
    assert.equal(saved.body.assignedTo, aliceId); assert.equal(saved.body.assigneeName, 'Alice');
    assert.equal(saved.body.dueDate, '2027-01-30'); assert.equal(saved.body.assigneeAvailable, true);
    assert.match(saved.body.events.at(-1).note, /Assignment changed: Alice; due 2027-01-30/);
    assert.equal((await alice.get(base).expect(200)).body.find(row => row.id === investigation.id).dueDate, '2027-01-30');
    await alice.post(path).set('If-Match', '"investigation-1"').send(assignment).expect(412);
    const cleared = await alice.post(path).set('If-Match', '"investigation-2"').send({ assignedTo: null, dueDate: null, reason: 'No longer needed' }).expect(200);
    assert.equal(cleared.body.assignedTo, null); assert.equal(cleared.body.dueDate, null);
    const chelsea = await service.login('chelsea'); await chelsea.get(`${base}/assignees`).expect(403);
    await chelsea.post(path).set('If-Match', '"investigation-3"').send(assignment).expect(403);
    const chelseaId = (await chelsea.get('/v1/users/current').expect(200)).body.id;
    await alice.post(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);
    await alice.post(path).set('If-Match', '"investigation-3"').send({ ...assignment, assignedTo: chelseaId }).expect(200);
    await alice.delete(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);
    const revoked = (await alice.get(`${base}/${investigation.id}`).expect(200)).body;
    assert.equal(revoked.assignedTo, chelseaId); assert.equal(revoked.assigneeAvailable, false); assert.equal(revoked.assigneeName, null);
    const workload = (await alice.get(`${base}/workload`).expect(200)).body;
    assert.deepEqual(workload.unavailable, { open: 1, overdue: 0 });
    assert.ok(!workload.managers.some(person => person.id === chelseaId));
    await chelsea.get(`${base}/workload`).expect(403);
    await alice.post(path).set('If-Match', '"investigation-4"').send({ ...assignment, assignedTo: chelseaId }).expect(400);
    await alice.post(`${base}/${investigation.id}/close`).set('If-Match', '"investigation-4"').send({ disposition: 'data-error', conclusion: 'Resolved' }).expect(200);
    await alice.post(path).set('If-Match', '"investigation-5"').send(assignment).expect(409);
  }));
  it('opens, extends, notes, closes and reopens an investigation, keeping every step', testService(async (service, container) => {
    const { alice, f } = await seed(service, container);
    const { all, oneFirst } = container;
    const findingsBefore = await all(sql`SELECT id, outcome, status, decision, note FROM field_data_integrity_flags ORDER BY id`);
    const casesBefore = await oneFirst(sql`SELECT count(*)::integer FROM field_data_review_cases`);

    const body = { requestId: uuid(1), title: 'Collectors A and B keep matching', findingIds: [f.b, f.a, f.b] };
    const created = await alice.post(base).send(body).expect(201);
    assert.equal(created.headers.etag, '"investigation-1"');
    assert.equal(created.headers['cache-control'], 'private, no-store');
    assert.equal(created.body.status, 'open');
    assert.equal(created.body.disposition, null);
    assert.equal(created.body.openedByName, 'Alice');
    assert.deepEqual(created.body.findings.map((x) => x.id), [f.a, f.b]);
    assert.deepEqual(created.body.findings[0], { ...created.body.findings[0], rule: 'manual-Same answers as two', title: 'Same answers as two', xmlFormId: 'simple', instanceId: 'one' });
    assert.deepEqual(created.body.events.map((e) => [e.kind, e.findingIds, e.actorName]), [['opened', [f.a, f.b], 'Alice']]);
    const { id } = created.body;
    const path = `${base}/${id}`;

    // Idempotent by request ID; a reused ID with other content is refused.
    const replay = await alice.post(base).send(body).expect(201);
    assert.equal(replay.headers['idempotency-status'], 'replayed');
    assert.equal(replay.body.id, id);
    const refused = await Promise.all([
      { ...body, title: 'Other' }, { ...body, requestId: uuid(2), findingIds: [f.foreign] }, { ...body, requestId: uuid(3), title: ' ' },
      { ...body, requestId: uuid(4), findingIds: ['1'] }, { ...body, requestId: uuid(5), extra: true }, { ...body, requestId: 'x' }
    ].map((b) => alice.post(base).send(b).expect(400)));
    assert.ok(refused.every((r) => r.body.code === 400.62));

    // Adding findings: revision required, checked, and only new ones recorded.
    await alice.post(`${path}/findings`).send({ findingIds: [f.c] }).expect(428);
    await alice.post(`${path}/findings`).set('If-Match', 'investigation-1').send({ findingIds: [f.c] }).expect(400);
    await alice.post(`${path}/findings`).set('If-Match', '"investigation-9"').send({ findingIds: [f.c] }).expect(412);
    await alice.post(`${path}/findings`).set('If-Match', '"investigation-1"').send({ findingIds: [f.foreign] }).expect(400);
    const added = await alice.post(`${path}/findings`).set('If-Match', '"investigation-1"').send({ findingIds: [f.b, f.c] }).expect(200);
    assert.equal(added.headers.etag, '"investigation-2"');
    assert.deepEqual(added.body.findings.map((x) => x.id), [f.a, f.b, f.c]);
    assert.deepEqual(added.body.events.at(-1).findingIds, [f.c]);
    const again = await alice.post(`${path}/findings`).set('If-Match', '"investigation-2"').send({ findingIds: [f.c] }).expect(200);
    assert.equal(again.headers.etag, '"investigation-2"');
    assert.equal(again.body.events.length, 2);

    // A note needs no revision and changes none.
    const noted = await alice.post(`${path}/notes`).send({ note: 'Both work the same villages; checking schedules.' }).expect(201);
    assert.equal(noted.headers.etag, '"investigation-2"');
    await alice.post(`${path}/notes`).send({ note: '' }).expect(400);

    // Closing needs a disposition and a conclusion, once.
    await alice.post(`${path}/close`).set('If-Match', '"investigation-2"').send({ disposition: 'guilty', conclusion: 'x' }).expect(400);
    await alice.post(`${path}/close`).set('If-Match', '"investigation-2"').send({ disposition: 'benign-pattern', conclusion: '  ' }).expect(400);
    const closed = await alice.post(`${path}/close`).set('If-Match', '"investigation-2"')
      .send({ disposition: 'benign-pattern', conclusion: 'Same households by design: a shared listing.' }).expect(200);
    assert.equal(closed.headers.etag, '"investigation-3"');
    assert.equal(closed.body.status, 'closed');
    assert.equal(closed.body.disposition, 'benign-pattern');
    const state = await alice.post(`${path}/close`).set('If-Match', '"investigation-3"').send({ disposition: 'data-error', conclusion: 'x' }).expect(409);
    assert.equal(state.body.code, 409.39);
    await alice.post(`${path}/findings`).set('If-Match', '"investigation-3"').send({ findingIds: [f.a] }).expect(409);
    await alice.post(`${path}/notes`).send({ note: 'Collector B asked for the record to be reviewed.' }).expect(201);

    // Reopening, with a reason, is how a disposition is appealed; the closure stays in the history.
    await alice.post(`${path}/reopen`).set('If-Match', '"investigation-3"').send({ reason: '' }).expect(400);
    const reopened = await alice.post(`${path}/reopen`).set('If-Match', '"investigation-3"').send({ reason: 'New backcheck results.' }).expect(200);
    assert.equal(reopened.headers.etag, '"investigation-4"');
    assert.equal(reopened.body.status, 'open');
    assert.equal(reopened.body.disposition, null);
    await alice.post(`${path}/reopen`).set('If-Match', '"investigation-4"').send({ reason: 'Again.' }).expect(409);
    assert.deepEqual(reopened.body.events.map((e) => [e.kind, e.disposition, e.note]), [
      ['opened', null, null], ['findings-added', null, null],
      ['note', null, 'Both work the same villages; checking schedules.'],
      ['closed', 'benign-pattern', 'Same households by design: a shared listing.'],
      ['note', null, 'Collector B asked for the record to be reviewed.'],
      ['reopened', null, 'New backcheck results.']
    ]);
    assert.deepEqual((await alice.get(path).expect(200)).body, reopened.body);

    // The list, newest activity first, with a status filter.
    await alice.post(base).send({ requestId: uuid(6), title: 'Second', findingIds: [] }).expect(201);
    const listed = (await alice.get(base).expect(200)).body;
    assert.deepEqual(listed.map((v) => [v.title, v.findings]), [['Second', 0], ['Collectors A and B keep matching', 3]]);
    assert.deepEqual((await alice.get(base).query({ status: 'closed' }).expect(200)).body, []);
    await alice.get(base).query({ status: 'any' }).expect(400);

    // Nothing else changed.
    assert.deepEqual(await all(sql`SELECT id, outcome, status, decision, note FROM field_data_integrity_flags ORDER BY id`), findingsBefore);
    assert.equal(await oneFirst(sql`SELECT count(*)::integer FROM field_data_review_cases`), casesBefore);
    assert.equal(await oneFirst(sql`SELECT count(*)::integer FROM audits WHERE action LIKE 'field_data.investigation.%'`), 4);
    await alice.get(`${base}/${uuid(99)}`).expect(404);
    await alice.get(`${base}/nope`).expect(404);
  }));

  it('keeps the history append-only in the database', testService(async (service, container) => {
    const { alice, f } = await seed(service, container);
    const { run, oneFirst } = container;
    const { id } = (await alice.post(base).send({ requestId: uuid(1), title: 'History', findingIds: [f.a] }).expect(201)).body;
    const refused = async (statement) => {
      await run(sql`SAVEPOINT guard`);
      await assert.rejects(run(statement), /append-only|not deleted/);
      await run(sql`ROLLBACK TO SAVEPOINT guard`);
    };
    await refused(sql`UPDATE field_data_investigation_events SET note = 'rewritten' WHERE "investigationId" = ${id}`);
    await refused(sql`UPDATE field_data_investigation_events SET kind = 'note' WHERE "investigationId" = ${id}`);
    await refused(sql`DELETE FROM field_data_investigation_events WHERE "investigationId" = ${id}`);
    await refused(sql`DELETE FROM field_data_investigations WHERE id = ${id}`);
    assert.equal(await oneFirst(sql`SELECT count(*)::integer FROM field_data_investigation_events WHERE "investigationId" = ${id}`), 1);
    // Only the actor link may clear.
    await run(sql`UPDATE field_data_investigation_events SET "actorId" = NULL WHERE "investigationId" = ${id}`);
  }));

  it('is only for those who manage the project, and hides findings of forms they may not read', testService(async (service, container) => {
    const { alice, f } = await seed(service, container);
    const { id } = (await alice.post(base).send({ requestId: uuid(1), title: 'Access', findingIds: [f.a, f.c] }).expect(201)).body;
    const chelsea = await service.login('chelsea');
    const chelseaId = (await chelsea.get('/v1/users/current').expect(200)).body.id;
    await chelsea.get(base).expect(403);
    await alice.post(`/v1/projects/1/assignments/viewer/${chelseaId}`).expect(200);
    await chelsea.get(base).expect(403);
    await chelsea.get(`${base}/${id}`).expect(403);
    await chelsea.post(`${base}/${id}/notes`).send({ note: 'Viewer note' }).expect(403);
    await alice.post(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);
    assert.equal((await chelsea.get(base).expect(200)).body.length, 1);

    const appUser = (await alice.post('/v1/projects/1/app-users').send({ displayName: 'Collector' }).expect(200)).body;
    await service.get(`/v1/key/${appUser.token}/projects/1/investigations`).expect(403);

    // A finding of a deleted form is no longer shown, only counted.
    await alice.delete('/v1/projects/1/forms/withrepeat').expect(200);
    const detail = (await alice.get(`${base}/${id}`).expect(200)).body;
    assert.deepEqual(detail.findings.map((x) => x.id), [f.a]);
    assert.equal(detail.hiddenFindings, 1);
    await alice.get('/v1/projects/999/investigations').expect(404);
  }));
  it('adds up how investigations ended (F7)', testService(async (service, container) => {
    const { alice, f } = await seed(service, container);
    const { one, run, all } = container;
    const bob = await service.login('bob');
    await bob.post('/v1/projects/1/forms/simple/submissions').send(testData.instances.simple.two)
      .set('Content-Type', 'application/xml').expect(200);
    const flag = (rule, instanceId, relatedInstanceId = null) => one(sql`INSERT INTO field_data_integrity_flags
        ("formId", rule, "ruleVersion", "instanceId", "relatedInstanceId", outcome, evidence)
      SELECT id, ${rule}, 1, ${instanceId}, ${relatedInstanceId}, 'concern', '{}'::jsonb
      FROM forms WHERE "projectId" = 1 AND "xmlFormId" = 'simple' RETURNING id`)
      .then((r) => r.id);
    const pair = await flag('near-duplicate', 'one', 'two');
    const contradiction = await flag('contradiction:abc', 'one');
    const nobody = await flag('manual-unknown', 'three');
    const outcomes = `${base}/outcomes`;

    const empty = (await alice.get(outcomes).expect(200)).body;
    assert.equal(empty.timeToClose, null);
    assert.deepEqual([empty.status, empty.families, empty.collectors, empty.hiddenFindings], [{ open: 0, closed: 0, reopened: 0 }, [], [], 0]);
    assert.equal(empty.months.length, 12);

    const open = async (n, findingIds) => (await alice.post(base).send({ requestId: uuid(n), title: `Inquiry ${n}`, findingIds }).expect(201)).body;
    const close = (v, disposition) => alice.post(`${base}/${v.id}/close`).set('If-Match', `"investigation-${v.revision}"`)
      .send({ disposition, conclusion: 'Done.' })
      .expect(200)
      .then((r) => r.body);
    const first = await close(await open(1, [pair, contradiction]), 'confirmed-issue');
    await run(sql`UPDATE field_data_investigations SET "openedAt" = "openedAt" - interval '10 days' WHERE id = ${first.id}`);
    await close(await open(2, [pair, nobody]), 'data-error');
    await close(await open(3, [f.c]), 'benign-pattern');
    await open(4, [contradiction]);
    const fifth = await close(await open(5, [f.a]), 'policy-exception');
    await alice.post(`${base}/${fifth.id}/reopen`).set('If-Match', `"investigation-${fifth.revision}"`).send({ reason: 'More to see.' }).expect(200);

    const before = await all(sql`SELECT * FROM field_data_investigation_events ORDER BY id`);
    const result = await alice.get(outcomes).expect(200);
    assert.equal(result.headers['cache-control'], 'private, no-store');
    const { body } = result;
    assert.deepEqual(body.status, { open: 2, closed: 3, reopened: 1 });
    assert.deepEqual(body.dispositions, { 'confirmed-issue': 1, 'data-error': 1, 'benign-pattern': 1,
      'insufficient-evidence': 0, 'policy-exception': 0, duplicate: 0 });
    assert.deepEqual(body.timeToClose, { median: 0, longest: 10 });
    const month = new Date().toISOString().slice(0, 7);
    assert.deepEqual(body.months.at(-1), { month, 'confirmed-issue': 1, 'data-error': 1, 'benign-pattern': 1,
      'insufficient-evidence': 0, 'policy-exception': 0, duplicate: 0 });
    // The pair finding is in two closed investigations: counted under the later one.
    const counts = (rows, key) => rows.map((r) => [r[key], r.total, r['confirmed-issue'], r['data-error'], r['benign-pattern']]);
    assert.deepEqual(counts(body.families, 'family'), [['contradiction', 1, 1, 0, 0], ['similarity', 1, 0, 1, 0], ['other', 2, 0, 1, 1]]);
    // Both collectors of the pair; submissions no one is known to have sent
    // (the withrepeat finding's submission was never sent).
    assert.deepEqual(counts(body.collectors, 'displayName'), [['Alice', 2, 1, 1, 0], ['Bob', 2, 1, 1, 0], [null, 2, 0, 1, 1]]);
    assert.equal(body.collectors[2].actorId, null);
    assert.equal(body.hiddenFindings, 0);
    assert.deepEqual(await all(sql`SELECT * FROM field_data_investigation_events ORDER BY id`), before);

    // Findings of a form that cannot be read are counted, not shown.
    await alice.delete('/v1/projects/1/forms/withrepeat').expect(200);
    const hidden = (await alice.get(outcomes).expect(200)).body;
    assert.equal(hidden.hiddenFindings, 1);
    assert.deepEqual(counts(hidden.families, 'family'), [['contradiction', 1, 1, 0, 0], ['similarity', 1, 0, 1, 0], ['other', 1, 0, 1, 0]]);
    assert.deepEqual(hidden.collectors.map((c) => [c.displayName, c.total]), [['Alice', 2], ['Bob', 2], [null, 1]]);
    assert.deepEqual(hidden.dispositions, body.dispositions);

    // Only for those who manage the project.
    const chelsea = await service.login('chelsea');
    const chelseaId = (await chelsea.get('/v1/users/current').expect(200)).body.id;
    await alice.post(`/v1/projects/1/assignments/viewer/${chelseaId}`).expect(200);
    await chelsea.get(outcomes).expect(403);
    const appUser = (await alice.post('/v1/projects/1/app-users').send({ displayName: 'Collector' }).expect(200)).body;
    await service.get(`/v1/key/${appUser.token}/projects/1/investigations/outcomes`).expect(403);
    await alice.get('/v1/projects/999/investigations/outcomes').expect(404);
  }));
  it('finds the other collector of a pair in the form its evidence names and counts only this project (F7)', testService(async (service, container) => {
    const { alice, f } = await seed(service, container);
    const bob = await service.login('bob');
    await bob.post('/v1/projects/1/forms/withrepeat/submissions').send(testData.instances.withrepeat.two)
      .set('Content-Type', 'application/xml').expect(200);
    // The same instance ID in another form, sent by someone else, is not the pair's.
    const chelsea = await service.login('chelsea');
    const chelseaId = (await chelsea.get('/v1/users/current').expect(200)).body.id;
    await alice.post(`/v1/projects/1/assignments/manager/${chelseaId}`).expect(200);
    await chelsea.post('/v1/projects/1/forms/simple/submissions')
      .send(testData.instances.simple.one.replace('<instanceID>one</instanceID>', '<instanceID>rtwo</instanceID>'))
      .set('Content-Type', 'application/xml')
      .expect(200);
    const evidence = JSON.stringify({ others: [{ xmlFormId: 'withrepeat', instanceId: 'rtwo' }] });
    const flag = (instanceId, relatedInstanceId, json) => container.one(sql`INSERT INTO field_data_integrity_flags
        ("formId", rule, "ruleVersion", "instanceId", "relatedInstanceId", outcome, evidence)
      SELECT id, 'near-duplicate', 1, ${instanceId}, ${relatedInstanceId}, 'concern', ${json}::jsonb
      FROM forms WHERE "projectId" = 1 AND "xmlFormId" = 'simple' RETURNING id`);
    const { id: pair } = await flag('one', 'rtwo', evidence);
    // A finding whose own submission is missing is not given another form's.
    const { id: missing } = await flag('rone', null, '{}');
    const closeOne = async (projectId, n, findingIds) => {
      const v = (await alice.post(`/v1/projects/${projectId}/investigations`)
        .send({ requestId: uuid(n), title: `Inquiry ${n}`, findingIds }).expect(201)).body;
      await alice.post(`/v1/projects/${projectId}/investigations/${v.id}/close`).set('If-Match', '"investigation-1"')
        .send({ disposition: 'insufficient-evidence', conclusion: 'Done.' })
        .expect(200);
    };
    await closeOne(1, 1, [pair, missing]);
    const otherProject = await container.oneFirst(sql`SELECT "projectId" FROM forms f
      JOIN field_data_integrity_flags i ON i."formId" = f.id WHERE i.id = ${f.foreign}`);
    await closeOne(otherProject, 2, [f.foreign]);

    const { body } = await alice.get(`${base}/outcomes`).expect(200);
    assert.deepEqual(body.status, { open: 0, closed: 1, reopened: 0 });
    assert.equal(body.hiddenFindings, 0);
    assert.deepEqual(body.families.map((r) => [r.family, r.total]), [['similarity', 2]]);
    assert.deepEqual(body.collectors.map((c) => [c.displayName, c['insufficient-evidence']]), [['Alice', 1], ['Bob', 1], [null, 1]]);
  }));
});
