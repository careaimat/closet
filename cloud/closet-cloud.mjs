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

function scoreDuplicate(candidate, existing) {
  const norm = (v) => String(v ?? '').trim().toLowerCase();
  const tokens = (s) =>
    new Set(
      norm(s)
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 3),
    );
  const matches = [];
  for (const item of existing) {
    if (item.archived) continue;
    let score = 0;
    const reasons = [];
    if (norm(item.category) === norm(candidate.category)) {
      score += 20;
      if (norm(item.subcategory) === norm(candidate.subcategory)) {
        score += 25;
        reasons.push(`Same category & section (${item.category} · ${item.subcategory})`);
      }
    }
    const sameColor = candidate.color && norm(item.color) === norm(candidate.color);
    const hasLum = typeof candidate.dominantLuminance === 'number' && Number.isFinite(candidate.dominantLuminance);
    if (sameColor) {
      score += 30;
      reasons.push(`Matching color (${item.color})`);
    } else if (hasLum && Math.abs(Number(item.dominantLuminance) - candidate.dominantLuminance) <= 0.08) {
      score += 22;
      reasons.push(`Close tone (L ${candidate.dominantLuminance.toFixed(2)} vs ${Number(item.dominantLuminance).toFixed(2)})`);
    }
    if (candidate.brand && norm(item.brand) === norm(candidate.brand)) {
      score += 15;
      reasons.push(`Matching brand (${item.brand})`);
    }
    if (candidate.name) {
      const a = tokens(candidate.name);
      const b = tokens(item.name);
      if (a.size && b.size) {
        let shared = 0;
        for (const t of a) if (b.has(t)) shared++;
        if (shared / Math.min(a.size, b.size) >= 0.5) {
          score += 15;
          reasons.push(`Similar title (${item.name})`);
        }
      }
    }
    if (score >= 65) {
      matches.push({
        id: item.id,
        name: item.name,
        brand: item.brand,
        color: item.color,
        score: Math.min(100, score),
        reasons,
      });
    }
  }
  return matches.sort((a, b) => b.score - a.score);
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
  node cloud/closet-cloud.mjs add --meta-file <item.json> --thumb <thumb.webp> --full <full.webp>
  node cloud/closet-cloud.mjs update <id> --meta-file <patch.json>
  node cloud/closet-cloud.mjs wear <id> [--note "..."]
  node cloud/closet-cloud.mjs style pending
  node cloud/closet-cloud.mjs style answer <request-id> --file <outfits.json>
  node cloud/closet-cloud.mjs acquisitions list [--status suggested|saved|dismissed|bought]
  node cloud/closet-cloud.mjs prefs get
  node cloud/closet-cloud.mjs prefs set <key> <value>`);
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
    const matches = scoreDuplicate(candidate, existing);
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
    const item = {
      id: meta.id || crypto.randomUUID(),
      ...meta,
      isDemo: false,
      archived: Boolean(meta.archived),
      wearCount: Number(meta.wearCount || 0),
    };
    const res = await callApi('item.upsert', { item, thumbBase64, fullBase64 });
    console.log(JSON.stringify({ ok: true, item: res.item }, null, 2));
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
    const res = await callApi('wear.log', {
      logId: crypto.randomUUID(),
      itemId: id,
      wornAt: new Date().toISOString(),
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
