// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
const { sql } = require('slonik');
const { isDue } = require('../util/investigation-attachment-review');
const { lockGrant } = require('../util/knowledge-data');
const Problem = require('../util/problem');

const validDays = days => days === null || (Number.isInteger(days) && days >= 1 && days <= 3650);
const invalid = reason => Problem.user.investigationInvalid({ field: 'attachment review', reason });

module.exports = (service, endpoint, { base, projectFor, audit }) => {
  const url = `${base}/attachment-review`;
  const authorized = async (container, auth, params, action) => {
    const project = await projectFor(container, auth, params);
    const actor = auth.actor.orNull();
    if (actor?.type !== 'user') throw Problem.user.notFound();
    return container.transacting(async ({ db }) => {
      await lockGrant(db, actor.id, project.acteeId, 'project.update');
      return action(db, project, actor.id);
    });
  };

  service.get(url, endpoint(async (c, { auth, params }, _, response) => {
    const result = await authorized(c, auth, params, async (db, project) => {
      const days = await db.maybeOneFirst(sql`SELECT days FROM field_data_investigation_attachment_review
        WHERE "projectId" = ${project.id}`);
      const rows = days == null ? [] : await db.any(sql`
        SELECT v.id, v.title, v.status, count(*)::integer AS "dueFiles", min(attachment."addedAt") AS "oldestUpload"
        FROM field_data_investigation_attachments attachment
        JOIN field_data_investigations v ON v.id = attachment."investigationId"
        WHERE v."projectId" = ${project.id} AND attachment."removedAt" IS NULL
          AND ${isDue(days)}
        GROUP BY v.id ORDER BY "oldestUpload", v.id LIMIT 101`);
      return { days, items: rows.slice(0, 100), truncated: rows.length > 100 };
    });
    response.set('Cache-Control', 'private, no-store');
    return result;
  }));

  service.put(url, endpoint(async (c, { auth, params, body }, _, response) => {
    if (!body || Object.keys(body).length !== 3 || !validDays(body.days) || !validDays(body.expectedDays)
      || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 2000)
      throw invalid('provide the current and new review periods, plus a reason');
    const { days, expectedDays } = body;
    const result = await authorized(c, auth, params, async (db, project, actorId) => {
      // Serialize settings changes, including the first write and disabling.
      await db.query(sql`SELECT id FROM projects WHERE id = ${project.id} FOR UPDATE`);
      const previousDays = (await db.maybeOneFirst(sql`SELECT days FROM field_data_investigation_attachment_review
        WHERE "projectId" = ${project.id}`)) ?? null;
      if (previousDays === days) return { days };
      if (previousDays !== expectedDays) throw Problem.user.investigationRevisionStale();
      if (days == null) {
        await db.query(sql`DELETE FROM field_data_investigation_attachment_review WHERE "projectId" = ${project.id}`);
      } else {
        await db.query(sql`INSERT INTO field_data_investigation_attachment_review ("projectId", days)
          VALUES (${project.id}, ${days}) ON CONFLICT ("projectId") DO UPDATE SET days = excluded.days`);
      }
      await audit(db, actorId, project, 'field_data.investigation.attachment_review.policy', {
        previousDays, days, reason: body.reason.trim()
      });
      return { days };
    });
    response.set('Cache-Control', 'private, no-store');
    return result;
  }));
};
