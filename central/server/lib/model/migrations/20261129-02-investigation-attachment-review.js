// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
const up = db => db.raw(`CREATE TABLE IF NOT EXISTS field_data_investigation_attachment_review (
  "projectId" INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  days INTEGER NOT NULL CHECK (days BETWEEN 1 AND 3650)
);`);
const down = db => db.raw(`DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM field_data_investigation_attachment_review) THEN
    DROP TABLE field_data_investigation_attachment_review;
  END IF;
END $$`);

module.exports = { up, down };
