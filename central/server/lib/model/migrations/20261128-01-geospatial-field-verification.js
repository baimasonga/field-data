// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
const up = db => db.raw(`CREATE TABLE IF NOT EXISTS field_data_geo_field_tasks (
  "analysisId" UUID NOT NULL REFERENCES field_data_geo_analyses(id) ON DELETE CASCADE,
  "candidateId" INTEGER NOT NULL CHECK ("candidateId" BETWEEN 1 AND 20),
  "reviewId" UUID NOT NULL REFERENCES field_data_geo_candidate_reviews(id) ON DELETE CASCADE,
  "backcheckId" UUID PRIMARY KEY REFERENCES field_data_backchecks(id) ON DELETE CASCADE,
  "requestId" UUID NOT NULL,
  "requestHash" TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  UNIQUE ("analysisId", "requestId")
);
CREATE INDEX IF NOT EXISTS field_data_geo_tasks_candidate
  ON field_data_geo_field_tasks ("analysisId", "candidateId");
CREATE TABLE IF NOT EXISTS field_data_geo_field_outcomes (
  "backcheckId" UUID PRIMARY KEY REFERENCES field_data_geo_field_tasks("backcheckId") ON DELETE CASCADE,
  "requestId" UUID NOT NULL,
  "requestHash" TEXT NOT NULL,
  "actorId" INTEGER REFERENCES actors(id) ON DELETE SET NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('confirmed', 'refuted', 'inconclusive')),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 10 AND 2000),
  "reviewedAt" TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);`);
const down = db => db.raw(`DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM field_data_geo_field_tasks) THEN
    DROP TABLE field_data_geo_field_outcomes;
    DROP TABLE field_data_geo_field_tasks;
  END IF;
END $$`);
module.exports = { up, down };
