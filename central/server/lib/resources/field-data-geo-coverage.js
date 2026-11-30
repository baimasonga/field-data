// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
const { sql } = require('slonik');
const { Form } = require('../model/frames');
const { getOrNotFound } = require('../util/promise');
const Problem = require('../util/problem');

module.exports = (service, endpoint) => {
  service.get('/projects/:projectId/forms/:xmlFormId/geo-coverage', endpoint(async (c, { auth, params }, _, response) => {
    const form = await c.Forms.getByProjectAndXmlFormId(params.projectId, params.xmlFormId, Form.WithoutDef, Form.WithoutXml).then(getOrNotFound);
    if (auth.actor.orNull()?.type !== 'user' || !(await auth.can('submission.read', form))
      || !(await auth.can('submission.list', form))) throw Problem.user.notFound();

    // Use the latest finished comparison of each live submission definition.
    // Aggregate before returning data and suppress sparse cells at the source.
    const coverage = await c.db.one(sql`
      WITH live AS (
        SELECT sd.id FROM submissions s JOIN submission_defs sd ON sd."submissionId" = s.id AND sd.current
        JOIN forms f ON f.id = s."formId" AND f."deletedAt" IS NULL
        JOIN projects p ON p.id = f."projectId" AND p."deletedAt" IS NULL
        WHERE f.id = ${form.id} AND s."deletedAt" IS NULL AND NOT s.draft
      ), latest AS (
        SELECT DISTINCT ON (a."submissionDefId") a.id, a.status, a.result, a.source
        FROM field_data_geo_analyses a JOIN live ON live.id = a."submissionDefId"
        WHERE a.mode = 'change' AND a.status IN ('complete', 'failed')
        ORDER BY a."submissionDefId", a."createdAt" DESC, a.id DESC
      ), cells AS (
        SELECT least(3599, floor((90 + (source#>>'{location,latitude}')::numeric) * 20))::integer AS latitude,
          least(7199, floor((180 + (source#>>'{location,longitude}')::numeric) * 20))::integer AS longitude,
          count(*)::integer AS "observations",
          count(*) FILTER (WHERE result->>'status' = 'analysed')::integer AS usable,
          count(*) FILTER (WHERE status = 'failed')::integer AS failed,
          count(*) FILTER (WHERE result->>'status' = 'withheld')::integer AS withheld,
          round(avg((result->>'pairedCoverage')::numeric), 3) AS "meanPairedCoverage",
          round(avg((source#>>'{location,accuracy}')::numeric))::integer AS "meanReportedAccuracyM",
          count(*) FILTER (WHERE source#>>'{location,accuracy}' IS NULL)::integer AS "unknownAccuracy",
          count(*) FILTER (WHERE (source->>'visitAt')::timestamptz < now() - interval '90 days')::integer AS "olderObservations",
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM field_data_geo_candidate_reviews r WHERE r."analysisId" = latest.id))::integer AS "reviewedObservations"
        FROM latest GROUP BY 1, 2
      ), visible AS (
        SELECT * FROM cells WHERE observations >= 3 ORDER BY latitude,longitude LIMIT 500
      )
      SELECT (SELECT count(*)::integer FROM live) AS "totalSubmissions",
        (SELECT count(*)::integer FROM latest) AS "withComparison",
        (SELECT count(*)::integer FROM cells WHERE observations < 3) AS "suppressedCells",
        (SELECT count(*) > 500 FROM cells WHERE observations >= 3) AS truncated,
        coalesce((SELECT jsonb_agg(to_jsonb(visible) ORDER BY latitude,longitude) FROM visible), '[]'::jsonb) AS cells`);
    response.set('Cache-Control', 'private, no-store');
    return coverage;
  }));
};
