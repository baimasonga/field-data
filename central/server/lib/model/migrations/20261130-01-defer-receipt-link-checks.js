// Copyright 2026 Field Data Developers
// Licensed under the Apache License, Version 2.0.

// Purging a form deletes it, its submissions and their versions in one
// statement. Each receipt then has both links set to null, one at a time. If
// the receipt was written in the same transaction, PostgreSQL re-checks the
// submission link when the form link is cleared, finds the version already
// gone, and fails the purge before that link is cleared too. Checking the links
// at commit lets both be cleared first. The rows a receipt may hold are
// unchanged: a link still has to point at a row that exists, or be null.
const up = (db) => db.raw(`
  ALTER TABLE field_data_receipts
    ALTER CONSTRAINT "field_data_receipts_submissionDefId_fkey" DEFERRABLE INITIALLY DEFERRED;
  ALTER TABLE field_data_receipts
    ALTER CONSTRAINT "field_data_receipts_formId_fkey" DEFERRABLE INITIALLY DEFERRED;
`);

const down = (db) => db.raw(`
  ALTER TABLE field_data_receipts
    ALTER CONSTRAINT "field_data_receipts_submissionDefId_fkey" NOT DEFERRABLE;
  ALTER TABLE field_data_receipts
    ALTER CONSTRAINT "field_data_receipts_formId_fkey" NOT DEFERRABLE;
`);

module.exports = { up, down };
