// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
const { sql } = require('slonik');
const { Form } = require('../model/frames');
const { getOrNotFound } = require('../util/promise');
const { UUID_PATTERN } = require('../util/claim-versioning');
const { requestBackcheck } = require('../util/backcheck-request');
const geo = require('../util/geo-assessments');
const Problem = require('../util/problem');

const invalid = () => Problem.user.geoAssessmentInvalid();
const conflict = () => Problem.user.geoAssessmentConflict();
const caseFor = (db, definitionId) => db.maybeOne(sql`
  SELECT c.id, c."claimVersionId", c.revision, c.status, c."assignedTo" FROM field_data_review_cases c
  JOIN field_data_claim_versions v ON v.id = c."claimVersionId"
  WHERE v."submissionDefId" = ${definitionId} AND c.status <> 'superseded'`);
const taskFor = (db, analysisId, backcheckId) => db.maybeOne(sql`
  SELECT t.*, b.status, b."responseFormId", b."responseSubmissionDefId"
  FROM field_data_geo_field_tasks t JOIN field_data_backchecks b ON b.id = t."backcheckId"
  WHERE t."analysisId" = ${analysisId} AND b.id = ${backcheckId} FOR UPDATE OF b`);

// The raster engine exports the four corners of the cluster's bounding box
// in grid order. Choose an actual cluster pixel near the centre of that box.
const locationFor = candidate => {
  if (candidate.geometry.type !== 'Polygon' || candidate.geometry.coordinates[0].length !== 5) throw conflict();
  const [topLeft, topRight, , bottomLeft] = candidate.geometry.coordinates[0];
  const pixels = candidate.cells.map(index => ({ x: index % 32, y: Math.floor(index / 32) }));
  const xs = pixels.map(pixel => pixel.x);
  const ys = pixels.map(pixel => pixel.y);
  const xMin = Math.min(...xs);
  const yMin = Math.min(...ys);
  const xMax = Math.max(...xs);
  const yMax = Math.max(...ys);
  const distance = ({ x, y }) => Math.hypot(x - (xMin + xMax) / 2, y - (yMin + yMax) / 2);
  const pixel = pixels.reduce((closest, item) => (distance(item) < distance(closest) ? item : closest));
  const u = (pixel.x - xMin + 0.5) / (xMax - xMin + 1);
  const v = (pixel.y - yMin + 0.5) / (yMax - yMin + 1);
  const wrappedDelta = longitude => ((longitude - topLeft[0] + 540) % 360) - 180;
  return {
    latitude: topLeft[1] + u * (topRight[1] - topLeft[1]) + v * (bottomLeft[1] - topLeft[1]),
    longitude: ((topLeft[0] + u * wrappedDelta(topRight[0]) + v * wrappedDelta(bottomLeft[0]) + 540) % 360) - 180
  };
};

