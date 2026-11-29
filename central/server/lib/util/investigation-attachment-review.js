// Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0.
const { sql } = require('slonik');

const utcToday = sql`(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date`;
const isDue = days => sql`COALESCE(
  attachment."addedAt" <= CURRENT_TIMESTAMP - ${days}::integer * interval '24 hours'
  AND (attachment."nextReviewDate" IS NULL OR attachment."nextReviewDate" <= ${utcToday}), FALSE)`;

module.exports = { isDue, utcToday };
