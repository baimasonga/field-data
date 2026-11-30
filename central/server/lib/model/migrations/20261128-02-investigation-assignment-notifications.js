// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
const up = db => db.raw(`CREATE TABLE IF NOT EXISTS field_data_investigation_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "investigationId" UUID NOT NULL UNIQUE REFERENCES field_data_investigations(id) ON DELETE CASCADE,
  "recipientId" INTEGER NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  "readAt" TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS field_data_investigation_notifications_unread
  ON field_data_investigation_notifications ("recipientId", "createdAt" DESC, id) WHERE "readAt" IS NULL;`);

const down = db => db.raw(`DO $$ BEGIN
  IF to_regclass('field_data_investigation_notifications') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM field_data_investigation_notifications) THEN
    DROP TABLE field_data_investigation_notifications;
  END IF;
END $$`);

module.exports = { up, down };
