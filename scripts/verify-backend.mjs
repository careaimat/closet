import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeBackend } from './gas-mock.mjs';

const CODE = fileURLToPath(new URL('../backend/Code.gs', import.meta.url));
const T1 = '2026-12-01T05:00:00.000Z';
const T2 = '2026-12-02T05:00:00.000Z';
const seed = (be, item = {}) =>
  be.cli('item.upsert', { item: { id: 'i1', name: 'Tee', category: 'Tops', ...item } });
const items = (be) => be.cli('bootstrap').items;

// Text stays text
for (const size of ['10-12', '032', '=1+1', '+1', "'s"]) {
  const be = makeBackend(CODE);
  seed(be, { size });
  assert.equal(items(be)[0].size, size);
}

// Undo on one device keeps a wear from another; 1 wear per piece per local day; derived counts
{
  const be = makeBackend(CODE);
  seed(be, { initialWears: 5 });
  be.cli('wear.log', { logId: 'A', itemId: 'i1', wornAt: T1, wornOn: '2026-12-01' });
  be.cli('wear.log', { logId: 'B', itemId: 'i1', wornAt: T2, wornOn: '2026-12-02' });
  be.cli('wear.log', { logId: 'B', itemId: 'i1', wornAt: T2, wornOn: '2026-12-02' }); // retry
  be.cli('wear.log', { logId: 'DUP_DAY', itemId: 'i1', wornAt: T2, wornOn: '2026-12-02' }); // same day blocked
  assert.equal(items(be)[0].wearCount, 7); // 5 initial + 2 logs
  be.cli('wear.undo', { logId: 'A', itemId: 'i1', previousWearCount: 5, previousLastWorn: null });
  be.cli('wear.undo', { logId: 'A', itemId: 'i1', previousWearCount: 5, previousLastWorn: null });
  assert.equal(items(be)[0].wearCount, 6);
  be.cli('wear.log', { logId: 'C', itemId: 'i1', wornAt: T1, wornOn: '2026-11-30' });
  assert.equal(items(be)[0].lastWorn, '2026-12-02');
}

// Soft-delete preserves row + hides from bootstrap; original_file_id stored; weekly backup prunes to 8
{
  const be = makeBackend(CODE);
  be.cli('item.upsert', {
    item: { id: 'soft1', name: 'Coat', category: 'Outerwear', acquiredOn: '2026-12-20' },
    originalBase64: 'eA==',
    originalExt: 'jpg',
  });
  const boot1 = be.cli('bootstrap');
  assert.ok(boot1.items[0].originalFileId);
  assert.equal(boot1.items[0].acquiredOn, '2026-12-20');
  be.cli('item.delete', { itemId: 'soft1' });
  assert.equal(items(be).length, 0);
  assert.equal(be.sheets.Items.rows.length, 2, 'Soft-delete keeps row in sheet');
  be.ctx.setupCloset();
  assert.equal(String(be.cli('preferences.get').preferences.schema_version), '4');
  for (let i = 0; i < 10; i++) be.ctx.runWeeklyBackup();
  const liveBackups = Object.values(be.files).filter((f) => f.folderId === 'backups-folder' && !f.trashed);
  assert.equal(liveBackups.length, 8);
}

// Look counters, retries and undo
{
  const be = makeBackend(CODE);
  seed(be);
  const outfit = { id: 'o1', name: 'Look', itemIds: ['i1'], canvas: [], wearCount: 0 };
  const entries = [{ logId: 'L', itemId: 'i1', previousLastWorn: null }];
  be.cli('outfit.upsert', { outfit });
  be.cli('outfit.wear', { outfitId: 'o1', wornAt: T1, entries });
  be.cli('outfit.wear', { outfitId: 'o1', wornAt: T1, entries });
  be.cli('outfit.upsert', { outfit }); // stale copy from another device
  assert.equal(be.cli('bootstrap').outfits[0].wearCount, 1);
  be.cli('outfit.wearUndo', { outfitId: 'o1', entries, previousOutfitLastWorn: null });
  const after = be.cli('bootstrap');
  assert.deepEqual(
    [after.outfits[0].wearCount, after.items[0].wearCount, after.items[0].lastWorn],
    [0, 0, null],
  );
  assert.equal(after.wearLogs.length, 0);
}

