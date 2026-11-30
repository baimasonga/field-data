// Copyright 2026 Field Data Developers
// Licensed under the Apache License, Version 2.0.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { sql } = require('slonik');
const { storage, formatBytes } = require('../external/field-data-storage');
const { getEncryptedPgDumpStream } = require('../util/backup');
const { getRecoveryBundle } = require('../util/recovery-bundle');

// Only an HTTP status and an S3 error code (such as EntityTooLarge) are kept
// from a provider error: enough to act on, without paths or request details.
const safeDetail = (error) => {
  const message = String(error?.message || '');
  const status = message.match(/^Supabase Storage \w+ failed \((\d{3})\)/);
  if (status == null) return '';
  const code = message.match(/<Code>([A-Za-z]{1,64})<\/Code>/) || message.match(/"(?:code|error)"\s*:\s*"([A-Za-z]{1,64})"/);
  return ` (HTTP ${status[1]}${code ? ` ${code[1]}` : ''})`;
};

// A session lock spans the upload, but each status update commits independently.
// Supavisor session mode is required. A killed runner releases its lock; the next
// invocation records its interrupted job as Failed instead of leaving it Running.
const runBackups = (db, dependencies = {}) => db.connect(async connection => {
  const store = dependencies.storage || storage;
  const dump = dependencies.dump || getEncryptedPgDumpStream;
  const locked = await connection.oneFirst(sql`
    select pg_try_advisory_lock(74121, hashtext(current_schema()))`);
  if (!locked) return;
  try {
    const interrupted = await connection.any(sql`
      update field_data_backups set status='Failed', "statusColor"='danger',
        error='Backup worker was interrupted; request a new backup.', "completedAt"=clock_timestamp()
      where status='Running' returning "storageKey"`);
    for (const record of interrupted) {
      if (record.storageKey) {
        // eslint-disable-next-line no-await-in-loop
        await store.delete(record.storageKey);
      }
    }
    const record = await connection.maybeOne(sql`
      select * from field_data_backups where status='Pending' order by id limit 1`);
    if (record == null) return;
    const key = `backups/manual-backup-${record.id}.${record.type === 'Recovery' ? 'recovery' : 'pgdump'}.enc.bin`;
    await connection.query(sql`
      update field_data_backups set status='Running', "storageKey"=${key} where id=${record.id}`);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new Error('Backup exceeded its time limit.')),
      dependencies.timeoutMs || 30 * 60 * 1000);
    let input;
    let spool;
    // Store only fixed stage labels in the database. Provider errors may include
    // object paths, request details or other information unsuitable for the UI.
    let stage = 'configuration';
    try {
      const passphrase = process.env.FIELD_DATA_BACKUP_PASSPHRASE;
      if (typeof passphrase !== 'string' || passphrase.length < 16) {
        throw new Error('A backup passphrase of at least 16 characters is required.');
      }
      stage = record.type === 'Recovery' ? 'recovery archive creation' : 'encrypted database dump';
      // Create the spool before starting the producer: a producer that fails
      // while nothing consumes it yet would raise an unhandled stream error.
      spool = await fs.promises.mkdtemp(path.join(dependencies.tmpdir || os.tmpdir(), 'field-data-backup-'));
      const file = path.join(spool, 'backup.enc.bin');
      input = record.type === 'Recovery'
        ? await (dependencies.recovery || getRecoveryBundle)(connection, passphrase, { signal: abort.signal, storage: store })
        : await dump(passphrase, { signal: abort.signal });
      // Finish the encrypted file before uploading it. A dump failure is then
      // reported as one rather than as an upload failure, and the upload has a
      // known length instead of a chunked body of unknown size.
      await pipeline(input, fs.createWriteStream(file, { mode: 0o600 }), { signal: abort.signal });
      stage = 'object storage upload';
      const metadata = { 'Content-Type': 'application/octet-stream' };
      const bytes = store.putFile
        ? await store.putFile(key, file, metadata, { signal: abort.signal })
        : await store.putStream(key, fs.createReadStream(file), metadata, { signal: abort.signal });
      stage = 'backup completion record';
      await connection.query(sql`
        update field_data_backups set status='Success', "statusColor"='success',
          size=${formatBytes(bytes)}, "sizeBytes"=${bytes}, error=null, "completedAt"=clock_timestamp()
        where id=${record.id}`);
    } catch (error) {
      // Persist failure before cleanup, which can itself fail during an outage.
      await connection.query(sql`
        update field_data_backups set status='Failed', "statusColor"='danger',
          error=${`Backup failed during ${stage}${safeDetail(error)}. Check the server logs and retry.`}, "completedAt"=clock_timestamp()
        where id=${record.id}`);
      process.stderr.write(`Field Data backup ${record.id} failed during ${stage}: ${error.message}\n`);
      // Cleanup is best-effort: a storage outage must not replace the primary
      // failure or turn a recorded Failed job into an unhandled runner error.
      try {
        await store.delete(key);
      } catch (cleanupError) {
        process.stderr.write(`Field Data backup ${record.id} cleanup failed (check object storage).\n`);
      }
    } finally {
      clearTimeout(timer);
      abort.abort();
      if (input) input.destroy();
      if (spool) await fs.promises.rm(spool, { recursive: true, force: true }).catch(() => {});
    }
  } finally {
    await connection.query(sql`select pg_advisory_unlock(74121, hashtext(current_schema()))`);
  }
});

module.exports = { runBackups };
