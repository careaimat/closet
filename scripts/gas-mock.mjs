/**
 * Runs the real backend/Code.gs in Node against in-memory Sheets and Drive.
 * Imitates the parts the backend uses, including Sheets turning text like "10-12" into a date.
 */
import fs from 'node:fs'; import vm from 'node:vm'; import crypto from 'node:crypto';
const signed = (b) => [...b].map((x) => (x > 127 ? x - 256 : x));
const toBuf = (v) => (typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v.map((x) => x & 255)));
// Sheets' "automatic" format coercion for user-entered looking strings (subset).
function coerce(v, fmt) {
  if (typeof v !== 'string') return v;
  // Seen on the real service: formulas run even in text-formatted cells
  if (v[0] === "'") return v.slice(1);
  if (v[0] === '=' || v[0] === '+') return '#FORMULA(' + v + ')';
  if (fmt === '@') return v;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  const m = v.match(/^(\d{1,2})[-/](\d{1,2})$/);
  if (m && +m[1] <= 12 && +m[2] <= 31) return new Date(2026, +m[1] - 1, +m[2]);
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  return v;
}
class Sheet {
  constructor(name, stats) { this.name = name; this.rows = []; this.fmt = {}; this.stats = stats; }
  getLastRow() { this.stats.calls++; return this.rows.length; }
  getLastColumn() { this.stats.calls++; return this.rows.reduce((m, r) => Math.max(m, r ? r.length : 0), 0); }
  // Like the real thing, a new tab is 1000 x 26 and reaching past that throws
  getMaxRows() { return (this.maxRows ??= 1000); } insertRowsAfter(_, n) { this.maxRows = this.getMaxRows() + n; }
  getMaxColumns() { return (this.maxCols ??= 26); } insertColumnsAfter(_, n) { this.maxCols = this.getMaxColumns() + n; }
  setFrozenRows() {}
  f(r, c) { return this.fmt[r + ':' + c] ?? this.fmt['*:' + c]; }
  getRange(r, c, nr = 1, nc = 1) {
    const s = this; s.stats.calls++;
    if (nr < 1 || nc < 1 || r + nr - 1 > s.getMaxRows() || c + nc - 1 > s.getMaxColumns()) {
      throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
    }
    return {
      getValues() { s.stats.reads++; return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => s.rows[r - 1 + i]?.[c - 1 + j] ?? '')); },
      getValue() { return this.getValues()[0][0]; },
      setValues(v) { s.stats.writes++; v.forEach((row, i) => { s.rows[r - 1 + i] ??= []; row.forEach((x, j) => { s.rows[r - 1 + i][c - 1 + j] = coerce(x, s.f(r + i, c + j)); }); }); return this; },
      setValue(v) { return this.setValues([[v]]); },
      setNumberFormats(m) { m.forEach((row, i) => row.forEach((f, j) => { s.fmt[(r + i) + ':' + (c + j)] = f; })); return this; },
      setNumberFormat(f) { for (let j = 0; j < nc; j++) { if (nr >= 900) s.fmt['*:' + (c + j)] = f; else for (let i = 0; i < nr; i++) s.fmt[(r + i) + ':' + (c + j)] = f; } return this; },
    };
  }
  appendRow(v) { this.getRange(this.rows.length + 1, 1, 1, v.length).setValues([v]); }
  deleteRow(i) { this.stats.writes++; this.rows.splice(i - 1, 1); }
}
export function makeBackend(codePath, props = {}) {
  const stats = { calls: 0, reads: 0, writes: 0, driveCalls: 0 };
  const sheets = {}, files = {}, folders = {}, P = { APP_PASSPHRASE: 'pass', API_TOKEN: 'tok', ...props }, cache = {};
  const drive = {
    addFile(id, folderId, name = id) { files[id] = { id, folderId, name, trashed: false, bytes: Buffer.from('x'), type: 'image/webp' }; },
  };
  const wrapFile = (f) => ({ getId: () => f.id, getName: () => f.name, isTrashed: () => f.trashed, setTrashed: (t) => { stats.driveCalls++; f.trashed = t; }, getDateCreated: () => f.created ?? new Date(), makeCopy: (name, folder) => { const fid = 'copy-' + crypto.randomUUID(); files[fid] = { id: fid, folderId: folder.getId(), name, trashed: false, bytes: Buffer.from('sheet'), type: 'application/vnd.google-apps.spreadsheet', created: new Date() }; return wrapFile(files[fid]); }, getParents: () => { let d = false; stats.driveCalls++; return { hasNext: () => !d, next: () => { d = true; return { getId: () => f.folderId }; } }; }, getBlob: () => ({ getContentType: () => f.type, getBytes: () => signed(f.bytes) }) });
  const wrapFolder = (id) => ({ getId: () => id, isTrashed: () => false, getFiles: () => { const list = Object.values(files).filter((f) => f.folderId === id); let i = 0; return { hasNext: () => i < list.length, next: () => wrapFile(list[i++]) }; }, createFile: (b) => { const fid = 'f' + crypto.randomUUID(); files[fid] = { id: fid, folderId: id, name: b.name, trashed: false, bytes: toBuf(b.getBytes()), type: b.type || 'image/webp', created: new Date() }; return wrapFile(files[fid]); } });
  drive.addFile('active-ss', 'root', "PJ's Closet");
  const triggers = [];
  const ctx = {
    console, JSON, Date, Math, Number, String, Object, Array, Boolean, Error, decodeURIComponent, encodeURIComponent,
    Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => P[k] ?? null, setProperty: (k, v) => { P[k] = String(v); }, deleteProperty: (k) => { delete P[k]; } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] ?? null, put: (k, v) => { cache[k] = String(v); }, remove: (k) => { delete cache[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock() { stats.locked = true; }, tryLock() { return true; }, releaseLock() { stats.locked = false; } }) },
    ScriptApp: { WeekDay: { SUNDAY: 'SUNDAY' }, getProjectTriggers: () => triggers, newTrigger: (fn) => ({ timeBased() { return this; }, onWeekDay() { return this; }, atHour() { return this; }, create() { triggers.push({ getHandlerFunction: () => fn }); } }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ t, setMimeType() { return this; } }) },
    SpreadsheetApp: { flush() {}, getActiveSpreadsheet: () => ({ getSpreadsheetTimeZone: () => 'Asia/Almaty', getId: () => 'active-ss', getSheetByName: (n) => sheets[n] ?? null, insertSheet: (n) => (sheets[n] = new Sheet(n, stats)) }) },
    DriveApp: { getFolderById: (id) => { stats.driveCalls++; if (!folders[id]) throw new Error('no folder'); return wrapFolder(id); }, getFoldersByName: (name) => { const found = Object.keys(folders).filter((k) => folders[k] === name); let done = false; return { hasNext: () => found.length > 0 && !done, next: () => { done = true; return wrapFolder(found[0]); } }; }, createFolder: (name) => { const id = name === "PJ's Closet Backups" ? 'backups-folder' : 'closet-folder'; folders[id] = name; return wrapFolder(id); }, getFileById: (id) => { stats.driveCalls++; if (!files[id]) throw new Error('no file'); return wrapFile(files[id]); } },
    UrlFetchApp: { fetch: (u, o) => { stats.fetchWhileLocked = !!stats.locked; stats.lastFetch = { u, o }; return props.__ai ? props.__ai(u, o) : (() => { throw new Error('no ai'); })(); } },
    Utilities: {
      getUuid: () => crypto.randomUUID(), sleep() {},
      formatDate: (d, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(d),
      computeHmacSha256Signature: (v, k) => signed(crypto.createHmac('sha256', toBuf(k)).update(toBuf(v)).digest()),
      base64Encode: (b) => toBuf(b).toString('base64'), base64Decode: (s) => signed(Buffer.from(s, 'base64')),
      base64EncodeWebSafe: (b) => toBuf(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64DecodeWebSafe: (s) => signed(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
      newBlob: (d, t, name) => ({ name, getBytes: () => (typeof d === 'string' ? signed(Buffer.from(d)) : d), getDataAsString: () => toBuf(d).toString('utf8') }),
    },
  };
  vm.createContext(ctx); vm.runInContext(fs.readFileSync(codePath, 'utf8'), ctx);
  const raw = (body) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }).t);
  return { raw, cli: (action, extra = {}) => raw({ action, apiToken: 'tok', ...extra }), ctx, sheets, files, drive, props: P, stats };
}