// Late edits do not bring back a deleted piece
{
  const be = makeBackend(CODE);
  seed(be);
  be.cli('item.delete', { itemId: 'i1' });
  be.cli('item.update', { itemId: 'i1', patch: { notes: 'late' } });
  assert.equal(items(be).length, 0);
}

// A session can only trash files inside the closet folder; guessing is capped
{
  const be = makeBackend(CODE);
  const { sessionToken } = be.raw({ action: 'auth.unlock', passphrase: 'pass' });
  be.drive.addFile('PRIVATE', 'another-folder');
  be.raw({
    action: 'item.upsert',
    sessionToken,
    item: { id: 'z', thumbFileId: 'PRIVATE' },
    thumbBase64: 'eA==',
  });
  assert.equal(be.files.PRIVATE.trashed, false);
  for (let i = 0; i < 10; i++) be.raw({ action: 'auth.unlock', passphrase: `guess${i}` });
  assert.match(be.raw({ action: 'auth.unlock', passphrase: 'pass' }).error, /Too many/);
  assert.equal(be.raw({ action: 'ping' }).code, 'UNAUTHORIZED');
  assert.equal(be.raw({ action: 'ping', sessionToken }).ok, true);
}

// AI stylist: not under the lock, incomplete looks dropped, retries answered once
{
  const looks = [
    { title: 'Two shoes', itemIds: ['s1', 's2'], reason: '' },
    { title: 'Whole look', itemIds: ['t', 'b', 's1', 'invented'], reason: '' },
  ];
  const reply = { candidates: [{ content: { parts: [{ text: JSON.stringify(looks) }] } }] };
  const be = makeBackend(CODE, {
    AI_API_KEY: 'secret',
    __ai: () => ({ getContentText: () => JSON.stringify(reply) }),
  });
  for (const [id, category] of [['t', 'Tops'], ['b', 'Bottoms'], ['s1', 'Shoes'], ['s2', 'Shoes']]) {
    be.cli('item.upsert', { item: { id, name: id, category } });
  }
  const res = be.cli('style.create', { id: 'r1', prompt: 'dinner' });
  be.cli('style.create', { id: 'r1', prompt: 'dinner' });
  assert.deepEqual(res.request.outfits.map((o) => o.itemIds), [['t', 'b', 's1']]);
  assert.equal(be.cli('style.list').requests.length, 1);
  assert.equal(be.stats.fetchWhileLocked, false);
  assert.ok(!be.stats.lastFetch.u.includes('secret'));
}

