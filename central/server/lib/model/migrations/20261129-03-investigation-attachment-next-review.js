// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
const up = db => db.raw(`ALTER TABLE field_data_investigation_attachments
  ADD COLUMN IF NOT EXISTS "nextReviewDate" DATE;`);
const down = db => db.raw(`DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM field_data_investigation_attachments WHERE "nextReviewDate" IS NOT NULL) THEN
    ALTER TABLE field_data_investigation_attachments DROP COLUMN "nextReviewDate";
  END IF;
END $$`);

module.exports = { up, down };
