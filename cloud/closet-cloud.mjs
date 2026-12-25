#!/usr/bin/env node
/**
 * PJ's Closet — Zero-dependency Google Sheets & Drive Cloud CLI
 * Reads credentials from data/cloud.json (gitignored): { "apiUrl": "...", "apiToken": "..." }
 * Never prints apiToken.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLOUD_CONFIG_PATH = path.join(ROOT, 'data', 'cloud.json');

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

function loadConfig() {
  if (!fs.existsSync(CLOUD_CONFIG_PATH)) {
    console.error(
      `Missing ${CLOUD_CONFIG_PATH}.\nFollow backend/SETUP.md to deploy Code.gs and create data/cloud.json with { "apiUrl", "apiToken" }.`,
    );
    process.exit(1);
  }
  const cfg = JSON.parse(fs.readFileSync(CLOUD_CONFIG_PATH, 'utf8'));
  if (!cfg.apiUrl || !cfg.apiToken) {
    console.error('data/cloud.json must contain both "apiUrl" and "apiToken".');
    process.exit(1);
  }
  return cfg;
}

async function callApi(action, extra = {}) {
  const cfg = loadConfig();
  const res = await fetch(cfg.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    redirect: 'follow',
    body: JSON.stringify({
      action,
      apiToken: cfg.apiToken,
      ...extra,
    }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from Apps Script`);
  }
  const data = await res.json();
  if (!data.ok) {
    throw new Error(data.error || `API error for ${action}`);
  }
  return data;
}

function readJsonFile(p) {
  return JSON.parse(fs.readFileSync(path.resolve(p), 'utf8'));
}

async function loadLocalDemoItems() {
  const seedPath = path.join(ROOT, 'src', 'data', 'demoSeed.ts');
  const metricsPath = path.join(ROOT, 'src', 'data', 'cutoutMetrics.json');
  const metrics = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
  const src = fs.readFileSync(seedPath, 'utf8');
  const items = [];
  const blockRe = /\{\s*id:\s*'([^']+)',[\s\S]*?slug:\s*'([^']+)',[\s\S]*?name:\s*'([^']+)',[\s\S]*?category:\s*'([^']+)',[\s\S]*?subcategory:\s*'([^']+)',[\s\S]*?brand:\s*'([^']*)',[\s\S]*?color:\s*'([^']*)',[\s\S]*?archived:\s*(true|false)/g;
  let m;
  while ((m = blockRe.exec(src)) !== null) {
    const slug = m[2];
    items.push({
      id: m[1],
      slug,
      name: m[3],
      category: m[4],
      subcategory: m[5],
      brand: m[6],
      color: m[7],
      archived: m[8] === 'true',
      dominantLuminance: metrics[slug]?.dominantLuminance ?? 0.5,
    });
  }
  return items;
}

function printHelp() {
  console.log(`PJ's Closet Cloud CLI
Usage:
  node cloud/closet-cloud.mjs ping
  node cloud/closet-cloud.mjs list [--archived] [--json]
  node cloud/closet-cloud.mjs check-dup --category <cat> --subcategory <sub> --color <color> [--luminance <0..1>] [--brand <brand>] [--name <name>] [--local-demo]
  node cloud/closet-cloud.mjs add --meta-file <item.json> --thumb <thumb.webp> --full <full.webp> [--original <raw.jpg>]
  node cloud/closet-cloud.mjs update <id> --meta-file <patch.json>
  node cloud/closet-cloud.mjs wear <id> [--note "..."] [--day YYYY-MM-DD]
  node cloud/closet-cloud.mjs restore --backup <backup.zip-or-dir> [--force]
  node cloud/closet-cloud.mjs style pending
  node cloud/closet-cloud.mjs style answer <request-id> --file <outfits.json>
  node cloud/closet-cloud.mjs acquisitions list [--status suggested|saved|dismissed|bought]
  node cloud/closet-cloud.mjs prefs get
  node cloud/closet-cloud.mjs prefs set <key> <value>`);
}

function localDay(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Reads an uncompressed (STORE) .zip produced by backupExport.ts into a Map<name, Buffer>. */
function readStoreZip(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const files = new Map();
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const compSize = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const name = buf.subarray(off + 30, off + 30 + nameLen).toString('utf8');
    const dataStart = off + 30 + nameLen + extraLen;
    if (dataStart + compSize > buf.length) throw new Error(`Backup is cut off at ${name}. Export it again.`);
    if (method !== 0) throw new Error(`Unsupported ZIP compression method (${method}) for ${name}. Extract the folder first.`);
    files.set(name, buf.subarray(dataStart, dataStart + compSize));
    off = dataStart + compSize;
  }
  return files;
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0];

  if (!cmd || flags.help || cmd === 'help') {
    printHelp();
    return;
  }

  if (cmd === 'ping') {
    const res = await callApi('ping');
    console.log(JSON.stringify({ ok: true, authMode: res.authMode, serverTime: res.serverTime }, null, 2));
    return;
  }

  if (cmd === 'list') {
    const data = await callApi('bootstrap');
    const items = (data.items || []).filter((g) => (flags.archived ? g.archived : !g.archived));
    if (flags.json) {
      console.log(JSON.stringify(items, null, 2));
      return;
    }
    if (items.length === 0) {
      console.log(flags.archived ? 'No archived items.' : 'No active items in cloud sheet.');
      return;
    }
    for (const g of items) {
      console.log(
        `${g.id} | ${g.category}/${g.subcategory} | ${g.name} | ${g.color || '-'} | L=${Number(g.dominantLuminance).toFixed(2)} | ${g.brand || '(no brand)'} | wears:${g.wearCount}`,
      );
    }
    return;
  }

  if (cmd === 'check-dup') {
    if (!flags.category || !flags.subcategory || !flags.color) {
      throw new Error('check-dup requires --category, --subcategory, and --color');
    }
    const existing = flags['local-demo']
      ? await loadLocalDemoItems()
      : (await callApi('bootstrap')).items || [];
    const candidate = {
      category: String(flags.category),
      subcategory: String(flags.subcategory),
      color: String(flags.color),
      brand: flags.brand ? String(flags.brand) : undefined,
      name: flags.name ? String(flags.name) : undefined,
      dominantLuminance:
        flags.luminance !== undefined ? Number(flags.luminance) : undefined,
    };
    // Same scorer as the app, so the two cannot drift apart
    const { findLikelyDuplicates } = await import('../src/lib/duplicates.ts');
    const matches = findLikelyDuplicates(candidate, existing).map(({ item, score, reasons }) => ({
      id: item.id,
      name: item.name,
      brand: item.brand,
      color: item.color,
      score,
      reasons,
    }));
    console.log(JSON.stringify({ ok: true, source: flags['local-demo'] ? 'local-demo' : 'cloud', matches }, null, 2));
    return;
  }

  if (cmd === 'add') {
    if (!flags['meta-file'] || !flags.thumb || !flags.full) {
      throw new Error('add requires --meta-file, --thumb, and --full');
    }
    const meta = readJsonFile(flags['meta-file']);
    const thumbBase64 = fs.readFileSync(path.resolve(flags.thumb)).toString('base64');
    const fullBase64 = fs.readFileSync(path.resolve(flags.full)).toString('base64');
    const extra = { thumbBase64, fullBase64 };
    if (flags.original && fs.existsSync(path.resolve(flags.original))) {
      extra.originalBase64 = fs.readFileSync(path.resolve(flags.original)).toString('base64');
      extra.originalExt = path.extname(flags.original).replace(/^\./, '') || 'jpg';
    }
    const item = {
      id: meta.id || crypto.randomUUID(),
      initialWears: Number(meta.initialWears ?? meta.wearCount ?? 0),
      ...meta,
      isDemo: false,
      archived: Boolean(meta.archived),
      wearCount: Number(meta.wearCount || 0),
    };
    await callApi('item.upsert', { item, ...extra });
    const after = await callApi('bootstrap');
    const stored = (after.items || []).find((g) => g.id === item.id);
    if (!stored) {
      throw new Error(`Item ${item.id} was not found in Sheet after upload`);
    }
    if (extra.thumbBase64 && !stored.thumbFileId) {
      throw new Error(`Item ${item.id} is missing thumbFileId after upload`);
    }
    if (extra.fullBase64 && !stored.fullFileId) {
      throw new Error(`Item ${item.id} is missing fullFileId after upload`);
    }
    console.log(JSON.stringify({ ok: true, verified: true, item: stored }, null, 2));
    return;
  }

  if (cmd === 'restore') {
    if (!flags.backup) throw new Error('restore requires --backup <backup.zip-or-dir>');
    const target = path.resolve(flags.backup);
    let getFile;
    if (fs.statSync(target).isDirectory()) {
      getFile = (name) => {
        const p = path.join(target, name);
        return fs.existsSync(p) ? fs.readFileSync(p) : null;
      };
    } else {
      const map = readStoreZip(target);
      getFile = (name) => map.get(name) ?? null;
    }
    const backupBuf = getFile('closet-backup.json');
    if (!backupBuf) throw new Error('Backup is missing closet-backup.json');
    const payload = JSON.parse(backupBuf.toString('utf8'));
    const garments = (payload.garments || []).filter((g) => !g.isDemo);
    const ids = new Set(garments.map((g) => g.id));
    const logs = (payload.wearLogs || []).filter((l) => ids.has(l.itemId));
    const outfits = (payload.outfits || []).filter((o) => !o.isDemo);

    const current = await callApi('bootstrap');
    if ((current.items || []).length > 0 && !flags.force) {
      throw new Error(
        `This closet already has ${current.items.length} pieces. Restoring overwrites pieces with the same id. ` +
          'Add --force to continue, for example to resume an interrupted restore.',
      );
    }

    const missingImages = [];
    for (const [i, g] of garments.entries()) {
      // Current exports add the end of the id to the name; older ones used the slug alone
      const image = (kind) => {
        const buf =
          getFile(`images/${g.slug}--${g.id.slice(-8)}-${kind}.webp`) ??
          getFile(`images/${g.slug}-${kind}.webp`);
        if (!buf) missingImages.push(`${g.slug} (${kind})`);
        return buf?.toString('base64');
      };
      const thumbBase64 = image('thumb');
      const fullBase64 = image('full');
      const logged = logs.filter((l) => l.itemId === g.id).length;
      await callApi('item.upsert', {
        item: {
          ...g,
          deletedAt: null,
          initialWears: g.initialWears ?? Math.max(0, (g.wearCount || 0) - logged),
          // Ids from the backup point at the old Drive; keep one only if there is no file to upload
          thumbFileId: thumbBase64 ? undefined : g.thumbFileId,
          fullFileId: fullBase64 ? undefined : g.fullFileId,
          originalFileId: undefined,
        },
        thumbBase64,
        fullBase64,
      });
      console.error(`Restored ${i + 1}/${garments.length}`);
    }
    for (const outfit of outfits) await callApi('outfit.upsert', { outfit });
    for (let i = 0; i < logs.length; i += 500) {
      await callApi('wear.import', { logs: logs.slice(i, i + 500) });
    }

    const after = await callApi('bootstrap');
    const has = (list, id) => (list || []).some((x) => x.id === id);
    const lost = [
      ...garments.filter((g) => !has(after.items, g.id)),
      ...outfits.filter((o) => !has(after.outfits, o.id)),
      ...logs.filter((l) => !has(after.wearLogs, l.id)),
    ].length;
    const ok = lost === 0 && missingImages.length === 0;
    console.log(
      JSON.stringify(
        {
          ok,
          itemsRestored: garments.length,
          outfitsRestored: outfits.length,
          logsRestored: logs.length,
          recordsNotFoundAfterwards: lost,
          missingImages,
        },
        null,
        2,
      ),
    );
    if (!ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'update') {
    const id = positionals[1];
    if (!id || !flags['meta-file']) {
      throw new Error('update requires <id> and --meta-file <patch.json>');
    }
    const patch = readJsonFile(flags['meta-file']);
    const res = await callApi('item.update', { itemId: id, patch });
    console.log(JSON.stringify({ ok: true, item: res.item }, null, 2));
    return;
  }

  if (cmd === 'wear') {
    const id = positionals[1];
    if (!id) throw new Error('wear requires <id>');
    const wornAt = new Date().toISOString();
    const res = await callApi('wear.log', {
      logId: crypto.randomUUID(),
      itemId: id,
      wornAt,
      wornOn: flags.day ? String(flags.day) : localDay(),
      note: flags.note ? String(flags.note) : '',
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'style' && positionals[1] === 'pending') {
    const [reqData, boot] = await Promise.all([
      callApi('style.list'),
      callApi('bootstrap'),
    ]);
    const pending = (reqData.requests || []).filter((r) => r.status === 'pending');
    const activeCloset = (boot.items || [])
      .filter((g) => !g.archived)
      .map((g) => ({
        id: g.id,
        name: g.name,
        category: g.category,
        subcategory: g.subcategory,
        color: g.color,
        material: g.material,
        seasons: g.seasons,
        occasions: g.occasions,
        dominantLuminance: g.dominantLuminance,
      }));
    console.log(JSON.stringify({ ok: true, pending, activeCloset }, null, 2));
    return;
  }

  if (cmd === 'style' && positionals[1] === 'answer') {
    const id = positionals[2];
    if (!id || !flags.file) {
      throw new Error('style answer requires <request-id> and --file <outfits.json>');
    }
    const outfits = readJsonFile(flags.file);
    const res = await callApi('style.answer', { id, outfits });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'acquisitions' && positionals[1] === 'list') {
    const res = await callApi('acquisitions.list', {
      status: flags.status ? String(flags.status) : undefined,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'prefs' && positionals[1] === 'get') {
    const res = await callApi('preferences.get');
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'prefs' && positionals[1] === 'set') {
    const key = positionals[2];
    const value = positionals[3];
    if (!key || value === undefined) {
      throw new Error('prefs set requires <key> <value>');
    }
    const res = await callApi('preferences.set', { key, value });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${cmd}. Run with --help for usage.`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