// A Sheet written by an earlier version upgrades by itself: nothing shifts, wears carry over
{
  const be = makeBackend(CODE);
  const v2Items = [
    'id', 'slug', 'name', 'description', 'category', 'subcategory', 'brand', 'size', 'color',
    'material', 'condition', 'seasons_json', 'occasions_json', 'notes', 'thumb_file_id',
    'full_file_id', 'dominant_hex', 'dominant_luminance', 'manual_order', 'wear_count',
    'last_worn', 'archived', 'is_demo', 'created_at', 'updated_at',
  ];
  const tab = (name, rows) => {
    const sheet = be.ctx.SpreadsheetApp.getActiveSpreadsheet().insertSheet(name);
    sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  };
  const late = '2026-12-20T20:30:00.000Z'; // already the 21st in the Sheet's zone
  const coat = {
    id: 'c1', name: 'Coat', category: 'Outerwear', dominant_hex: '#112233',
    dominant_luminance: 0.12, wear_count: 13, last_worn: late, archived: false,
  };
  const blank = v2Items.map(() => '');
  tab('Items', [v2Items, blank, v2Items.map((h) => coat[h] ?? '')]);
  tab('WearLogs', [
    ['id', 'item_id', 'outfit_id', 'worn_at', 'note'],
    ['L1', 'c1', 'o1', late, 'Evening'],
  ]);
  const read = () => be.cli('bootstrap');
  const [item] = read().items;
  assert.deepEqual(
    [item.dominantHex, item.dominantLuminance, item.wearCount, item.initialWears, item.lastWorn],
    ['#112233', 0.12, 13, 12, '2026-12-21'],
  );
  assert.deepEqual([read().wearLogs[0].wornOn, read().wearLogs[0].note], ['2026-12-21', 'Evening']);
  assert.equal(Object.values(be.files).filter((f) => f.folderId === 'backups-folder').length, 1);
  be.cli('wear.log', { logId: 'L2', itemId: 'c1', wornAt: T1, wornOn: '2026-12-22' });
  assert.equal(read().items[0].wearCount, 14);
  be.cli('wear.log', { logId: 'L3', itemId: 'c1', wornAt: T1, wornOn: '2026-11-01' });
  assert.equal(read().items[0].lastWorn, '2026-12-22');
}

// Rearranged columns stop with a clear message instead of reading shifted data
{
  const be = makeBackend(CODE);
  const sheet = be.ctx.SpreadsheetApp.getActiveSpreadsheet().insertSheet('WearLogs');
  sheet.getRange(1, 1, 1, 5).setValues([['id', 'outfit_id', 'item_id', 'worn_at', 'note']]);
  assert.match(be.cli('bootstrap').error, /column 2 should be "item_id"/);
}

// The CLI restores the app's own export into an empty closet: images, counts, looks
{
  const { buildZipArchive } = await import('../src/lib/backupExport.ts');
  const be = makeBackend(CODE);
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => res.end(JSON.stringify(be.raw(JSON.parse(body)))));
  });
  await new Promise((done) => server.listen(0, done));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closet-'));
  const root = fileURLToPath(new URL('..', import.meta.url));
  for (const d of ['cloud', 'src']) fs.cpSync(path.join(root, d), path.join(dir, d), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(
    path.join(dir, 'data', 'cloud.json'),
    JSON.stringify({ apiUrl: `http://localhost:${server.address().port}`, apiToken: 'tok' }),
  );
  const garments = ['aaaaaaaa-1111', 'bbbbbbbb-2222'].map((id, i) => ({
    id, slug: 'navy-tee', name: 'Navy Tee', category: 'Tops', thumbFileId: 'OLD', fullFileId: 'OLD',
    wearCount: [3, 12][i], initialWears: [1, undefined][i],
  }));
  const wearLogs = ['2026-12-01', '2026-12-02'].flatMap((d) =>
    garments.map((g, i) => ({ id: d + i, itemId: g.id, outfitId: 'o1', wornAt: `${d}T05:00:00.000Z`, wornOn: d })),
  );
  const outfits = [{ id: 'o1', name: 'Look', itemIds: garments.map((g) => g.id), canvas: [], wearCount: 2 }];
  const bytes = (s) => new TextEncoder().encode(s);
  const zip = path.join(dir, 'backup.zip');
  fs.writeFileSync(zip, buildZipArchive([
    { name: 'closet-backup.json', data: bytes(JSON.stringify({ garments, outfits, wearLogs })) },
    ...garments.flatMap((g) => ['thumb', 'full'].map((k) => ({
      name: `images/${g.slug}--${g.id.slice(-8)}-${k}.webp`, data: bytes(g.id + k),
    }))),
  ]));
  const restore = (...flags) => new Promise((done) => {
    const p = spawn(process.execPath, ['--experimental-strip-types', path.join(dir, 'cloud/closet-cloud.mjs'), 'restore', '--backup', zip, ...flags]);
    p.on('close', done);
  });
  assert.equal(await restore(), 0);
  assert.notEqual(await restore(), 0, 'A closet with pieces needs --force');
  assert.equal(await restore('--force'), 0);
  server.close();
  fs.rmSync(dir, { recursive: true });
  const after = be.cli('bootstrap');
  assert.deepEqual(after.items.map((g) => g.wearCount), [3, 12]);
  assert.deepEqual([after.outfits[0].wearCount, after.wearLogs.length], [2, 4]);
  for (const g of after.items) {
    const { image } = be.cli('image.get', { fileId: g.thumbFileId });
    assert.equal(Buffer.from(image.base64, 'base64').toString(), g.id + 'thumb');
  }
}

