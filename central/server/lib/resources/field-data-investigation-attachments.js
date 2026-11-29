// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
const { createHash } = require('node:crypto');
const { raw } = require('body-parser');
const { sql } = require('slonik');
const { UUID_PATTERN } = require('../util/claim-versioning');
const { lockGrant } = require('../util/knowledge-data');
const { isDue, utcToday } = require('../util/investigation-attachment-review');
const { contentDisposition } = require('../util/http');
const Problem = require('../util/problem');

const MAX_FILES = 10;
const MAX_BYTES = 5 * 1024 * 1024;
const invalid = (reason) => Problem.user.investigationInvalid({ field: 'attachment', reason });
const parseBytes = raw({ type: 'application/octet-stream', limit: MAX_BYTES, inflate: false });
const readBytes = (request, response) => new Promise((resolve, reject) => {
  if (request.headers['content-type'] !== 'application/octet-stream') {
    request.resume();
    reject(invalid('upload the file as application/octet-stream'));
    return;
  }
  parseBytes(request, response, error => {
    if (error || !Buffer.isBuffer(request.body) || request.body.length === 0)
      reject(invalid('the file must contain between 1 byte and 5 MiB'));
    else resolve(request.body);
  });
});
const fileName = header => {
  let name;
  try { name = decodeURIComponent(header).trim(); } catch { throw invalid('provide a valid filename'); }
  if (typeof header !== 'string' || !name || name.length > 255 || name === '.' || name === '..' ||
    /[/\\\p{Cc}\p{Cf}]/u.test(name)) throw invalid('provide a filename of 1 to 255 characters without path separators or controls');
  return name;
};

