// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
//
// Investigation records (F6): docs/field-intelligence/F6-investigations.md
//
// An investigation covers integrity findings of a project, keeps an
// append-only history and ends with a disposition. It is a record for people:
// it changes no submission, finding or review case.

const { createHash } = require('crypto');
const { sql } = require('slonik');
const { Form } = require('../model/frames');
const Problem = require('../util/problem');
const { getOrNotFound } = require('../util/promise');
const { UUID_PATTERN } = require('../util/claim-versioning');
const { outcomes } = require('../util/investigation-outcomes');
const { familyOf } = require('./field-data-findings');
const { lockGrant } = require('../util/knowledge-data');

const MAX_FINDINGS = 500;
const DISPOSITIONS = ['confirmed-issue', 'data-error', 'benign-pattern', 'insufficient-evidence', 'policy-exception', 'duplicate'];
const STATUSES = ['open', 'closed'];

const invalid = (field, reason) => Problem.user.investigationInvalid({ field, reason });
const text = (value, field, max) => {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) throw invalid(field, `it must be 1 to ${max} characters`);
  return value.trim();
};
const findingIdsOf = (value, max = MAX_FINDINGS) => {
  if (!Array.isArray(value) || value.length > max || value.some((id) => !Number.isSafeInteger(id) || id < 1))
    throw invalid('findingIds', `it must be a list of at most ${max} finding IDs`);
  return [...new Set(value)].sort((a, b) => a - b);
};
const revisionOf = (headers) => {
  if (headers['if-match'] == null) throw Problem.user.investigationRevisionRequired();
  const matched = /^"investigation-([1-9]\d*)"$/.exec(headers['if-match']);
  if (matched == null || !Number.isSafeInteger(Number(matched[1]))) throw invalid('If-Match', 'it must be "investigation-<revision>"');
  return Number(matched[1]);
};

// Only those who may manage the project see investigations.
const projectFor = async (container, auth, params) => {
  if (!/^[1-9]\d*$/.test(params.projectId) || !Number.isSafeInteger(Number(params.projectId))) throw Problem.user.notFound();
  const project = await container.Projects.getById(Number(params.projectId)).then(getOrNotFound);
  await auth.canOrReject('project.update', project);
  return project;
};

const readableForms = async (container, auth, projectId) => {
  const forms = await container.db.any(sql`SELECT "xmlFormId" FROM forms WHERE "projectId" = ${projectId} AND "deletedAt" IS NULL`);
  const checked = await Promise.all(forms.map(async ({ xmlFormId }) => {
    const form = await container.Forms.getByProjectAndXmlFormId(projectId, xmlFormId, Form.WithoutDef, Form.WithoutXml);
    return form.isDefined() && await auth.can('submission.read', form.get()) ? form.get().id : null;
  }));
  return new Set(checked.filter((id) => id != null));
};

// Every ID must be a finding of one of the project's forms.
const checkFindings = async (db, projectId, ids) => {
  if (ids.length === 0) return;
  const found = await db.oneFirst(sql`SELECT count(*)::integer FROM field_data_integrity_flags i
    JOIN forms f ON f.id = i."formId" AND f."projectId" = ${projectId}
    WHERE i.id = ANY(${sql.array(ids, 'int4')})`);
  if (found !== ids.length) throw invalid('findingIds', 'every ID must be a finding of this project');
};

const getInvestigation = async (db, projectId, id, lock = false) => {
  if (!UUID_PATTERN.test(id)) throw Problem.user.notFound();
  const [row] = await db.any(sql`SELECT * FROM field_data_investigations
    WHERE id = ${id} AND "projectId" = ${projectId} ${lock ? sql`FOR UPDATE` : sql``}`);
  if (row == null) throw Problem.user.notFound();
  return row;
};

const addEvent = (db, investigationId, actorId, kind, { note = null, disposition = null, findingIds = null } = {}) =>
  db.query(sql`INSERT INTO field_data_investigation_events ("investigationId", kind, "actorId", note, disposition, "findingIds")
    VALUES (${investigationId}, ${kind}, ${actorId}, ${note}, ${disposition}, ${findingIds == null ? null : JSON.stringify(findingIds)})`);

