import { dataRoot } from './config.js';
import { createClient } from '@supabase/supabase-js';
import sqlite3 from 'sqlite3';
import path from 'path';
import fs from 'fs';
import { hashPassword, setAccountLookup } from './auth.js';
import { createPersistence, cloudResult, DataError, withTimeout } from './persistence.js';
import crypto from 'node:crypto';
import { auditActor, redactAudit } from './audit-context.js';
export { withTimeout, normalizeRecord } from './persistence.js';

// Credentials come from the environment only — never hardcoded in source.
// See .env.example. If they are absent the server runs on local SQLite alone.
const DECOMMISSIONED_PROJECT_REF = 'xzlsrqtptuspoqovbgpg';

const supabaseUrl = process.env.SUPABASE_URL?.trim();
const supabaseKey = process.env.SUPABASE_KEY?.trim();

if (supabaseUrl && supabaseUrl.includes(DECOMMISSIONED_PROJECT_REF)) {
  throw new Error('SUPABASE_URL points at the decommissioned project. Update it before starting the server.');
}

if (Boolean(supabaseUrl) !== Boolean(supabaseKey)) {
  throw new Error('SUPABASE_URL and SUPABASE_KEY must both be set. Refusing to switch cloud writes to local storage.');
}
if (!supabaseUrl && !supabaseKey) {
  console.warn(
    'SUPABASE_URL / SUPABASE_KEY are not set. Running on local SQLite only — ' +
      'writes will NOT persist across a redeploy on an ephemeral filesystem.'
  );
}

let supabase = null;
let useSupabase = false;

if (supabaseUrl && supabaseKey) {
  try {
    supabase = createClient(supabaseUrl, supabaseKey);
    useSupabase = true;
    console.log('Initialized Supabase client (Primary Cloud Database active).');

    // Async verification test in background without disabling on initial latency
    withTimeout(supabase.from('categories').select('id').limit(1), 8000)
      .then((result) => {
        if (result && result.error) throw result.error;
        console.log('Supabase cloud connection verified successfully.');
      })
      .catch((err) => {
        console.warn('Supabase cloud initial ping warning (will retry on incoming requests):', err.message || err);
      });
  } catch (err) {
    throw new Error('Failed to initialize Supabase. Refusing to switch cloud writes to local storage.', { cause: err });
  }
}

const __dirname = dataRoot;
fs.mkdirSync(dataRoot, { recursive: true });
const dbPath = path.join(dataRoot, 'project.db');
const sqliteDb = new sqlite3.Database(dbPath);

export const isSupabaseActive = () => Boolean(useSupabase && supabase);

// Safe Supabase call wrapper — guarantees no unhandled errors and does not disable cloud permanently
export const safeSupa = async (supabaseCall, fallbackValue = null) => {
  if (!useSupabase || !supabase) return fallbackValue;
  try {
    const result = await withTimeout(supabaseCall, 8000);
    if (result && result.error) {
      console.warn('Supabase query error:', result.error.message || result.error);
      return fallbackValue;
    }
    return result;
  } catch (err) {
    console.warn('Supabase call warning:', err.message || err);
    return fallbackValue;
  }
};

// ── SQLite Promise Helpers ──────────────────────────────────────────────────
export const sqliteGet = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    sqliteDb.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row || null);
    });
  });
};

export const sqliteAll = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    sqliteDb.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
};

export const sqliteRun = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    sqliteDb.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ id: this.lastID, changes: this.changes });
    });
  });
};

// Every local business mutation and its audit event commit together. Share the
// queue with handover changes so concurrent requests cannot nest transactions.
let localChanges = Promise.resolve();
export const localMutation = (action) => {
  const result = localChanges.then(async () => {
    await sqliteRun('BEGIN IMMEDIATE');
    try {
      const saved = await action();
      await sqliteRun('COMMIT');
      return saved;
    } catch (error) {
      await sqliteRun('ROLLBACK');
      throw error;
    }
  });
  localChanges = result.catch(() => {});
  return result;
};

export const auditLocal = async (table, action, id, before, after) => {
  const actor = auditActor();
  const changed = [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])]
    .filter(key => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]) && key !== 'session_version');
  await sqliteRun(`INSERT INTO audit_events
    (id, actor_id, actor_name, actor_role, request_id, entity_table, record_id, action, before_data, after_data, changed_fields, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [crypto.randomUUID(), actor.id, actor.name, actor.role, actor.request_id, table, String(id), action,
    before == null ? null : JSON.stringify(redactAudit(before)), after == null ? null : JSON.stringify(redactAudit(after)),
    JSON.stringify(changed), new Date().toISOString()]);
};

export const closeDatabase = () => new Promise((resolve, reject) => sqliteDb.close(error => error ? reject(error) : resolve()));

// ── JSON file helpers for persistent local offline fallback ─────────────────
export const getJsonFallback = (filename, defaultVal = []) => {
  try {
    const dataDir = path.join(__dirname, 'data');
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    const fp = path.join(dataDir, filename);
    if (!fs.existsSync(fp)) return defaultVal;
    return JSON.parse(fs.readFileSync(fp, 'utf8') || '[]');
  } catch {
    return defaultVal;
  }
};

export const saveJsonFallback = (filename, data) => {
  try {
    const dataDir = path.join(__dirname, 'data');
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    const fp = path.join(dataDir, filename);
    const temporary = `${fp}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(temporary, fp);
    return true;
  } catch {
    return false;
  }
};

