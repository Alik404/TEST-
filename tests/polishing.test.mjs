import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'sqlite3';
import { startApp, fakeCloud, photo } from './helpers.mjs';
import crypto from 'node:crypto';
import { unpackBackup, attachmentReferences } from '../server/backup-format.js';
import { restoreBackup } from '../server/restore-backup.js';

// The local test database starts empty: add one downspout straight into SQLite.
async function addDownspout(dataDir, code, zone) {
  const db = new sqlite3.Database(path.join(dataDir, 'project.db'));
  try {
    return await new Promise((resolve, reject) => db.run(
      "INSERT INTO sub_units (task_id, serial_number, zone, code, status) VALUES (1, 1, ?, ?, 'متبقي')", [zone, code],
      function done(error) { return error ? reject(error) : resolve(this.lastID); }));
  } finally { await new Promise(resolve => db.close(resolve)); }
}

const save = (app, token, id, body) => app.api(`/api/nazalat/${id}/polishing`, { method: 'POST', token, body });
const listed = async (app, token, id) => (await app.api('/api/nazalat', { token })).data.find(row => row.id === id);
const exportBackup = (app, token) => fetch(`${app.url}/api/backups/export`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });

test('polishing follow-up saves text, percentage and photos and keeps what a save does not mention', async t => {
  const app = await startApp(t);
  const token = await app.login();
  const id = await addDownspout(app.dataDir, 'C12', 'Zone C');

  // Text only: no percentage, no photos, last update filled by the server.
  let r = await save(app, token, id, { polish_daily: 'جلي 60%', polish_notes: 'بانتظار مواد' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.polish_daily, 'جلي 60%');
  assert.equal(r.data.polish_percent, null);
  assert.deepEqual(r.data.polish_photos, []);
  assert.ok(Date.parse(r.data.polish_updated_at));
  assert.equal(r.data.polish_updated_by, 'المدير العام');

  // Percentage must be a whole number from 0 to 100.
  for (const bad of [-1, 101, 5.5, 'abc', {}, []]) {
    r = await save(app, token, id, { polish_percent: bad });
    assert.equal(r.status, 400, `percent ${JSON.stringify(bad)} must be refused`);
  }
  assert.equal((await save(app, token, id, { polish_percent: '0' })).data.polish_percent, 0);

  // Percentage and one photo.
  r = await save(app, token, id, { polish_percent: 60, photos: [{ full: photo, thumb: photo }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.polish_percent, 60);
  assert.equal(r.data.polish_photos.length, 1);
  const first = r.data.polish_photos[0];
  const served = await fetch(app.url + first.url);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/jpeg');

  // The list carries the same data with working photo links.
  const row = await listed(app, token, id);
  assert.equal(row.polish_percent, 60);
  assert.equal((await fetch(app.url + row.polish_photos[0].thumb)).status, 200);

  // A save that mentions neither photos nor percentage (an older screen) keeps both.
  r = await save(app, token, id, { polish_daily: 'تحديث نص فقط' });
  assert.equal(r.data.polish_percent, 60);
  assert.equal(r.data.polish_photos.length, 1);

  // At most four photos.
  r = await save(app, token, id, { photos: Array.from({ length: 4 }, () => ({ full: photo, thumb: photo })) });
  assert.equal(r.status, 400);
  assert.equal((await listed(app, token, id)).polish_photos.length, 1, 'a refused save changes nothing');

  // Dropping a photo removes it and its file.
  r = await save(app, token, id, { keep: [] });
  assert.deepEqual(r.data.polish_photos, []);
  assert.equal((await fetch(app.url + first.url)).status, 404);

  // Clearing every field resets the downspout to "no entry".
  r = await save(app, token, id, { polish_daily: '', polish_notes: '', polish_percent: null });
  assert.equal(r.data.polish_updated_at, null);
  assert.equal(r.data.polish_updated_by, null);
  assert.equal(r.data.polish_percent, null);

  // Unknown downspout.
  assert.equal((await save(app, token, 9999, { polish_daily: 'x' })).status, 404);
});

test('polishing follow-up is read-only for senior management and needs a session', async t => {
  const app = await startApp(t);
  const token = await app.login();
  const id = await addDownspout(app.dataDir, 'A1', 'Zone A');
  const created = await app.api('/api/users', { method: 'POST', token, body: {
    email: 'viewer@test.invalid', name: 'Viewer', role: 'viewer', password: 'Viewer-password-123' } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const viewer = await app.login('viewer@test.invalid', 'Viewer-password-123');
  assert.equal((await save(app, viewer, id, { polish_daily: 'x' })).status, 403);
  assert.equal((await save(app, undefined, id, { polish_daily: 'x' })).status, 401);
  assert.equal((await app.api('/api/nazalat', { token: viewer })).status, 200);
});

test('in the cloud a database without the polishing columns gets a clear message, then photos use the private bucket', async t => {
  const cloud = await fakeCloud(t);
  const app = await startApp(t, { cloud });
  const token = await app.login();
  const row = cloud.tables.sub_units[0];

  // Neither SQL file applied yet.
  let r = await save(app, token, row.id, { polish_daily: 'x' });
  assert.equal(r.status, 503);
  assert.match(r.data.error, /supabase_polishing\.sql/);

  // Part 1 applied: text works; percentage and photos ask for part 2.
  Object.assign(row, { polish_daily: '', polish_notes: '', polish_updated_at: null, polish_updated_by: null });
  r = await save(app, token, row.id, { polish_daily: 'جلي 30%', polish_notes: 'ملاحظة' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(row.polish_daily, 'جلي 30%');
  assert.ok(!('polish_percent' in row), 'a text-only save must not touch the newer columns');
  r = await save(app, token, row.id, { polish_percent: 40 });
  assert.equal(r.status, 503);
  assert.match(r.data.error, /supabase_polishing_photos\.sql/);
  assert.equal((await save(app, token, row.id, { polish_notes: 'ما زال يعمل' })).status, 200);

  // Part 2 applied: percentage and photos are stored in the cloud row and the bucket.
  Object.assign(row, { polish_percent: null, polish_photos: [] });
  r = await save(app, token, row.id, { polish_percent: 40, photos: [{ full: photo, thumb: photo }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(row.polish_percent, 40);
  assert.equal(row.polish_photos.length, 1);
  assert.match(row.polish_photos[0].path, /^notes\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg$/);
  const stored = [...cloud.objects.keys()].filter(key => key.includes('/handover-photos/notes/'));
  assert.equal(stored.length, 2, 'the photo and its thumbnail');
  const audited = cloud.tables.audit_events.filter(e => e.entity_table === 'sub_units' && e.changed_fields.includes('polish_photos'));
  assert.equal(audited.length, 1, 'the change is audited');

  // The list still works when photo links cannot be created.
  const rows = await app.api('/api/nazalat', { token });
  assert.equal(rows.status, 200);
  assert.equal(rows.data[0].polish_percent, 40);
  assert.equal(rows.data[0].polish_photos.length, 1);

  // The full backup downloads the polishing photo from the bucket.
  const exported = await exportBackup(app, token);
  assert.equal(exported.status, 200);
  const data = unpackBackup(Buffer.from(await exported.arrayBuffer()));
  const names = data.files.map(file => file.path);
  assert.ok(names.includes(`handover_local/${row.polish_photos[0].path}`));
  assert.ok(names.includes(`handover_local/${row.polish_photos[0].thumb}`));
});

test('a local backup carries polishing photos and restores them with their percentage', async t => {
  const app = await startApp(t);
  const token = await app.login();
  const id = await addDownspout(app.dataDir, 'B5', 'Zone B');
  const saved = await save(app, token, id, { polish_daily: 'جلي', polish_percent: 75, photos: [{ full: photo, thumb: photo }] });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));

  const exported = await exportBackup(app, token);
  assert.equal(exported.status, 200);
  const bytes = Buffer.from(await exported.arrayBuffer());
  const data = unpackBackup(bytes);
  assert.equal(data.tables.sub_units[0].polish_photos.length, 1, 'stored as a list, not text');
  assert.equal(data.files.length, 2);

  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'site-polishing-restore-'));
  const file = path.join(parent, 'backup.json.gz');
  await fs.writeFile(file, bytes);
  const destination = path.join(parent, 'restored');
  const restored = await restoreBackup(file, destination);
  assert.equal(restored.files, 2);

  const recovered = await startApp(t, { directory: destination });
  const recoveredToken = await recovered.login();
  const rows = await recovered.api('/api/nazalat', { token: recoveredToken });
  const back = rows.data.find(row => row.code === 'B5');
  assert.equal(back.polish_percent, 75);
  assert.equal(back.polish_photos.length, 1);
  assert.equal((await fetch(recovered.url + back.polish_photos[0].url)).status, 200);
});

test('backup references tolerate older backups and refuse corrupt or unsafe polishing photo lists', () => {
  const handover = { notes: [] };
  const tables = rows => ({ daily_updates: [], sub_units: rows });
  const folder = crypto.randomUUID();
  const name = crypto.randomUUID();

  // An older backup: rows without the new columns.
  assert.equal(attachmentReferences(tables([{ id: 1, code: 'A1' }]), handover).size, 0);
  // As the local database stores it (JSON text) and as the cloud returns it (a list).
  const photos = [{ path: `notes/${folder}/${name}.jpg`, thumb: `notes/${folder}/${name}_t.jpg` }];
  assert.equal(attachmentReferences(tables([{ polish_photos: JSON.stringify(photos) }]), handover).size, 2);
  assert.equal(attachmentReferences(tables([{ polish_photos: photos }]), handover).size, 2);
  assert.equal(attachmentReferences(tables([{ polish_photos: '[]' }, { polish_photos: null }]), handover).size, 0);

  // A damaged list or a path outside the photo folder must stop the backup, not be skipped.
  assert.throws(() => attachmentReferences(tables([{ polish_photos: '{oops' }]), handover), /Invalid polishing photo list/);
  assert.throws(() => attachmentReferences(tables([{ polish_photos: { path: 'x' } }]), handover), /Invalid polishing photo list/);
  assert.throws(() => attachmentReferences(tables([{ polish_photos: [{ path: '../../etc/passwd' }] }]), handover), /Unsafe polishing photo path/);
});