module.exports = (service, endpoint, { base, projectFor, getInvestigation, addEvent, audit }) => {
  const root = `${base}/:id/attachments`;
  const scope = async (container, auth, params) => {
    if (!UUID_PATTERN.test(params.id) ||
      (params.attachmentId != null && !UUID_PATTERN.test(params.attachmentId))) throw Problem.user.notFound();
    const project = await projectFor(container, auth, params);
    if (auth.actor.orNull()?.type !== 'user') throw Problem.user.notFound();
    return project;
  };
  const inCase = (container, auth, project, params, write, evaluate) => container.transacting(async ({ db }) => {
    const { id: actorId } = auth.actor.get();
    await lockGrant(db, actorId, project.acteeId, 'project.update');
    const current = await getInvestigation(db, project.id, params.id, write);
    return evaluate(db, current, actorId);
  });
  const noStore = response => response.set('Cache-Control', 'private, no-store');
  const ensureOpen = current => {
    if (current.status !== 'open') throw Problem.user.investigationState({ status: current.status });
  };
  const recordChange = async (db, project, current, actorId, kind, attachment) => {
    await addEvent(db, current.id, actorId, 'note', {
      note: `Attachment ${kind}: ${attachment.name} (${attachment.size} bytes).`
    });
    await audit(db, actorId, project, `field_data.investigation.attachment.${kind}`, {
      investigationId: current.id, attachmentId: attachment.id, size: attachment.size, sha256: attachment.sha256
    });
    await db.query(sql`UPDATE field_data_investigations SET "updatedAt" = clock_timestamp() WHERE id = ${current.id}`);
  };

  service.get(root, endpoint(async (c, { auth, params }, _, response) => {
    const project = await scope(c, auth, params);
    const items = await inCase(c, auth, project, params, false, (db, current) => db.any(sql`
      SELECT attachment.id, attachment.name, attachment.size, attachment.sha256, attachment."addedAt", a."displayName" AS "addedByName",
        ${isDue(sql`policy.days`)} AS "reviewDue", to_char(attachment."nextReviewDate", 'YYYY-MM-DD') AS "nextReviewDate"
      FROM field_data_investigation_attachments attachment LEFT JOIN actors a ON a.id = attachment."addedBy" AND a."deletedAt" IS NULL
      LEFT JOIN field_data_investigation_attachment_review policy ON policy."projectId" = ${project.id}
      WHERE attachment."investigationId" = ${current.id} AND attachment."removedAt" IS NULL
      ORDER BY attachment."addedAt" DESC, attachment.id`));
    noStore(response);
    return { items, maxBytes: MAX_BYTES, maxFiles: MAX_FILES };
  }));

  service.put(`${root}/:attachmentId`, endpoint(async (c, { auth, params, headers }, request, response) => {
    const project = await scope(c, auth, params);
    const name = fileName(headers['x-attachment-name']);
    const bytes = await readBytes(request, response);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const result = await inCase(c, auth, project, params, true, async (db, current, actorId) => {
      const existing = await db.maybeOne(sql`
        SELECT name, sha256, "addedBy", "removedAt" FROM field_data_investigation_attachments
        WHERE "investigationId" = ${current.id} AND id = ${params.attachmentId}`);
      if (existing) {
        if (existing.addedBy !== actorId || existing.name !== name || existing.sha256 !== sha256)
          throw invalid('this upload ID is already in use');
        return { replayed: true, removed: existing.removedAt != null };
      }
      ensureOpen(current);
      const count = await db.oneFirst(sql`SELECT count(*)::integer FROM field_data_investigation_attachments
        WHERE "investigationId" = ${current.id} AND "removedAt" IS NULL`);
      if (count >= MAX_FILES) throw invalid(`remove an existing attachment before adding more than ${MAX_FILES}`);
      const attachment = await db.one(sql`INSERT INTO field_data_investigation_attachments
        ("investigationId", id, name, size, sha256, content, "addedBy")
        VALUES (${current.id}, ${params.attachmentId}, ${name}, ${bytes.length}, ${sha256}, ${sql.binary(bytes)}, ${actorId})
        RETURNING id, name, size, sha256`);
      await recordChange(db, project, current, actorId, 'added', attachment);
      return { replayed: false, removed: false };
    });
    noStore(response);
    response.status(result.replayed ? 200 : 201);
    return result;
  }));

  service.get(`${root}/:attachmentId`, endpoint(async (c, { auth, params }, _, response) => {
    const project = await scope(c, auth, params);
    const attachment = await inCase(c, auth, project, params, false, (db, current) => db.maybeOne(sql`
      SELECT name, content FROM field_data_investigation_attachments
      WHERE "investigationId" = ${current.id} AND id = ${params.attachmentId} AND "removedAt" IS NULL`));
    if (!attachment) throw Problem.user.notFound();
    noStore(response);
    response.set('Content-Type', 'application/octet-stream');
    response.set('X-Content-Type-Options', 'nosniff');
    response.set('Content-Disposition', contentDisposition(attachment.name));
    return attachment.content;
  }));

  service.post(`${root}/:attachmentId/review`, endpoint(async (c, { auth, params, body }, _, response) => {
    const project = await scope(c, auth, params);
    const date = body?.nextReviewDate;
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (!body || Object.keys(body).length !== 2 || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      date.startsWith('0000-') || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
      new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date || !reason || body.reason.length > 2000)
      throw invalid('provide a valid next review date and a reason for keeping the file');
    await inCase(c, auth, project, params, true, async (db, current, actorId) => {
      const days = await db.maybeOneFirst(sql`SELECT days FROM field_data_investigation_attachment_review
        WHERE "projectId" = ${project.id} FOR SHARE`);
      const attachment = await db.maybeOne(sql`SELECT id, name, ${isDue(days ?? null)} AS due,
          ${date}::date > ${utcToday} AS "dateInFuture"
        FROM field_data_investigation_attachments attachment
        WHERE "investigationId" = ${current.id} AND id = ${params.attachmentId} AND "removedAt" IS NULL`);
      if (!attachment) throw Problem.user.notFound();
      if (!attachment.dateInFuture) throw invalid('the next review date must be after today in UTC');
      if (!attachment.due) throw Problem.user.investigationRevisionStale();
      await db.query(sql`UPDATE field_data_investigation_attachments SET "nextReviewDate" = ${date}::date
        WHERE "investigationId" = ${current.id} AND id = ${attachment.id}`);
      await addEvent(db, current.id, actorId, 'note', {
        note: `Attachment kept: ${attachment.name}. Next review: ${date} UTC. Reason: ${reason}`
      });
      await audit(db, actorId, project, 'field_data.investigation.attachment.kept', {
        investigationId: current.id, attachmentId: attachment.id, nextReviewDate: date, reason
      });
      await db.query(sql`UPDATE field_data_investigations SET "updatedAt" = clock_timestamp() WHERE id = ${current.id}`);
    });
    noStore(response);
    return { nextReviewDate: date };
  }));

  service.delete(`${root}/:attachmentId`, endpoint(async (c, { auth, params }, _, response) => {
    const project = await scope(c, auth, params);
    await inCase(c, auth, project, params, true, async (db, current, actorId) => {
      const attachment = await db.maybeOne(sql`SELECT id, name, size, sha256, "removedAt"
        FROM field_data_investigation_attachments WHERE "investigationId" = ${current.id} AND id = ${params.attachmentId}`);
      if (!attachment) throw Problem.user.notFound();
      if (attachment.removedAt != null) return;
      ensureOpen(current);
      await db.query(sql`UPDATE field_data_investigation_attachments SET content = NULL, "removedAt" = clock_timestamp()
        WHERE "investigationId" = ${current.id} AND id = ${attachment.id}`);
      await recordChange(db, project, current, actorId, 'removed', attachment);
    });
    noStore(response);
    return { removed: true };
  }));
};