module.exports = (service, endpoint, { root, scope, sourceFor, lockPermissions }) => {
  const route = `${root}/:analysisId/field-tasks`;
  const lockRead = async (db, auth, form) => {
    const grant = await db.maybeOne(sql`WITH RECURSIVE implied(id) AS (
      (SELECT ${form.acteeId}::varchar) UNION (SELECT unnest(ARRAY[parent,species]) FROM actees JOIN implied ON implied.id = actees.id))
      SELECT ass."actorId" FROM assignments ass JOIN implied ON implied.id = ass."acteeId" JOIN roles r ON r.id = ass."roleId"
      WHERE ass."actorId" = ${auth.actor.get().id} AND r.verbs ? 'submission.read' LIMIT 1 FOR SHARE OF ass, r`);
    if (!grant) throw Problem.user.notFound();
  };
  const targetFor = async (c, auth, params, form, write = false) => {
    if (!UUID_PATTERN.test(params.analysisId)) throw Problem.user.notFound();
    if (write) await lockPermissions(c, auth.actor.get().id, form);
    const target = await sourceFor(c.db, form, params, write);
    const row = await c.db.maybeOne(sql`SELECT a.id, a.result, a."sourceFingerprint"
      FROM field_data_geo_analyses a JOIN submission_defs sd ON sd.id = a."submissionDefId"
      WHERE a.id = ${params.analysisId} AND sd."submissionId" = ${target.row.submissionId} AND a.status = 'complete'
      ${write ? sql`FOR UPDATE OF a` : sql``}`);
    if (!row || row.result.status !== 'analysed') throw Problem.user.notFound();
    const current = row.sourceFingerprint === target.source.fingerprint;
    if (write && (!current || target.row.archived)) throw conflict();
    return { ...row, current, archived: target.row.archived, reviewCase: await caseFor(c.db, target.row.id) };
  };
  const responseFormFor = (tx, projectId, xmlFormId) =>
    tx.Forms.getByProjectAndXmlFormId(projectId, xmlFormId, Form.WithoutDef, Form.WithoutXml).then(getOrNotFound);

  service.get(route, endpoint(async (c, { auth, params }, _, response) => {
    const form = await scope(c, auth, params);
    const target = await targetFor(c, auth, params, form);
    const rows = await c.db.any(sql`SELECT t."candidateId", t."backcheckId", t."reviewId", b.status, f."xmlFormId",
      CASE WHEN s.id IS NOT NULL THEN b."responseInstanceId" END AS "responseInstanceId",
      (s.id IS NOT NULL AND sd.current AND fd."keyId" IS NULL AND p.origin = 'collected'
        AND p."integrityHash" = encode(sha256(convert_to(sd.xml, 'UTF8')), 'hex')) IS TRUE AS "canRecordOutcome",
      CASE WHEN s.id IS NOT NULL THEN o.verdict END AS verdict,
      CASE WHEN s.id IS NOT NULL THEN o.reason END AS reason,
      CASE WHEN s.id IS NOT NULL THEN o."reviewedAt" END AS "reviewedAt"
      FROM field_data_geo_field_tasks t JOIN field_data_backchecks b ON b.id = t."backcheckId"
      JOIN forms f ON f.id = b."responseFormId" AND f."deletedAt" IS NULL
      LEFT JOIN submission_defs sd ON sd.id = b."responseSubmissionDefId"
      LEFT JOIN form_defs fd ON fd.id = sd."formDefId"
      LEFT JOIN field_data_submission_provenance p ON p."submissionDefId" = sd.id
      LEFT JOIN submissions s ON s.id = sd."submissionId" AND s."deletedAt" IS NULL
      LEFT JOIN field_data_geo_field_outcomes o ON o."backcheckId" = t."backcheckId"
      WHERE t."analysisId" = ${target.id} ORDER BY b."createdAt" DESC, b.id LIMIT 100`);
    const ids = [...new Set(rows.map(row => row.xmlFormId))];
    const readable = await Promise.all(ids.map(async id => {
      const source = await c.Forms.getByProjectAndXmlFormId(form.projectId, id, Form.WithoutDef, Form.WithoutXml);
      return source.isDefined() && await auth.can('submission.read', source.get()) ? id : null;
    }));
    const actor = auth.actor.orNull();
    const { reviewCase } = target;
    const canReview = target.current && !target.archived && actor?.type === 'user' && await auth.can('submission.update', form);
    response.set('Cache-Control', 'private, no-store');
    return { canReview, caseId: reviewCase?.id ?? null, revision: reviewCase?.revision ?? null,
      canDispatch: canReview && reviewCase?.status === 'in-review' && reviewCase.assignedTo === actor.id,
      items: rows.filter(row => readable.includes(row.xmlFormId)) };
  }));

  service.post(route, endpoint(async (c, { auth, params, body }, _, response) => {
    const form = await scope(c, auth, params, true);
    if (!geo.exact(body, ['requestId', 'candidateId', 'revision', 'assignedTo', 'responseXmlFormId'])
        || !UUID_PATTERN.test(body.requestId ?? '') || !Number.isInteger(body.candidateId)
        || !Number.isSafeInteger(body.revision) || !Number.isSafeInteger(body.assignedTo) || body.assignedTo < 1
        || typeof body.responseXmlFormId !== 'string' || !body.responseXmlFormId || body.responseXmlFormId.length > 255) throw invalid();
    const actor = auth.actor.get();
    const requestHash = geo.hash({ actorId: actor.id, ...body });
    const result = await c.transacting(async tx => {
      const target = await targetFor(tx, auth, params, form, true);
      const responseForm = await responseFormFor(tx, form.projectId, body.responseXmlFormId);
      await lockRead(tx.db, auth, responseForm);
      const prior = await tx.db.maybeOne(sql`SELECT "backcheckId", "requestHash" FROM field_data_geo_field_tasks
        WHERE "analysisId" = ${target.id} AND "requestId" = ${body.requestId}`);
      if (prior) {
        if (prior.requestHash !== requestHash) throw conflict();
        return { id: prior.backcheckId, replayed: true };
      }
      const candidate = target.result.candidates.find(item => item.id === body.candidateId);
      const review = await tx.db.maybeOne(sql`SELECT id, action FROM field_data_geo_candidate_reviews
        WHERE "analysisId" = ${target.id} AND "candidateId" = ${body.candidateId} ORDER BY sequence DESC LIMIT 1`);
      const taskCount = await tx.db.oneFirst(sql`SELECT count(*)::integer FROM field_data_geo_field_tasks WHERE "analysisId" = ${target.id}`);
      const active = await tx.db.maybeOne(sql`SELECT 1 FROM field_data_geo_field_tasks t
        JOIN field_data_backchecks b ON b.id = t."backcheckId"
        WHERE t."analysisId" = ${target.id} AND t."candidateId" = ${body.candidateId} AND b.status <> 'cancelled' LIMIT 1`);
      if (!candidate || review?.action !== 'approve' || !target.reviewCase || active || taskCount >= 100) throw conflict();
      const point = locationFor(candidate);
      const question = `Verify the area near ${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)} if safe and permitted. Describe the current conditions and any independently documented changes between ${target.result.provider.before.at.slice(0, 10)} and ${target.result.provider.after.at.slice(0, 10)}. Record the observation date, location and supporting evidence where permitted. Record uncertainty or inability to visit. Satellite imagery flagged a possible change.`;
      const backcheck = await requestBackcheck(tx.db, { ...body, caseId: target.reviewCase.id,
        projectId: form.projectId, formActeeId: form.acteeId, responseForm,
        claimVersionId: target.reviewCase.claimVersionId,
        reviewerId: actor.id, question, dueAt: null, requestHash });
      await tx.db.query(sql`INSERT INTO field_data_geo_field_tasks
        ("analysisId", "candidateId", "reviewId", "backcheckId", "requestId", "requestHash", latitude, longitude)
        VALUES (${target.id}, ${candidate.id}, ${review.id}, ${backcheck.id}, ${body.requestId}, ${requestHash}, ${point.latitude.toFixed(5)}::double precision, ${point.longitude.toFixed(5)}::double precision)`);
      await tx.Audits.log(actor, 'field_data.geo.field_task.requested', form,
        { analysisId: target.id, candidateId: candidate.id, backcheckId: backcheck.id });
      return { id: backcheck.id, replayed: false };
    });
    response.set('Cache-Control', 'private, no-store');
    response.status(result.replayed ? 200 : 201);
    return result;
  }));

  service.post(`${route}/:backcheckId/outcome`, endpoint(async (c, { auth, params, body }, _, response) => {
    const form = await scope(c, auth, params, true);
    if (!UUID_PATTERN.test(params.backcheckId)) throw Problem.user.notFound();
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (!geo.exact(body, ['requestId', 'verdict', 'reason', 'reviewedResponse']) || !UUID_PATTERN.test(body.requestId ?? '')
        || body.reviewedResponse !== true || !['confirmed', 'refuted', 'inconclusive'].includes(body.verdict) || reason.length < 10 || reason.length > 2000) throw invalid();
    const actor = auth.actor.get();
    const digest = geo.hash({ actorId: actor.id, verdict: body.verdict, reason, requestId: body.requestId });
    const result = await c.transacting(async tx => {
      const target = await targetFor(tx, auth, params, form, true);
      const task = await taskFor(tx.db, target.id, params.backcheckId);
      if (!task) throw Problem.user.notFound();
      const evidence = await tx.db.maybeOne(sql`SELECT f."acteeId"
        FROM submission_defs sd JOIN submissions s ON s.id = sd."submissionId"
        JOIN form_defs fd ON fd.id = sd."formDefId"
        JOIN field_data_submission_provenance p ON p."submissionDefId" = sd.id AND p.origin = 'collected'
          AND p."integrityHash" = encode(sha256(convert_to(sd.xml, 'UTF8')), 'hex')
        JOIN forms f ON f.id = s."formId" AND f.id = ${task.responseFormId} AND f."projectId" = ${form.projectId}
        WHERE sd.id = ${task.responseSubmissionDefId} AND sd.current AND fd."keyId" IS NULL
          AND s."deletedAt" IS NULL AND f."deletedAt" IS NULL AND NOT s.draft FOR SHARE OF sd,s,f`);
      if (task.status !== 'linked' || !evidence) throw conflict();
      await lockRead(tx.db, auth, evidence);
      const prior = await tx.db.maybeOne(sql`SELECT "requestHash" FROM field_data_geo_field_outcomes WHERE "backcheckId" = ${task.backcheckId}`);
      if (prior && prior.requestHash !== digest) throw conflict();
      if (!prior) {
        await tx.db.query(sql`INSERT INTO field_data_geo_field_outcomes ("backcheckId","actorId","requestId","requestHash",verdict,reason)
          VALUES (${task.backcheckId}, ${actor.id}, ${body.requestId}, ${digest}, ${body.verdict}, ${reason})`);
        await tx.Audits.log(actor, 'field_data.geo.field_task.outcome', form,
          { analysisId: target.id, candidateId: task.candidateId, backcheckId: task.backcheckId, verdict: body.verdict });
      }
      return { replayed: !!prior };
    });
    response.set('Cache-Control', 'private, no-store');
    return result;
  }));
};