const audit = (db, actorId, project, action, details) => db.query(sql`INSERT INTO audits
  ("actorId", action, "acteeId", details, "loggedAt", processed, failures)
  VALUES (${actorId}, ${action}, ${project.acteeId}, ${JSON.stringify(details)}, clock_timestamp(), clock_timestamp(), 0)`);

// Only active web users who can manage this project can work its investigations.
const eligibleManagers = project => sql`WITH RECURSIVE implied(id) AS (
  (SELECT ${project.acteeId}::varchar) UNION (SELECT unnest(ARRAY[parent,species]) FROM actees JOIN implied ON implied.id=actees.id)),
  eligible AS (SELECT DISTINCT a.id, COALESCE(a."displayName", 'User #' || a.id::text) AS "displayName"
    FROM actors a JOIN assignments ass ON ass."actorId"=a.id
    JOIN roles r ON r.id=ass."roleId" JOIN implied ON implied.id=ass."acteeId"
    WHERE a.type='user' AND a."deletedAt" IS NULL AND r.verbs ? 'project.update')`;
const openCounts = project => sql`counts AS (SELECT "assignedTo", count(*)::integer AS open,
  count(*) FILTER (WHERE "dueDate" < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date)::integer AS overdue
  FROM field_data_investigations WHERE "projectId"=${project.id} AND status='open' GROUP BY "assignedTo")`;
const assignees = (db, project) => db.any(sql`${eligibleManagers(project)}
  SELECT * FROM eligible ORDER BY "displayName", id LIMIT 201`);

const lockWorkload = (db, project) => db.query(sql`SELECT pg_advisory_xact_lock(74170, ${project.id})`);
const chooseAssignee = async (db, project, findingIds) => {
  const forms = findingIds.length === 0 ? [] : await db.any(sql`
    SELECT f."acteeId", f."deletedAt" FROM forms f
    WHERE f.id IN (SELECT i."formId" FROM field_data_integrity_flags i
      WHERE i.id = ANY(${sql.array(findingIds, 'int4')}))
    ORDER BY f.id FOR SHARE OF f`);
  if (forms.some(form => form.deletedAt != null)) return null;
  const candidates = await db.any(sql`${eligibleManagers(project)}, ${openCounts(project)}
    SELECT e.*, coalesce(c.open, 0) AS open FROM eligible e
    LEFT JOIN counts c ON c."assignedTo" = e.id ORDER BY open, e.id`);
  // Recheck the grants under row locks so a concurrent revocation cannot
  // leave the newly created investigation assigned to an ineligible manager.
  /* eslint-disable no-await-in-loop, no-continue */
  for (const candidate of candidates) {
    const actor = await db.maybeOne(sql`SELECT id FROM actors WHERE id = ${candidate.id}
      AND type = 'user' AND "deletedAt" IS NULL FOR SHARE`);
    if (!actor) continue;
    try {
      await lockGrant(db, candidate.id, project.acteeId, 'project.update');
      for (const form of forms) await lockGrant(db, candidate.id, form.acteeId, 'submission.read');
      return candidate;
    } catch (error) {
      if (error?.problemCode !== Problem.user.notFound.code) throw error;
    }
  }
  /* eslint-enable no-await-in-loop, no-continue */
  return null;
};

const replaceNotification = (db, investigationId, recipientId) => (recipientId == null
  ? db.query(sql`DELETE FROM field_data_investigation_notifications WHERE "investigationId" = ${investigationId}`)
  : db.query(sql`INSERT INTO field_data_investigation_notifications ("investigationId", "recipientId")
    VALUES (${investigationId}, ${recipientId})
    ON CONFLICT ("investigationId") DO UPDATE SET id = excluded.id, "recipientId" = excluded."recipientId",
      "createdAt" = excluded."createdAt", "readAt" = NULL`));