// Every site the app calls must be allowed by the build's security policy
{
  const root = fileURLToPath(new URL('..', import.meta.url));
  const allowed = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8').match(/connect-src[^"]+/)[0];
  const lib = path.join(root, 'src', 'lib');
  for (const f of fs.readdirSync(lib)) {
    for (const [host] of fs.readFileSync(path.join(lib, f), 'utf8').matchAll(/https:\/\/[\w.-]*open-meteo\.com/g)) {
      assert.ok(allowed.includes(host), `${host} (${f}) is missing from connect-src in vite.config.ts`);
    }
  }
}

// Reorder preserves text/formulas; mock coerces leading '+' even in '@' cells
{
  const be = makeBackend(CODE);
  be.cli('item.upsert', {
    item: { id: 'r1', name: 'A', category: 'Tops', size: '10-12', notes: '=1+1' },
  });
  be.cli('item.upsert', {
    item: { id: 'r2', name: 'B', category: 'Tops', size: '032', notes: '+1' },
  });
  be.cli('item.upsert', {
    item: { id: 'r3', name: 'C', category: 'Tops', notes: "'s" },
  });
  be.cli('item.reorder', {
    orders: [
      { id: 'r1', manualOrder: 2 },
      { id: 'r2', manualOrder: 0 },
      { id: 'r3', manualOrder: 1 },
    ],
  });
  const byId = new Map(items(be).map((g) => [g.id, g]));
  assert.equal(byId.get('r1').size, '10-12');
  assert.equal(byId.get('r1').notes, '=1+1');
  assert.equal(byId.get('r2').size, '032');
  assert.equal(byId.get('r2').notes, '+1');
  assert.equal(byId.get('r3').notes, "'s");
  // Ensure the simulation itself catches raw '+' writes in '@' cells
  be.sheets.Items.getRange(2, 8, 1, 1).setNumberFormat('@').setValue('+1');
  assert.equal(be.sheets.Items.getRange(2, 8, 1, 1).getValue(), '#FORMULA(+1)');
}

// style.create excludes soft-deleted items even if archived is false
{
  let seenPrompt = '';
  const reply = { candidates: [{ content: { parts: [{ text: '[]' }] } }] };
  const be = makeBackend(CODE, {
    AI_API_KEY: 'secret',
    __ai: (_u, o) => {
      seenPrompt = o.payload;
      return { getContentText: () => JSON.stringify(reply) };
    },
  });
  be.cli('item.upsert', { item: { id: 'live-t', name: 'Live Top', category: 'Tops' } });
  be.cli('item.upsert', {
    item: { id: 'del-t', name: 'Ghost Top', category: 'Tops', archived: false, deletedAt: '2026-12-20T00:00:00.000Z' },
  });
  be.cli('style.create', { id: 'sr-del', prompt: 'everyday' });
  assert.ok(seenPrompt.includes('Live Top'));
  assert.ok(!seenPrompt.includes('Ghost Top'), 'Soft-deleted piece must not be sent to AI stylist');
}

