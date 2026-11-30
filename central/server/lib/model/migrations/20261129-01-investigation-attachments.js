// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
const up = db => db.raw(`CREATE TABLE IF NOT EXISTS field_data_investigation_attachments (
  "investigationId" UUID NOT NULL REFERENCES field_data_investigations(id) ON DELETE CASCADE,
  id UUID NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 5242880),
  sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content BYTEA,
  "addedBy" INTEGER REFERENCES actors(id) ON DELETE SET NULL,
  "addedAt" TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  "removedAt" TIMESTAMPTZ,
  CHECK (("removedAt" IS NULL AND content IS NOT NULL AND octet_length(content) = size)
    OR ("removedAt" IS NOT NULL AND content IS NULL)),
  PRIMARY KEY ("investigationId", id)
);`);
const down = db => db.raw(`DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM field_data_investigation_attachments) THEN
    DROP TABLE field_data_investigation_attachments;
  END IF;
END $$`);

module.exports = { up, down };
