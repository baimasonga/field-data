// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
const up = db => db.raw(`CREATE TABLE IF NOT EXISTS field_data_investigation_due_reminders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "investigationId" UUID NOT NULL UNIQUE REFERENCES field_data_investigations(id) ON DELETE CASCADE,
  "recipientId" INTEGER NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  "dueDate" DATE NOT NULL,
  "readAt" TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS field_data_investigation_due_reminders_unread
  ON field_data_investigation_due_reminders ("recipientId", "dueDate") WHERE "readAt" IS NULL;
INSERT INTO field_data_investigation_due_reminders ("investigationId", "recipientId", "dueDate")
  SELECT id, "assignedTo", "dueDate" FROM field_data_investigations
  WHERE status = 'open' AND "assignedTo" IS NOT NULL AND "dueDate" IS NOT NULL
  ON CONFLICT ("investigationId") DO NOTHING;`);

const down = db => db.raw('DROP TABLE IF EXISTS field_data_investigation_due_reminders');

module.exports = { up, down };