// A reminder becomes visible at the UTC day boundary. Keep its identity and
// read state for the same recipient and date, even across assignment retries.
const scheduleDueReminder = (db, investigationId, recipientId, date) => (recipientId == null || date == null
  ? db.query(sql`DELETE FROM field_data_investigation_due_reminders WHERE "investigationId" = ${investigationId}`)
  : db.query(sql`INSERT INTO field_data_investigation_due_reminders AS reminder ("investigationId", "recipientId", "dueDate")
    VALUES (${investigationId}, ${recipientId}, ${date}::date)
    ON CONFLICT ("investigationId") DO UPDATE SET id = excluded.id, "recipientId" = excluded."recipientId",
      "dueDate" = excluded."dueDate", "readAt" = NULL
    WHERE (reminder."recipientId", reminder."dueDate") IS DISTINCT FROM (excluded."recipientId", excluded."dueDate")`));

const detail = async (container, auth, project, id) => {
  const investigation = await getInvestigation(container.db, project.id, id);
  const readable = await readableForms(container, auth, project.id);
  const findings = await container.db.any(sql`SELECT i.id, i.rule, i.evidence->>'title' AS title, i.outcome, i.status,
      i."formId", f."xmlFormId", i."instanceId", i."relatedInstanceId", i."createdAt", x."addedAt"
    FROM field_data_investigation_findings x
    JOIN field_data_integrity_flags i ON i.id = x."findingId"
    JOIN forms f ON f.id = i."formId"
    WHERE x."investigationId" = ${investigation.id}
    ORDER BY i."createdAt", i.id`);
  const events = await container.db.any(sql`SELECT e.id, e.kind, e."actorId", a."displayName" AS "actorName", e.note,
      e.disposition, e."findingIds", e."createdAt"
    FROM field_data_investigation_events e LEFT JOIN actors a ON a.id = e."actorId"
    WHERE e."investigationId" = ${investigation.id} ORDER BY e.id`);
  const opener = investigation.openedBy == null ? null
    : await container.db.maybeOneFirst(sql`SELECT "displayName" FROM actors WHERE id = ${investigation.openedBy}`);
  const assigned = investigation.assignedTo == null ? null : await container.db.maybeOne(sql`${eligibleManagers(project)}
    SELECT * FROM eligible WHERE id = ${investigation.assignedTo}`);
  const shown = findings.filter((f) => readable.has(f.formId));
  const { requestId, requestHash, projectId, ...rest } = investigation;
  return {
    ...rest, dueDate: investigation.dueDate == null ? null : new Date(investigation.dueDate).toISOString().slice(0, 10),
    assigneeName: assigned?.displayName ?? null, assigneeAvailable: investigation.assignedTo == null ? null : assigned != null,
    openedByName: opener,
    findings: shown.map(({ formId, ...f }) => f),
    hiddenFindings: findings.length - shown.length,
    events: events.map((e) => ({ ...e, id: Number(e.id) }))
  };
};