export const records = createPersistence({
  cloud: () => isSupabaseActive() ? supabase : null,
  sqlGet: sqliteGet, sqlAll: sqliteAll, sqlRun: sqliteRun, saveJson: saveJsonFallback,
  atomic: localMutation, audit: auditLocal,
});
setAccountLookup(id => records.get('users', id));

export const findUserByEmail = async (email) => {
  if (isSupabaseActive()) {
    return cloudResult(supabase.from('users')
      .select('id,email,name,role,password,session_version').eq('email', email).maybeSingle());
  }
  return sqliteGet('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [email]);
};

// A secondary activity message must not turn a committed primary save into a
// reported failure that invites the user to submit the original operation again.
export const logActivity = async (message) => {
  try {
    await records.insert('daily_updates', {
      user_id: null, sender_name: 'النظام', sender_role: 'system', message_text: message,
      media_url: null, media_type: null, reply_to_id: null, created_at: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Activity log failed after saving the record:', error.message);
  }
};

// ── Cloud Hydration: Sync Supabase Cloud state down to SQLite on boot ──────
export const syncFromCloudToLocal = async () => {
  if (!isSupabaseActive()) return;
  try {
    console.log('Syncing local SQLite with Supabase Cloud...');

    // 1. Sync Categories
    const catRes = await safeSupa(supabase.from('categories').select('*').order('id', { ascending: true }));
    if (catRes && !catRes.error && Array.isArray(catRes.data)) {
      await sqliteRun('DELETE FROM categories');
      for (const c of catRes.data) {
        await sqliteRun('INSERT OR REPLACE INTO categories (id, name) VALUES (?, ?)', [c.id, c.name]);
      }
    }

    // 2. Sync Tasks
    const taskRes = await safeSupa(supabase.from('tasks').select('*').order('id', { ascending: true }));
    if (taskRes && !taskRes.error && Array.isArray(taskRes.data)) {
      await sqliteRun('DELETE FROM tasks');
      for (const t of taskRes.data) {
        await sqliteRun(
          'INSERT OR REPLACE INTO tasks (id, category_id, name, total_quantity, completed_quantity, progress_percent, unit, notes, is_manual) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [t.id, t.category_id, t.name, t.total_quantity, t.completed_quantity, t.progress_percent, t.unit, t.notes, t.is_manual ? 1 : 0]
        );
      }
    }

    // 3. Sync Sub-units (Nazalat)
    const subRes = await safeSupa(supabase.from('sub_units').select('*').order('serial_number', { ascending: true }));
    if (subRes && !subRes.error && Array.isArray(subRes.data)) {
      await sqliteRun('DELETE FROM sub_units');
      for (const s of subRes.data) {
        await sqliteRun(
          `INSERT OR REPLACE INTO sub_units (id, task_id, serial_number, zone, code, status, total_quantity, notes, white_marked, white_extra, white_applied, white_date, brown_marked, brown_extra, brown_applied, brown_date, polish_daily, polish_notes, polish_updated_at, polish_updated_by, polish_percent, polish_photos, skylight_white, skylight_brown)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [s.id, s.task_id, s.serial_number, s.zone, s.code, s.status, s.total_quantity || 0, s.notes, s.white_marked || 0, s.white_extra || 0, s.white_applied || 0, s.white_date || '', s.brown_marked || 0, s.brown_extra || 0, s.brown_applied || 0, s.brown_date || '', s.polish_daily || '', s.polish_notes || '', s.polish_updated_at || null, s.polish_updated_by || null, s.polish_percent ?? null, JSON.stringify(Array.isArray(s.polish_photos) ? s.polish_photos : []), s.skylight_white || 0, s.skylight_brown || 0]
        );
      }
    }

    // 4. Sync Marble Distribution
    const distRes = await safeSupa(supabase.from('marble_distribution').select('*').order('id', { ascending: true }));
    if (distRes && !distRes.error && Array.isArray(distRes.data)) {
      await sqliteRun('DELETE FROM marble_distribution');
      for (const m of distRes.data) {
        await sqliteRun(
          'INSERT OR REPLACE INTO marble_distribution (id, zone, task_name, white_qty, brown_qty, status) VALUES (?, ?, ?, ?, ?, ?)',
          [m.id, m.zone, m.task_name, m.white_qty, m.brown_qty, m.status]
        );
      }
    }

    // 5. Sync Daily Updates
    const updatesRes = await safeSupa(supabase.from('daily_updates').select('*').order('created_at', { ascending: true }));
    if (updatesRes && !updatesRes.error && Array.isArray(updatesRes.data)) {
      await sqliteRun('DELETE FROM daily_updates');
      for (const u of updatesRes.data) {
        await sqliteRun(
          'INSERT OR REPLACE INTO daily_updates (id, user_id, sender_name, sender_role, message_text, media_url, media_type, reply_to_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [u.id, u.user_id, u.sender_name, u.sender_role, u.message_text, u.media_url, u.media_type, u.reply_to_id, u.created_at]
        );
      }
    }

    // 6. Sync Materials Consumption
    const matRes = await safeSupa(supabase.from('materials_consumption').select('*').order('date', { ascending: false }));
    if (matRes && !matRes.error && Array.isArray(matRes.data)) {
      await sqliteRun('DELETE FROM materials_consumption');
      for (const rep of matRes.data) {
        await sqliteRun(
          `INSERT OR REPLACE INTO materials_consumption (id, date, day, start_time, end_time, prepared_by, basics, marble, sealants, bulk, notes, basics_notes, marble_notes, sealants_notes, bulk_notes, site_images, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            rep.id, rep.date, rep.day, rep.start_time, rep.end_time, rep.prepared_by,
            typeof rep.basics === 'object' ? JSON.stringify(rep.basics) : (rep.basics || '{}'),
            typeof rep.marble === 'object' ? JSON.stringify(rep.marble) : (rep.marble || '{}'),
            typeof rep.sealants === 'object' ? JSON.stringify(rep.sealants) : (rep.sealants || '{}'),
            typeof rep.bulk === 'object' ? JSON.stringify(rep.bulk) : (rep.bulk || '{}'),
            rep.notes || '', rep.basics_notes || '', rep.marble_notes || '', rep.sealants_notes || '', rep.bulk_notes || '',
            typeof rep.site_images === 'object' ? JSON.stringify(rep.site_images) : (rep.site_images || '[]'),
            rep.created_at
          ]
        );
      }
      saveJsonFallback('materials_consumption.json', matRes.data);
    }

    // 7. Sync Workers Wages
    const wageRes = await safeSupa(supabase.from('workers_wages').select('*').order('work_date', { ascending: false }));
    if (wageRes && !wageRes.error && Array.isArray(wageRes.data)) {
      await sqliteRun('DELETE FROM workers_wages');
      for (const w of wageRes.data) {
        await sqliteRun(
          `INSERT OR REPLACE INTO workers_wages (id, work_date, work_item, worker_name, shifts_count, shift_price, total_amount, daily_rate, work_days, advance_payment, net_wage, notes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [String(w.id), w.work_date, w.work_item, w.worker_name, w.shifts_count, w.shift_price, w.total_amount, w.daily_rate || 0, w.work_days || 1, w.advance_payment || 0, w.net_wage || 0, w.notes, w.created_at]
        );
      }
      saveJsonFallback('workers_wages.json', wageRes.data);
    }

    // 8. Sync Marblex Progress
    const mbxRes = await safeSupa(supabase.from('marblex_progress').select('*').order('created_at', { ascending: true }));
    if (mbxRes && !mbxRes.error && Array.isArray(mbxRes.data)) {
      await sqliteRun('DELETE FROM marblex_progress');
      for (const m of mbxRes.data) {
        await sqliteRun(
          `INSERT OR REPLACE INTO marblex_progress (id, zone, item_name, total_pieces, applied_pieces, pieces_progress, total_steel, applied_steel, steel_progress, overall_progress, status, notes, updated_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [m.id, m.zone, m.item_name, m.total_pieces, m.applied_pieces, m.pieces_progress, m.total_steel, m.applied_steel, m.steel_progress, m.overall_progress, m.status, m.notes, m.updated_by, m.created_at, m.updated_at]
        );
      }
      saveJsonFallback('marblex_progress.json', mbxRes.data);
    }

    // 9. Sync Users
    const userRes = await safeSupa(supabase.from('users').select('*').order('id', { ascending: true }));
    if (userRes && !userRes.error && Array.isArray(userRes.data)) {
      await sqliteRun('DELETE FROM users');
      for (const u of userRes.data) {
        await sqliteRun(
          'INSERT OR REPLACE INTO users (id, email, password, name, role, session_version) VALUES (?, ?, ?, ?, ?, ?)',
          [u.id, u.email, u.password, u.name, u.role, u.session_version || '']
        );
      }
    }

    // 10. Sync Weekly Advance (if present in Supabase)
    const advRes = await safeSupa(supabase.from('weekly_advance').select('*').order('receipt_date', { ascending: false }));
    if (advRes && !advRes.error && Array.isArray(advRes.data)) {
      await sqliteRun('DELETE FROM weekly_advance');
      for (const a of advRes.data) {
        await sqliteRun(
          `INSERT OR REPLACE INTO weekly_advance (id, receipt_date, team_leader, site_name, team_number, data, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [String(a.id), a.receipt_date, a.team_leader, a.site_name, a.team_number, typeof a.data === 'object' ? JSON.stringify(a.data) : (a.data || '{}'), a.created_at]
        );
      }
      saveJsonFallback('weekly_advance.json', advRes.data);
    }

    // 11. Sync Daily Joints Progress (if present in Supabase)
    const jointsRes = await safeSupa(supabase.from('joints_daily').select('*').order('report_date', { ascending: false }));
    if (!jointsRes) {
      console.warn('joints_daily is not readable in Supabase. Run supabase_joints_daily.sql in the Supabase SQL Editor; until then joints records cannot be saved.');
    }
    if (jointsRes && !jointsRes.error && Array.isArray(jointsRes.data)) {
      await sqliteRun('DELETE FROM joints_daily');
      for (const j of jointsRes.data) {
        await sqliteRun(
          `INSERT OR REPLACE INTO joints_daily (id, report_date, workers_count, notes, data, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [String(j.id), j.report_date, j.workers_count || 0, j.notes || '', typeof j.data === 'object' ? JSON.stringify(j.data) : (j.data || '{}'), j.created_at, j.updated_at || null]
        );
      }
      saveJsonFallback('joints_daily.json', jointsRes.data);
    }

    console.log('Local SQLite hydration from Supabase Cloud completed successfully.');
  } catch (syncErr) {
    console.warn('Cloud to local sync warning:', syncErr?.message || syncErr);
  }
};

// ── Automatic Schema Initialization & Seed Migration ───────────────────────
export const initDatabase = async () => {
  try {
    await sqliteRun(`CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY, actor_id TEXT, actor_name TEXT NOT NULL, actor_role TEXT NOT NULL,
      request_id TEXT NOT NULL, entity_table TEXT NOT NULL, record_id TEXT NOT NULL,
      action TEXT NOT NULL, before_data TEXT, after_data TEXT, changed_fields TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`);
    await sqliteRun('CREATE INDEX IF NOT EXISTS audit_events_time ON audit_events(created_at DESC, id DESC)');
    await sqliteRun('CREATE TABLE IF NOT EXISTS handover_state (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL)');
    // 1. Users table
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        session_version TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const userColumns = await sqliteAll('PRAGMA table_info(users)');
    if (!userColumns.some(c => c.name === 'session_version')) {
      await sqliteRun("ALTER TABLE users ADD COLUMN session_version TEXT NOT NULL DEFAULT ''");
      await sqliteRun('UPDATE users SET session_version = lower(hex(randomblob(16)))');
    }

    // 2. Categories table
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // 3. Tasks table
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        total_quantity REAL,
        completed_quantity REAL,
        progress_percent REAL DEFAULT 0,
        unit TEXT,
        notes TEXT,
        is_manual INTEGER DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (category_id) REFERENCES categories (id)
      )
    `);

    // 4. Sub-units (Nazalat) table
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS sub_units (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER,
        serial_number INTEGER,
        zone TEXT,
        code TEXT,
        white_marked INTEGER DEFAULT 0,
        white_extra INTEGER DEFAULT 0,
        white_applied INTEGER DEFAULT 0,
        white_date TEXT,
        brown_marked INTEGER DEFAULT 0,
        brown_extra INTEGER DEFAULT 0,
        brown_applied INTEGER DEFAULT 0,
        brown_date TEXT,
        status TEXT DEFAULT 'متبقي',
        notes TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Preserve the existing quantity column while hydrating older local databases.
    const subColumns = await sqliteAll('PRAGMA table_info(sub_units)');
    if (!subColumns.some(c => c.name === 'total_quantity')) {
      await sqliteRun('ALTER TABLE sub_units ADD COLUMN total_quantity REAL DEFAULT 0');
    }
    // Polishing follow-up (متابعة أعمال الجلي): daily achievement, notes, last update.
    for (const [name, type] of [['polish_daily', "TEXT DEFAULT ''"], ['polish_notes', "TEXT DEFAULT ''"],
      ['polish_updated_at', 'TEXT'], ['polish_updated_by', 'TEXT'],
      ['polish_percent', 'INTEGER'], ['polish_photos', "TEXT DEFAULT '[]'"],
      // Skylight pieces per downspout (marble distribution detail).
      ['skylight_white', 'INTEGER DEFAULT 0'], ['skylight_brown', 'INTEGER DEFAULT 0']]) {
      if (!subColumns.some(c => c.name === name)) await sqliteRun(`ALTER TABLE sub_units ADD COLUMN ${name} ${type}`);
    }

    // 5. Marble distribution table
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS marble_distribution (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        zone TEXT NOT NULL,
        task_name TEXT NOT NULL,
        white_qty INTEGER,
        brown_qty INTEGER,
        status TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // 6. Daily updates table
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS daily_updates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        sender_name TEXT,
        sender_role TEXT,
        message_text TEXT,
        media_url TEXT,
        media_type TEXT,
        reply_to_id INTEGER,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // 7. Materials consumption table
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS materials_consumption (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        day TEXT,
        start_time TEXT,
        end_time TEXT,
        prepared_by TEXT,
        basics TEXT,
        marble TEXT,
        sealants TEXT,
        bulk TEXT,
        notes TEXT,
        basics_notes TEXT,
        marble_notes TEXT,
        sealants_notes TEXT,
        bulk_notes TEXT,
        site_images TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME
      )
    `);

    // Additive upgrades for databases created before material photos/notes.
    const materialColumns = new Set((await sqliteAll('PRAGMA table_info(materials_consumption)')).map(c => c.name));
    for (const column of ['basics_notes', 'marble_notes', 'sealants_notes', 'bulk_notes', 'site_images']) {
      if (!materialColumns.has(column)) await sqliteRun(`ALTER TABLE materials_consumption ADD COLUMN ${column} TEXT`);
    }

    // 8. Workers wages table migration to support both schemas
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS workers_wages_new (
        id TEXT PRIMARY KEY,
        work_date TEXT NOT NULL,
        work_item TEXT,
        worker_name TEXT DEFAULT 'عمال ابو حيدر',
        shifts_count REAL DEFAULT 1,
        shift_price REAL DEFAULT 0,
        total_amount REAL DEFAULT 0,
        daily_rate REAL DEFAULT 0,
        work_days REAL DEFAULT 1,
        advance_payment REAL DEFAULT 0,
        net_wage REAL DEFAULT 0,
        notes TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Check if old workers_wages table exists without work_item
    const wagesCols = await sqliteAll('PRAGMA table_info(workers_wages)');
    const hasWorkItem = wagesCols.some(c => c.name === 'work_item');
    if (!hasWorkItem && wagesCols.length > 0) {
      await sqliteRun('DROP TABLE IF EXISTS workers_wages');
    }
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS workers_wages (
        id TEXT PRIMARY KEY,
        work_date TEXT NOT NULL,
        work_item TEXT,
        worker_name TEXT DEFAULT 'عمال ابو حيدر',
        shifts_count REAL DEFAULT 1,
        shift_price REAL DEFAULT 0,
        total_amount REAL DEFAULT 0,
        daily_rate REAL DEFAULT 0,
        work_days REAL DEFAULT 1,
        advance_payment REAL DEFAULT 0,
        net_wage REAL DEFAULT 0,
        notes TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // 9. Weekly advance table
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS weekly_advance (
        id TEXT PRIMARY KEY,
        receipt_date TEXT NOT NULL,
        team_leader TEXT,
        site_name TEXT,
        team_number TEXT,
        data TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME
      )
    `);

    // Seed accounts only when the users table is empty.
    // Production never receives well-known passwords: on an ephemeral disk this
    // block runs on EVERY boot, so a fixed default would be a permanent backdoor.
    const userCount = await sqliteGet('SELECT COUNT(*) as count FROM users');
    if (!userCount || userCount.count === 0) {
      const isProduction = process.env.NODE_ENV === 'production';
      const initialEmail = process.env.INITIAL_ADMIN_EMAIL;
      const initialPassword = process.env.INITIAL_ADMIN_PASSWORD;

      if (initialEmail && initialPassword) {
        await sqliteRun(
          'INSERT INTO users (email, password, name, role) VALUES (?, ?, ?, ?)',
          [initialEmail.trim().toLowerCase(), await hashPassword(initialPassword), 'المدير العام', 'super_admin']
        );
        console.log('Initial super_admin created from INITIAL_ADMIN_EMAIL.');
      } else if (!isProduction) {
        await sqliteRun(
          'INSERT INTO users (email, password, name, role) VALUES (?, ?, ?, ?)',
          ['admin@project.com', await hashPassword('admin123'), 'المدير العام', 'super_admin']
        );
        await sqliteRun(
          'INSERT INTO users (email, password, name, role) VALUES (?, ?, ?, ?)',
          ['engineer@project.com', await hashPassword('admin123'), 'المهندس المقيم', 'admin']
        );
        await sqliteRun(
          'INSERT INTO users (email, password, name, role) VALUES (?, ?, ?, ?)',
          ['viewer@project.com', await hashPassword('viewer123'), 'الإدارة العليا / الجهة المستفيدة', 'viewer']
        );
        console.log('Development accounts initialized in SQLite (hashed).');
      } else {
        console.warn(
          'No local users and no INITIAL_ADMIN_EMAIL / INITIAL_ADMIN_PASSWORD set. ' +
            'Accounts will come from Supabase if it is configured; otherwise nobody can sign in.'
        );
      }
    }

    await sqliteRun("UPDATE users SET session_version = lower(hex(randomblob(16))) WHERE session_version = ''");

    // Sync Materials Consumption if SQLite is empty
    const consumptionCount = await sqliteGet('SELECT COUNT(*) as count FROM materials_consumption');
    if (!consumptionCount || consumptionCount.count === 0) {
      if (!isSupabaseActive()) {
        const jsonReports = getJsonFallback('materials_consumption.json', []);
        for (const rep of jsonReports) {
          await sqliteRun(`
            INSERT INTO materials_consumption (id, date, day, start_time, end_time, prepared_by, basics, marble, sealants, bulk, notes, created_at, basics_notes, marble_notes, sealants_notes, bulk_notes, site_images)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `, [
            rep.id,
            rep.date,
            rep.day,
            rep.start_time || '08:00',
            rep.end_time || '17:00',
            rep.prepared_by,
            typeof rep.basics === 'object' ? JSON.stringify(rep.basics) : (rep.basics || '{}'),
            typeof rep.marble === 'object' ? JSON.stringify(rep.marble) : (rep.marble || '{}'),
            typeof rep.sealants === 'object' ? JSON.stringify(rep.sealants) : (rep.sealants || '{}'),
            typeof rep.bulk === 'object' ? JSON.stringify(rep.bulk) : (rep.bulk || '{}'),
            rep.notes || '',
            rep.created_at || new Date().toISOString(),
            rep.basics_notes || '', rep.marble_notes || '', rep.sealants_notes || '', rep.bulk_notes || '',
            typeof rep.site_images === 'string' ? rep.site_images : JSON.stringify(rep.site_images || [])
          ]);
        }
      }
    }

    // Sync Workers Wages if SQLite is empty
    const wagesCount = await sqliteGet('SELECT COUNT(*) as count FROM workers_wages');
    if (!wagesCount || wagesCount.count === 0) {
      if (!isSupabaseActive()) {
        const jsonWages = getJsonFallback('workers_wages.json', []);
        for (const w of jsonWages) {
          await sqliteRun(`
            INSERT OR REPLACE INTO workers_wages (id, work_date, work_item, worker_name, shifts_count, shift_price, total_amount, notes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `, [String(w.id), w.work_date, w.work_item, w.worker_name, w.shifts_count, w.shift_price, w.total_amount, w.notes, w.created_at]);
        }
      }
    }

    // Sync Weekly Advance if SQLite is empty
    const advanceCount = await sqliteGet('SELECT COUNT(*) as count FROM weekly_advance');
    if (!advanceCount || advanceCount.count === 0) {
      if (!isSupabaseActive()) {
        const jsonAdvances = getJsonFallback('weekly_advance.json', []);
        for (const adv of jsonAdvances) {
          await sqliteRun(`
            INSERT INTO weekly_advance (id, receipt_date, team_leader, site_name, team_number, data, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `, [
            String(adv.id),
            adv.receipt_date || '2026-07-26',
            adv.team_leader || 'خلفة ابو حيدر',
            adv.site_name || 'موقع الجندي المجهول',
            adv.team_number || '1',
            typeof adv.data === 'object' ? JSON.stringify(adv.data) : (adv.data || '{}'),
            adv.created_at || new Date().toISOString()
          ]);
        }
      }
    }

    // 9b. Daily joints progress table (one row per work day, rows kept in `data`)
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS joints_daily (
        id TEXT PRIMARY KEY,
        report_date TEXT NOT NULL,
        workers_count INTEGER DEFAULT 0,
        notes TEXT,
        data TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME
      )
    `);

    const jointsCount = await sqliteGet('SELECT COUNT(*) as count FROM joints_daily');
    if ((!jointsCount || jointsCount.count === 0) && !isSupabaseActive()) {
      for (const j of getJsonFallback('joints_daily.json', [])) {
        await sqliteRun(
          `INSERT OR IGNORE INTO joints_daily (id, report_date, workers_count, notes, data, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [String(j.id), j.report_date, j.workers_count || 0, j.notes || '', typeof j.data === 'object' ? JSON.stringify(j.data) : (j.data || '{}'), j.created_at || new Date().toISOString(), j.updated_at || null]
        );
      }
    }

    // 10. Marblex Progress Table
    await sqliteRun(`
      CREATE TABLE IF NOT EXISTS marblex_progress (
        id TEXT PRIMARY KEY,
        zone TEXT NOT NULL,
        item_name TEXT NOT NULL,
        total_pieces INTEGER DEFAULT 0,
        applied_pieces INTEGER DEFAULT 0,
        pieces_progress REAL DEFAULT 0,
        total_steel INTEGER DEFAULT 0,
        applied_steel INTEGER DEFAULT 0,
        steel_progress REAL DEFAULT 0,
        overall_progress REAL DEFAULT 0,
        status TEXT DEFAULT 'قيد التنفيذ',
        notes TEXT,
        updated_by TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME
      )
    `);

    // Sync active state from Supabase Cloud if available
    if (isSupabaseActive()) {
      await syncFromCloudToLocal();
    }

    const marblexCount = await sqliteGet('SELECT COUNT(*) as count FROM marblex_progress');
    if (!marblexCount || marblexCount.count === 0) {
      if (!isSupabaseActive()) {
        const jsonList = getJsonFallback('marblex_progress.json', []);
        if (jsonList && jsonList.length > 0) {
          for (const m of jsonList) {
            await sqliteRun(`
              INSERT OR REPLACE INTO marblex_progress (id, zone, item_name, total_pieces, applied_pieces, pieces_progress, total_steel, applied_steel, steel_progress, overall_progress, status, notes, updated_by, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [m.id, m.zone, m.item_name, m.total_pieces, m.applied_pieces, m.pieces_progress, m.total_steel, m.applied_steel, m.steel_progress, m.overall_progress, m.status, m.notes, m.updated_by, m.created_at, m.updated_at]);
          }
        }
      }
    }

    console.log('Database schema & records verified successfully.');
  } catch (err) {
    console.error('Database initialization error:', err);
    throw err;
  }
};

// The server awaits initialization before accepting requests.
export const databaseReady = initDatabase();

// ── Unified Database Abstraction ────────────────────────────────────────────

export const dbRun = async (sql, params = []) => {
  if (!isSupabaseActive()) return sqliteRun(sql, params);
  const clean = sql.replace(/\s+/g, ' ').trim();
  const update = clean.match(/^UPDATE (tasks|sub_units|marble_distribution) SET (.+) WHERE id = \?$/i);
  if (update) {
    const fields = update[2].split(',').map(field => field.trim().match(/^(\w+) = \?$/)?.[1]);
    if (fields.some(field => !field)) throw new Error('Unsupported update statement.');
    const row = await records.update(update[1], params.at(-1), Object.fromEntries(fields.map((field, i) => [field, params[i]])));
    return { id: row.id, changes: 1, row };
  }
  if (clean.startsWith('INSERT INTO daily_updates')) {
    const system = /VALUES \(NULL,/i.test(clean);
    const [user_id, sender_name, sender_role, message_text, media_url, media_type, reply_to_id] =
      system ? [null, ...params, null, null, null] : params;
    const row = await records.insert('daily_updates', { user_id, sender_name, sender_role,
      message_text, media_url, media_type, reply_to_id, created_at: new Date().toISOString() });
    return { id: row.id, changes: 1, row };
  }
  throw new DataError(400, 'هذه العملية غير مدعومة في وضع التخزين السحابي.', 'UNSUPPORTED_CLOUD_WRITE');
};

export const dbGet = async (sql, params = []) => {
  if (isSupabaseActive()) {
    try {
      const sqlClean = sql.replace(/\s+/g, ' ').trim();

      // Tasks lookup
      if (sqlClean.includes('FROM tasks WHERE id = ?')) {
        const result = await safeSupa(supabase.from('tasks').select('*').eq('id', params[0]).maybeSingle());
        if (result && result.data) return result.data;
      }

      // Users lookup
      if (sqlClean.includes('FROM users WHERE')) {
        if (sqlClean.includes('password = ?')) {
          const [email, password] = params;
          const result = await safeSupa(
            supabase.from('users').select('id, email, name, role').ilike('email', email.trim()).eq('password', password).maybeSingle()
          );
          if (result && result.data) return result.data;
        } else if (sqlClean.includes('LOWER(email) = LOWER(?)') || sqlClean.includes('email = ?')) {
          const [email] = params;
          const result = await safeSupa(
            supabase.from('users').select('id, email, name, role').ilike('email', email.trim()).maybeSingle()
          );
          if (result && result.data) return result.data;
        }
      }

      // Single sub-unit
      if (sqlClean.includes('FROM sub_units WHERE id = ?')) {
        const result = await safeSupa(supabase.from('sub_units').select('*').eq('id', params[0]).maybeSingle());
        if (result && result.data) return result.data;
      }

      // Sub-units counts
      if (sqlClean.includes('SELECT COUNT(*) as count FROM sub_units WHERE task_id = ?')) {
        let q = supabase.from('sub_units').select('*', { count: 'exact', head: true }).eq('task_id', params[0]);
        if (sqlClean.includes('status = ?')) {
          q = q.eq('status', params[1]);
        }
        const result = await safeSupa(q);
        if (result && result.count !== null && result.count !== undefined) {
          return { count: result.count };
        }
      }

      // Marble distribution
      if (sqlClean.includes('FROM marble_distribution WHERE id = ?')) {
        const result = await safeSupa(supabase.from('marble_distribution').select('*').eq('id', params[0]).maybeSingle());
        if (result && result.data) return result.data;
      }

      // Materials consumption item
      if (sqlClean.includes('FROM materials_consumption WHERE id = ?')) {
        const result = await safeSupa(supabase.from('materials_consumption').select('*').eq('id', params[0]).maybeSingle());
        if (result && result.data) {
          const r = result.data;
          return {
            ...r,
            basics: typeof r.basics === 'string' ? JSON.parse(r.basics || '{}') : (r.basics || {}),
            marble: typeof r.marble === 'string' ? JSON.parse(r.marble || '{}') : (r.marble || {}),
            sealants: typeof r.sealants === 'string' ? JSON.parse(r.sealants || '{}') : (r.sealants || {}),
            bulk: typeof r.bulk === 'string' ? JSON.parse(r.bulk || '{}') : (r.bulk || {}),
          };
        }
      }

      // Workers wages item
      if (sqlClean.includes('FROM workers_wages WHERE id = ?')) {
        const numId = parseInt(params[0], 10);
        const result = await safeSupa(supabase.from('workers_wages').select('*').eq('id', numId || params[0]).maybeSingle());
        if (result && result.data) return result.data;
      }

      // Marblex item
      if (sqlClean.includes('FROM marblex_progress WHERE id = ?')) {
        const result = await safeSupa(supabase.from('marblex_progress').select('*').eq('id', params[0]).maybeSingle());
        if (result && result.data) return result.data;
      }
    } catch (supabaseErr) {
      console.warn('Supabase dbGet fallback:', supabaseErr?.message || supabaseErr);
    }
  }

  return sqliteGet(sql, params);
};

export const dbAll = async (sql, params = []) => {
  if (isSupabaseActive()) {
    try {
      const sqlClean = sql.replace(/\s+/g, ' ').trim();

      // 1. Categories
      if (sqlClean.includes('FROM categories')) {
        const result = await safeSupa(supabase.from('categories').select('*').order('id', { ascending: true }));
        if (result && !result.error && Array.isArray(result.data)) return result.data;
      }

      // 2. Tasks with Category Name
      if (sqlClean.includes('FROM tasks') && (sqlClean.includes('JOIN categories') || sqlClean.includes('categories c'))) {
        const result = await safeSupa(supabase.from('tasks').select('*, categories(name)').order('id', { ascending: true }));
        if (result && !result.error && Array.isArray(result.data)) {
          return result.data.map(t => ({
            ...t,
            category_name: t.categories?.name || ''
          }));
        }
      }

      // 3. All Tasks
      if (sqlClean === 'SELECT * FROM tasks' || sqlClean.startsWith('SELECT * FROM tasks ORDER BY')) {
        const result = await safeSupa(supabase.from('tasks').select('*').order('id', { ascending: true }));
        if (result && !result.error && Array.isArray(result.data)) return result.data;
      }

      // 4. Sub-units (Nazalat) Aggregation (Dashboard KPIs)
      if (sqlClean.includes('FROM sub_units') && sqlClean.includes('GROUP BY zone, status')) {
        const result = await safeSupa(supabase.from('sub_units').select('zone, status'));
        if (result && !result.error && Array.isArray(result.data)) {
          const map = {};
          result.data.forEach(item => {
            const key = `${item.zone}:::${item.status}`;
            if (!map[key]) map[key] = { zone: item.zone, status: item.status, count: 0 };
            map[key].count++;
          });
          return Object.values(map);
        }
      }

      // 5. Sub-units (Nazalat Tracking Table & Counts)
      if (sqlClean.includes('FROM sub_units')) {
        if (sqlClean.includes('COUNT(*)')) {
          let q = supabase.from('sub_units').select('*', { count: 'exact', head: true });
          if (sqlClean.includes('WHERE task_id = ? AND status = ?')) {
            q = q.eq('task_id', params[0]).eq('status', params[1]);
          } else if (sqlClean.includes('WHERE task_id = ?')) {
            q = q.eq('task_id', params[0]);
          }
          const result = await safeSupa(q);
          if (result && result.count !== null && result.count !== undefined) {
            return [{ count: result.count }];
          }
        }

        let q = supabase.from('sub_units').select('*').order('serial_number', { ascending: true });
        if (sqlClean.includes('zone = ?') && sqlClean.includes('status = ?')) {
          q = q.eq('zone', params[0]).eq('status', params[1]);
        } else if (sqlClean.includes('zone = ?')) {
          q = q.eq('zone', params[0]);
        } else if (sqlClean.includes('status = ?')) {
          q = q.eq('status', params[0]);
        }
        const result = await safeSupa(q);
        if (result && !result.error && Array.isArray(result.data)) return result.data;
      }

      // 6. Marble Distribution
      if (sqlClean.includes('FROM marble_distribution')) {
        const result = await safeSupa(supabase.from('marble_distribution').select('*').order('id', { ascending: true }));
        if (result && !result.error && Array.isArray(result.data)) return result.data;
      }

      // 7. Daily Updates
      if (sqlClean.includes('FROM daily_updates')) {
        const result = await safeSupa(supabase.from('daily_updates').select('*').order('created_at', { ascending: true }));
        if (result && !result.error && Array.isArray(result.data)) return result.data;
      }

      // 8. Materials Consumption
      if (sqlClean.includes('FROM materials_consumption')) {
        const result = await safeSupa(
          supabase.from('materials_consumption').select('*').order('date', { ascending: false }).order('created_at', { ascending: false })
        );
        if (result && !result.error && Array.isArray(result.data)) {
          return result.data.map(r => ({
            ...r,
            basics: typeof r.basics === 'string' ? JSON.parse(r.basics || '{}') : (r.basics || {}),
            marble: typeof r.marble === 'string' ? JSON.parse(r.marble || '{}') : (r.marble || {}),
            sealants: typeof r.sealants === 'string' ? JSON.parse(r.sealants || '{}') : (r.sealants || {}),
            bulk: typeof r.bulk === 'string' ? JSON.parse(r.bulk || '{}') : (r.bulk || {}),
          }));
        }
      }

      // 9. Workers Wages
      if (sqlClean.includes('FROM workers_wages')) {
        const result = await safeSupa(
          supabase.from('workers_wages').select('*').order('work_date', { ascending: false }).order('created_at', { ascending: false })
        );
        if (result && !result.error && Array.isArray(result.data)) return result.data;
      }

      // 10. Users List
      if (sqlClean.includes('FROM users')) {
        const result = await safeSupa(
          supabase.from('users').select('id, email, name, role, password').order('id', { ascending: true })
        );
        if (result && !result.error && Array.isArray(result.data)) return result.data;
      }

      // 11. Marblex Progress
      if (sqlClean.includes('FROM marblex_progress')) {
        let q = supabase.from('marblex_progress').select('*').order('created_at', { ascending: true });
        if (sqlClean.includes('zone = ?') && sqlClean.includes('status = ?')) {
          q = q.eq('zone', params[0]).eq('status', params[1]);
        } else if (sqlClean.includes('zone = ?')) {
          q = q.eq('zone', params[0]);
        } else if (sqlClean.includes('status = ?')) {
          q = q.eq('status', params[0]);
        }
        const result = await safeSupa(q);
        if (result && !result.error && Array.isArray(result.data)) return result.data;
      }
    } catch (supabaseErr) {
      console.warn('Supabase dbAll fallback:', supabaseErr?.message || supabaseErr);
    }
  }

  return sqliteAll(sql, params);
};

export {
  supabase,
  sqliteDb
};