// CLI `add` reads the item back from Sheet and fails if it is missing after upsert
{
  const be = makeBackend(CODE);
  let hideOnBootstrap = false;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      const out = be.raw(parsed);
      if (hideOnBootstrap && parsed.action === 'bootstrap') out.items = [];
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((done) => server.listen(0, done));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closet-add-'));
  const root = fileURLToPath(new URL('..', import.meta.url));
  for (const d of ['cloud', 'src']) fs.cpSync(path.join(root, d), path.join(dir, d), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(
    path.join(dir, 'data', 'cloud.json'),
    JSON.stringify({ apiUrl: `http://localhost:${server.address().port}`, apiToken: 'tok' }),
  );
  const meta = path.join(dir, 'meta.json');
  const thumb = path.join(dir, 't.webp');
  const full = path.join(dir, 'f.webp');
  fs.writeFileSync(meta, JSON.stringify({ id: 'add-1', name: 'Added Tee', category: 'Tops', subcategory: 'T-Shirts' }));
  fs.writeFileSync(thumb, 'thumb-bytes');
  fs.writeFileSync(full, 'full-bytes');
  const runAdd = () => new Promise((done) => {
    let out = '', err = '';
    const p = spawn(process.execPath, [
      '--experimental-strip-types',
      path.join(dir, 'cloud/closet-cloud.mjs'),
      'add', '--meta-file', meta, '--thumb', thumb, '--full', full,
    ]);
    p.stdout.on('data', (c) => (out += c));
    p.stderr.on('data', (c) => (err += c));
    p.on('close', (code) => done({ code, out, err }));
  });
  const okRes = await runAdd();
  assert.equal(okRes.code, 0, okRes.err);
  const parsed = JSON.parse(okRes.out);
  assert.equal(parsed.verified, true);
  assert.ok(parsed.item.thumbFileId && parsed.item.fullFileId);
  hideOnBootstrap = true;
  const badRes = await runAdd();
  assert.notEqual(badRes.code, 0, 'add must fail when read-back cannot find item');
  assert.match(badRes.err, /not found in Sheet/);
  server.close();
  fs.rmSync(dir, { recursive: true });
}

// v4 Acquire: bootstrap returns acquisitions, CRUD + formula safety + boughtItemId clear + delete
{
  const be = makeBackend(CODE);
  const up = be.cli('acquisitions.upsert', {
    acquisition: {
      id: 'a1',
      gapReason: '=SUM(1,2)',
      name: 'Charcoal Coat',
      category: 'Outerwear',
      subcategory: 'Coats',
      brand: 'COS',
      shopName: 'COS KZ',
      productUrl: 'javascript:alert(1)',
      imageUrl: 'https://example.com/coat.jpg',
      price: 149000,
      originalPrice: 189000,
      currency: 'KZT',
      discountNote: '+21% off',
      material: '80% Wool',
      qualityNote: 'Lined wool coat',
      sizesAvailable: 'M, L',
      gapKey: 'staple:WinterCoat',
      marketplaceTier: 'retail',
    },
  });
  assert.equal(up.ok, true);
  assert.equal(up.acquisition.productUrl, '', 'Unsafe URL must be stripped');
  assert.equal(up.acquisition.imageUrl, 'https://example.com/coat.jpg');
  assert.equal(up.acquisition.gapReason, '=SUM(1,2)');
  assert.equal(up.acquisition.discountNote, '+21% off');
  assert.equal(up.acquisition.material, '80% Wool');
  assert.equal(up.acquisition.marketplaceTier, 'retail');

  be.cli('acquisitions.updateStatus', { id: 'a1', status: 'bought', boughtItemId: 'g-buy' });
  let boot = be.cli('bootstrap');
  assert.equal(boot.acquisitions.length, 1);
  assert.equal(boot.acquisitions[0].status, 'bought');
  assert.equal(boot.acquisitions[0].boughtItemId, 'g-buy');

  be.cli('acquisitions.updateStatus', { id: 'a1', status: 'saved', boughtItemId: null });
  boot = be.cli('bootstrap');
  assert.equal(boot.acquisitions[0].status, 'saved');
  assert.equal(boot.acquisitions[0].boughtItemId, null);

  be.cli('acquisitions.delete', { id: 'a1' });
  assert.equal(be.cli('bootstrap').acquisitions.length, 0);
}

// Placeholder garment stores externalImageUrl and clears it when real Drive cutout is uploaded
{
  const be = makeBackend(CODE);
  be.cli('item.upsert', {
    item: {
      id: 'ph1',
      name: 'Bought Coat',
      category: 'Outerwear',
      acquiredOn: '2026-12-26',
      externalImageUrl: 'https://example.com/coat.jpg',
    },
  });
  assert.equal(items(be)[0].externalImageUrl, 'https://example.com/coat.jpg');
  be.cli('item.upsert', {
    item: { id: 'ph1', name: 'Bought Coat', category: 'Outerwear' },
    thumbBase64: 'dGh1bWI=',
    fullBase64: 'ZnVsbA==',
  });
  const upgraded = items(be)[0];
  assert.equal(upgraded.externalImageUrl, undefined, 'Real Drive upload must clear externalImageUrl');
  assert.equal(upgraded.acquiredOn, '2026-12-26', 'Real upload must preserve acquiredOn');
  assert.ok(upgraded.thumbFileId && upgraded.fullFileId);
}

// CLI `audit` + `acquisitions add` read-back check
{
  const be = makeBackend(CODE);
  seed(be, { wearCount: 10, initialWears: 10 });
  let hideAcq = false;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      const out = be.raw(parsed);
      if (hideAcq && parsed.action === 'acquisitions.list') out.acquisitions = [];
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((done) => server.listen(0, done));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closet-acq-'));
  const root = fileURLToPath(new URL('..', import.meta.url));
  for (const d of ['cloud', 'src']) fs.cpSync(path.join(root, d), path.join(dir, d), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(
    path.join(dir, 'data', 'cloud.json'),
    JSON.stringify({ apiUrl: `http://localhost:${server.address().port}`, apiToken: 'tok' }),
  );
  const picksPath = path.join(dir, 'picks.json');
  fs.writeFileSync(picksPath, JSON.stringify([{ id: 'p1', name: 'Test Pick', category: 'Tops', productUrl: 'https://example.com/p', imageUrl: 'https://example.com/p.jpg' }]));
  const runCli = (...args) => new Promise((done) => {
    let out = '', err = '';
    const p = spawn(process.execPath, ['--experimental-strip-types', path.join(dir, 'cloud/closet-cloud.mjs'), ...args]);
    p.stdout.on('data', (c) => (out += c));
    p.stderr.on('data', (c) => (err += c));
    p.on('close', (code) => done({ code, out, err }));
  });
  const auditRes = await runCli('audit', '--json');
  assert.equal(auditRes.code, 0, auditRes.err);
  assert.ok(JSON.parse(auditRes.out).activeGaps.some((g) => g.key === 'backup:i1'));
  const addOk = await runCli('acquisitions', 'add', '--file', picksPath);
  assert.equal(addOk.code, 0, addOk.err);
  assert.equal(JSON.parse(addOk.out).verified, true);
  hideAcq = true;
  const addFail = await runCli('acquisitions', 'add', '--file', picksPath);
  assert.notEqual(addFail.code, 0, 'acquisitions add must fail if read-back misses item');
  server.close();
  fs.rmSync(dir, { recursive: true });
}

// CSP allows https: product preview images in Vite build config
{
  const root = fileURLToPath(new URL('..', import.meta.url));
  const viteCfg = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
  assert.match(viteCfg, /img-src[^"]*https:/);
}

console.log('BACKEND CHECKS PASSED (Code.gs against in-memory Sheets and Drive)');