module.exports = (service, endpoint) => {
  const base = '/projects/:projectId/investigations';
  require('./field-data-investigation-attachment-review')(service, endpoint, { base, projectFor, audit });
  require('./field-data-investigation-attachments')(service, endpoint, { base, projectFor, getInvestigation, addEvent, audit });
  const respond = (response, revision) => {
    response.set('Cache-Control', 'private, no-store');
    response.set('ETag', `"investigation-${revision}"`);
  };

  service.get(base, endpoint(async (container, { auth, params, query }, _, response) => {
    const project = await projectFor(container, auth, params);
    if (query.status != null && !STATUSES.includes(query.status)) throw invalid('status', 'it must be open or closed');
    if (query.overdue != null && !['true', 'false'].includes(query.overdue)) throw invalid('overdue', 'it must be true or false');
    if (query.assignee != null && !['me', 'unassigned'].includes(query.assignee) &&
      (!/^[1-9]\d{0,9}$/.test(query.assignee) || Number(query.assignee) > 2147483647)) throw invalid('assignee', 'choose me, unassigned or a manager ID');
    const assigneeId = query.assignee === 'me' ? (auth.actor.map(actor => actor.id).orNull() ?? -1)
      : (query.assignee == null || query.assignee === 'unassigned' ? null : Number(query.assignee));
    response.set('Cache-Control', 'private, no-store');
    return container.db.any(sql`SELECT v.id, v.title, v.status, v.disposition, v.revision, v."openedAt", v."updatedAt", v."assignedTo", to_char(v."dueDate", 'YYYY-MM-DD') AS "dueDate",
        (v.status = 'open' AND v."dueDate" IS NOT NULL AND v."dueDate" < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date) AS overdue,
        (SELECT count(*)::integer FROM field_data_investigation_findings x WHERE x."investigationId" = v.id) AS findings
      FROM field_data_investigations v WHERE v."projectId" = ${project.id}
        ${query.status == null ? sql`` : sql`AND v.status = ${query.status}`}
        ${query.assignee === 'unassigned' ? sql`AND v."assignedTo" IS NULL` : assigneeId == null ? sql`` : sql`AND v."assignedTo" = ${assigneeId}`}
        ${query.overdue === 'true' ? sql`AND v.status = 'open' AND v."dueDate" < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date` : sql``}
      ORDER BY v."updatedAt" DESC, v.id LIMIT 200`);
  }));

  service.get(`${base}/assignees`, endpoint(async (container, { auth, params }, _, response) => {
    const project = await projectFor(container, auth, params);
    const candidates = await assignees(container.db, project);
    response.set('Cache-Control', 'private, no-store');
    return { candidates: candidates.slice(0, 200), truncated: candidates.length > 200 };
  }));

  service.get(`${base}/workload`, endpoint(async (container, { auth, params }, _, response) => {
    const project = await projectFor(container, auth, params);
    const rows = await container.db.any(sql`${eligibleManagers(project)}, ${openCounts(project)}
      SELECT counts."assignedTo", eligible."displayName" AS name, counts.open, counts.overdue
      FROM counts LEFT JOIN eligible ON eligible.id=counts."assignedTo"`);
    const total = { open: 0, overdue: 0 }; const unassigned = { open: 0, overdue: 0 }; const unavailable = { open: 0, overdue: 0 }; const managers = [];
    for (const row of rows) {
      total.open += row.open; total.overdue += row.overdue;
      const bucket = row.assignedTo == null ? unassigned : row.name == null ? unavailable : null;
      if (bucket) { bucket.open += row.open; bucket.overdue += row.overdue; } else managers.push({ id: row.assignedTo, name: row.name, open: row.open, overdue: row.overdue });
    }
    managers.sort((a, b) => b.open - a.open || a.name.localeCompare(b.name) || a.id - b.id);
    response.set('Cache-Control', 'private, no-store');
    return { total, unassigned, unavailable, managers: managers.slice(0, 200), omittedManagers: Math.max(0, managers.length - 200) };
  }));

  // Inbox results contain no title, findings, or assignee information. Opening
  // the case uses the standard detail endpoint and its current access checks.
  const withInbox = async (container, auth, params, query) => {
    const project = await projectFor(container, auth, params);
    const actor = auth.actor.orNull();
    if (actor?.type !== 'user') throw Problem.user.notFound();
    return container.transacting(async ({ db }) => {
      await lockGrant(db, actor.id, project.acteeId, 'project.update');
      return query(db, project.id, actor.id);
    });
  };

  service.get(`${base}/notifications`, endpoint(async (container, { auth, params }, _, response) => {
    const items = await withInbox(container, auth, params, (db, projectId, actorId) => db.any(sql`
      SELECT * FROM (
        SELECT n.id, n."investigationId", n."createdAt", 'assignment' AS kind, NULL::text AS "dueDate"
        FROM field_data_investigation_notifications n JOIN field_data_investigations v ON v.id = n."investigationId"
        WHERE v."projectId" = ${projectId} AND v.status = 'open' AND v."assignedTo" = ${actorId}
          AND n."recipientId" = ${actorId} AND n."readAt" IS NULL
        UNION ALL
        SELECT r.id, r."investigationId", ((r."dueDate" + 1)::timestamp AT TIME ZONE 'UTC'),
          'overdue', to_char(r."dueDate", 'YYYY-MM-DD')
        FROM field_data_investigation_due_reminders r JOIN field_data_investigations v ON v.id = r."investigationId"
        WHERE v."projectId" = ${projectId} AND v.status = 'open' AND v."assignedTo" = ${actorId}
          AND r."recipientId" = ${actorId} AND r."readAt" IS NULL AND r."dueDate" = v."dueDate"
          AND r."dueDate" < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
      ) inbox ORDER BY "createdAt" DESC, id LIMIT 50`));
    response.set('Cache-Control', 'private, no-store');
    return { items };
  }));

  service.post(`${base}/notifications/:notificationId/read`, endpoint(async (container, { auth, params }, _, response) => {
    if (!UUID_PATTERN.test(params.notificationId)) throw Problem.user.notFound();
    await withInbox(container, auth, params, async (db, projectId, actorId) => {
      await db.query(sql`
        UPDATE field_data_investigation_due_reminders r SET "readAt" = COALESCE(r."readAt", clock_timestamp())
        FROM field_data_investigations v
        WHERE r.id = ${params.notificationId} AND v.id = r."investigationId"
          AND v."projectId" = ${projectId} AND v.status = 'open'
          AND v."assignedTo" = ${actorId} AND r."recipientId" = ${actorId}
          AND r."dueDate" = v."dueDate" AND r."dueDate" < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date`);
      await db.query(sql`
      UPDATE field_data_investigation_notifications n SET "readAt" = COALESCE(n."readAt", clock_timestamp())
      FROM field_data_investigations v
      WHERE n.id = ${params.notificationId} AND v.id = n."investigationId"
        AND v."projectId" = ${projectId} AND v.status = 'open'
        AND v."assignedTo" = ${actorId} AND n."recipientId" = ${actorId}`);
    });
    response.set('Cache-Control', 'private, no-store');
    return { ok: true };
  }));

  service.post(base, endpoint(async (container, { auth, params, body }, _, response) => {
    const project = await projectFor(container, auth, params);
    if (body == null || typeof body !== 'object' || Object.keys(body).some((k) => !['requestId', 'title', 'findingIds', 'autoAssign'].includes(k)))
      throw invalid('body', 'it may have only requestId, title, findingIds and autoAssign');
    if (!UUID_PATTERN.test(body.requestId ?? '')) throw invalid('requestId', 'it must be a UUID');
    const title = text(body.title, 'title', 200);
    const findingIds = findingIdsOf(body.findingIds ?? []);
    if (Object.hasOwn(body, 'autoAssign') && typeof body.autoAssign !== 'boolean') throw invalid('autoAssign', 'it must be true or false');
    const autoAssign = body.autoAssign === true;
    const requestHash = createHash('sha256').update(JSON.stringify({ title, findingIds, ...(autoAssign ? { autoAssign } : {}) })).digest('hex');
    const actorId = auth.actor.map((actor) => actor.id).orNull();
    const result = await container.transacting(async ({ db }) => {
      await lockWorkload(db, project);
      const active = await db.oneFirst(sql`SELECT archived IS NOT TRUE FROM projects WHERE id = ${project.id} FOR UPDATE`);
      const [existing] = await db.any(sql`SELECT id, revision, "requestHash" FROM field_data_investigations
        WHERE "projectId" = ${project.id} AND "requestId" = ${body.requestId}`);
      if (existing != null) {
        if (existing.requestHash !== requestHash) throw invalid('requestId', 'it was already used for another investigation');
        return { ...existing, replayed: true };
      }
      await checkFindings(db, project.id, findingIds);
      const selected = autoAssign && active ? await chooseAssignee(db, project, findingIds) : null;
      const created = await db.one(sql`INSERT INTO field_data_investigations ("projectId", "requestId", "requestHash", title, "openedBy", "assignedTo")
        VALUES (${project.id}, ${body.requestId}, ${requestHash}, ${title}, ${actorId}, ${selected?.id ?? null}) RETURNING id, revision`);
      if (findingIds.length > 0) await db.query(sql`INSERT INTO field_data_investigation_findings ("investigationId", "findingId", "addedBy")
        SELECT ${created.id}, unnest(${sql.array(findingIds, 'int4')}), ${actorId}`);
      await addEvent(db, created.id, actorId, 'opened', { findingIds });
      if (selected) await replaceNotification(db, created.id, selected.id);
      await audit(db, actorId, project, 'field_data.investigation.open', { investigationId: created.id });
      if (autoAssign) {
        let reason = active ? 'no-eligible-manager' : 'project-archived';
        let note = active ? 'Automatic assignment left this investigation unassigned because no active manager could read all included findings.'
          : 'Automatic assignment left this investigation unassigned because the project is archived.';
        if (selected) {
          reason = 'lightest-open-workload';
          note = `Automatically assigned to ${selected.displayName}, an eligible manager with the fewest open investigations (${selected.open} before assignment). Equal workloads are resolved by manager ID.`;
        }
        await addEvent(db, created.id, actorId, 'note', { note });
        await audit(db, actorId, project, 'field_data.investigation.auto_assignment', {
          investigationId: created.id, assignedTo: selected?.id ?? null, openBeforeAssignment: selected?.open ?? null, policyVersion: 1, reason
        });
      }
      return { ...created, replayed: false };
    });
    respond(response, result.revision);
    response.set('Idempotency-Status', result.replayed ? 'replayed' : 'created');
    response.status(201);
    return detail(container, auth, project, result.id);
  }));

  // F7: how the project's investigations ended. Registered before `/:id`.
  service.get(`${base}/outcomes`, endpoint(async (container, { auth, params }, _, response) => {
    const project = await projectFor(container, auth, params);
    const readable = await readableForms(container, auth, project.id);
    const investigations = await container.db.any(sql`SELECT v.id, v.status, v.disposition, v."openedAt",
        (SELECT max(e."createdAt") FROM field_data_investigation_events e WHERE e."investigationId" = v.id AND e.kind = 'closed') AS "closedAt",
        EXISTS (SELECT 1 FROM field_data_investigation_events e WHERE e."investigationId" = v.id AND e.kind = 'reopened') AS reopened
      FROM field_data_investigations v WHERE v."projectId" = ${project.id}`);
    // A pair's other submission is in the form its evidence names (a
    // cross-form finding), or else in the finding's own form.
    const rows = await container.db.any(sql`SELECT x."findingId", x."investigationId", ${familyOf} AS family,
        i."formId", i."instanceId", i."relatedInstanceId",
        COALESCE((SELECT o->>'xmlFormId' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(i.evidence->'others') = 'array'
          THEN i.evidence->'others' ELSE '[]'::jsonb END) o WHERE o->>'instanceId' = i."relatedInstanceId" LIMIT 1), f."xmlFormId") AS "relatedXmlFormId"
      FROM field_data_investigation_findings x
      JOIN field_data_investigations v ON v.id = x."investigationId" AND v."projectId" = ${project.id} AND v.status = 'closed'
      JOIN field_data_integrity_flags i ON i.id = x."findingId"
      JOIN forms f ON f.id = i."formId"`);
    const formIds = new Map((await container.db.any(sql`SELECT id, "xmlFormId" FROM forms
      WHERE "projectId" = ${project.id} AND "deletedAt" IS NULL`)).map((row) => [row.xmlFormId, row.id]));
    // Each side is looked up only in its own form, and only when that form is readable.
    const sides = rows.filter((r) => readable.has(r.formId)).flatMap((r) => {
      const related = r.relatedInstanceId == null ? [] : [{ formId: formIds.get(r.relatedXmlFormId), instanceId: r.relatedInstanceId }];
      return [{ formId: r.formId, instanceId: r.instanceId }, ...related];
    }).filter((side) => side.formId != null && readable.has(side.formId));
    const submissions = sides.length === 0 ? [] : await container.db.any(sql`SELECT s."formId", s."instanceId", s."submitterId"
      FROM submissions s
      JOIN unnest(${sql.array(sides.map((x) => x.formId), 'int4')}, ${sql.array(sides.map((x) => x.instanceId), 'text')}) AS k("formId", "instanceId")
        ON k."formId" = s."formId" AND k."instanceId" = s."instanceId"
      WHERE s."deletedAt" IS NULL AND s.draft = false`);
    const submitter = (formId, instanceId) => {
      const found = submissions.find((s) => s.formId === formId && s.instanceId === instanceId);
      return found == null ? null : found.submitterId;
    };
    const findings = rows.map((r) => ({
      findingId: r.findingId, investigationId: r.investigationId, family: r.family, readable: readable.has(r.formId),
      collectors: readable.has(r.formId)
        ? [submitter(r.formId, r.instanceId),
          ...(r.relatedInstanceId == null ? [] : [submitter(formIds.get(r.relatedXmlFormId), r.relatedInstanceId)])]
        : []
    }));
    const actorIds = [...new Set(findings.flatMap((f) => f.collectors).filter((id) => id != null))];
    const names = new Map(actorIds.length === 0 ? [] : (await container.db.any(sql`SELECT id, "displayName" FROM actors
      WHERE id = ANY(${sql.array(actorIds, 'int4')})`)).map((a) => [a.id, a.displayName]));
    response.set('Cache-Control', 'private, no-store');
    return outcomes({ investigations, findings, names });
  }));

  service.get(`${base}/:id`, endpoint(async (container, { auth, params }, _, response) => {
    const project = await projectFor(container, auth, params);
    const result = await detail(container, auth, project, params.id);
    respond(response, result.revision);
    return result;
  }));

  // A change of state: checked against the revision, then recorded.
  const change = (apply, affectsWorkload = false) => endpoint(async (container, { auth, params, body, headers }, _, response) => {
    const project = await projectFor(container, auth, params);
    if (body == null || typeof body !== 'object') throw invalid('body', 'it must be an object');
    const actorId = auth.actor.map((actor) => actor.id).orNull();
    const revision = await container.transacting(async ({ db }) => {
      if (affectsWorkload) await lockWorkload(db, project);
      const current = await getInvestigation(db, project.id, params.id, true);
      if (current.revision !== revisionOf(headers)) throw Problem.user.investigationRevisionStale();
      const bumped = await apply({ db, project, current, body, actorId });
      if (!bumped) return current.revision;
      const updated = await db.one(sql`UPDATE field_data_investigations SET revision = revision + 1, "updatedAt" = clock_timestamp()
        WHERE id = ${current.id} RETURNING revision`);
      return updated.revision;
    });
    const result = await detail(container, auth, project, params.id);
    respond(response, revision);
    return result;
  });

  service.post(`${base}/:id/assignment`, change(async ({ db, project, current, body, actorId }) => {
    if (Object.keys(body).some(key => !['assignedTo', 'dueDate', 'reason'].includes(key)) ||
      !Object.hasOwn(body, 'assignedTo') || !Object.hasOwn(body, 'dueDate')) throw invalid('body', 'provide assignedTo, dueDate and reason');
    if (current.status !== 'open') throw Problem.user.investigationState({ status: current.status });
    if (body.assignedTo !== null && (!Number.isSafeInteger(body.assignedTo) || body.assignedTo < 1)) throw invalid('assignedTo', 'choose a project manager or leave unassigned');
    const date = body.dueDate;
    if (date !== null && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000-') || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)) throw invalid('dueDate', 'use a valid YYYY-MM-DD date or leave it empty');
    const reason = text(body.reason, 'reason', 2000);
    const candidates = await assignees(db, project);
    const selected = body.assignedTo == null ? null : candidates.find(candidate => candidate.id === body.assignedTo);
    if (body.assignedTo != null && selected == null) throw invalid('assignedTo', 'choose an active project manager');
    await lockGrant(db, actorId, project.acteeId, 'project.update');
    if (selected) {
      await lockGrant(db, selected.id, project.acteeId, 'project.update');
      const active = await db.maybeOne(sql`SELECT id FROM actors WHERE id = ${selected.id} AND type = 'user' AND "deletedAt" IS NULL FOR SHARE`);
      if (!active) throw invalid('assignedTo', 'choose an active project manager');
    }
    await db.query(sql`UPDATE field_data_investigations SET "assignedTo" = ${body.assignedTo}, "dueDate" = ${date}::date WHERE id = ${current.id}`);
    if (current.assignedTo !== body.assignedTo) await replaceNotification(db, current.id, body.assignedTo);
    await scheduleDueReminder(db, current.id, body.assignedTo, date);
    await addEvent(db, current.id, actorId, 'note', { note: `Assignment changed: ${selected?.displayName ?? 'Unassigned'}; due ${date ?? 'not set'}. Reason: ${reason}` });
    await audit(db, actorId, project, 'field_data.investigation.assignment', { investigationId: current.id, assignedTo: body.assignedTo, dueDate: date });
    return true;
  }, true));

  service.post(`${base}/:id/findings`, change(async ({ db, project, current, body, actorId }) => {
    if (Object.keys(body).some((k) => k !== 'findingIds')) throw invalid('body', 'it may have only findingIds');
    const findingIds = findingIdsOf(body.findingIds);
    if (current.status !== 'open') throw Problem.user.investigationState({ status: current.status });
    await checkFindings(db, project.id, findingIds);
    const added = (await db.any(sql`INSERT INTO field_data_investigation_findings ("investigationId", "findingId", "addedBy")
      SELECT ${current.id}, unnest(${sql.array(findingIds, 'int4')}), ${actorId}
      ON CONFLICT DO NOTHING RETURNING "findingId"`)).map((row) => row.findingId).sort((a, b) => a - b);
    if (added.length === 0) return false;
    const total = await db.oneFirst(sql`SELECT count(*)::integer FROM field_data_investigation_findings WHERE "investigationId" = ${current.id}`);
    if (total > MAX_FINDINGS) throw invalid('findingIds', `an investigation may cover at most ${MAX_FINDINGS} findings`);
    await addEvent(db, current.id, actorId, 'findings-added', { findingIds: added });
    return true;
  }));

  service.post(`${base}/:id/close`, change(async ({ db, project, current, body, actorId }) => {
    if (Object.keys(body).some((k) => !['disposition', 'conclusion'].includes(k))) throw invalid('body', 'it may have only disposition and conclusion');
    if (!DISPOSITIONS.includes(body.disposition)) throw invalid('disposition', `it must be one of ${DISPOSITIONS.join(', ')}`);
    const conclusion = text(body.conclusion, 'conclusion', 4000);
    if (current.status !== 'open') throw Problem.user.investigationState({ status: current.status });
    await db.query(sql`UPDATE field_data_investigations SET status = 'closed', disposition = ${body.disposition} WHERE id = ${current.id}`);
    await replaceNotification(db, current.id, null);
    await scheduleDueReminder(db, current.id, null, null);
    await addEvent(db, current.id, actorId, 'closed', { note: conclusion, disposition: body.disposition });
    await audit(db, actorId, project, 'field_data.investigation.close', { investigationId: current.id, disposition: body.disposition });
    return true;
  }, true));

  service.post(`${base}/:id/reopen`, change(async ({ db, project, current, body, actorId }) => {
    if (Object.keys(body).some((k) => k !== 'reason')) throw invalid('body', 'it may have only reason');
    const reason = text(body.reason, 'reason', 4000);
    if (current.status !== 'closed') throw Problem.user.investigationState({ status: current.status });
    await db.query(sql`UPDATE field_data_investigations SET status = 'open', disposition = NULL WHERE id = ${current.id}`);
    const dueDate = current.dueDate == null ? null : new Date(current.dueDate).toISOString().slice(0, 10);
    await scheduleDueReminder(db, current.id, current.assignedTo, dueDate);
    await addEvent(db, current.id, actorId, 'reopened', { note: reason });
    await audit(db, actorId, project, 'field_data.investigation.reopen', { investigationId: current.id });
    return true;
  }, true));

  // Notes need no revision: they only add to the history.
  service.post(`${base}/:id/notes`, endpoint(async (container, { auth, params, body }, _, response) => {
    const project = await projectFor(container, auth, params);
    if (body == null || typeof body !== 'object' || Object.keys(body).some((k) => k !== 'note')) throw invalid('body', 'it may have only note');
    const note = text(body.note, 'note', 4000);
    const actorId = auth.actor.map((actor) => actor.id).orNull();
    await container.transacting(async ({ db }) => {
      const current = await getInvestigation(db, project.id, params.id, true);
      await addEvent(db, current.id, actorId, 'note', { note });
      await db.query(sql`UPDATE field_data_investigations SET "updatedAt" = clock_timestamp() WHERE id = ${current.id}`);
    });
    const result = await detail(container, auth, project, params.id);
    respond(response, result.revision);
    response.status(201);
    return result;
  }));
};
