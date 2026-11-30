// Takes a real backup through the deployed API, downloads it for the restore
// drill in cloudflare/restore-drill.sh, and prints only status information.
//
//   FIELD_DATA_BASE            deployed base URL
//   FIELD_DATA_SESSION_TOKEN   administrator session token
//   BACKUP_FILE                where to write the encrypted download
//   BACKUP_MAX_AGE_DAYS        skip when a backup this recent succeeded (0: always run)
import { writeFile } from 'node:fs/promises';

const base = new URL(process.env.FIELD_DATA_BASE);
const token = process.env.FIELD_DATA_SESSION_TOKEN;
const file = process.env.BACKUP_FILE;
const maxAgeDays = Number(process.env.BACKUP_MAX_AGE_DAYS || '0');
if (!token || !file) throw new Error('FIELD_DATA_SESSION_TOKEN and BACKUP_FILE are required.');
const auth = { Authorization: `Bearer ${token}` };
const pause = ms => new Promise(resolve => { setTimeout(resolve, ms); });

const call = async (path, options = {}) => {
  const response = await fetch(new URL(path, base), {
    redirect: 'error', signal: AbortSignal.timeout(options.timeout || 60000), ...options,
    headers: { ...auth, ...(options.headers || {}) }
  });
  if (!(options.expect || [200]).includes(response.status)) {
    throw new Error(`${options.method || 'GET'} ${path} returned HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  return response;
};

const list = async () => (await call('/v1/field-data/backups')).json();

const before = await list();
const recent = before.find(item => item.status === 'Success' && item.type !== 'Recovery'
  && Date.now() - Date.parse(item.completedAt || item.date) < maxAgeDays * 86400000);
if (maxAgeDays > 0 && recent) {
  console.log(`Backup ${recent.id} succeeded at ${recent.completedAt}; no new backup needed.`);
  process.exit(0);
}

const job = await (await call('/v1/field-data/backups', { method: 'POST', expect: [202] })).json();
console.log(`Backup ${job.id} queued (${job.type}).`);
const deadline = Date.now() + 20 * 60 * 1000;
let backup;
while (Date.now() < deadline) {
  backup = (await list()).find(item => item.id === job.id);
  if (backup?.status === 'Success' || backup?.status === 'Failed') break;
  await pause(15000);
}
if (backup?.status !== 'Success') {
  console.error(`Backup ${job.id} did not succeed: ${backup?.error || `still ${backup?.status} after 20 minutes`}`);
  process.exit(1);
}
if (backup.type === 'Recovery') {
  // An outstanding complete recovery bundle was reused: it is a ZIP, not a
  // pg_dump archive, so the database restore drill does not apply to it.
  console.log(`Backup ${job.id} is a recovery bundle that was already queued; it succeeded, restore drill skipped.`);
  process.exit(0);
}
const bytes = Buffer.from(await (await call(`/v1/field-data/backups/${job.id}/download`, { timeout: 300000 })).arrayBuffer());
if (bytes.byteLength === 0) throw new Error('Downloaded backup was empty.');
await writeFile(file, bytes, { mode: 0o600 });
console.log(`Backup ${job.id} succeeded (${backup.size}); downloaded ${bytes.byteLength} encrypted bytes.`);
