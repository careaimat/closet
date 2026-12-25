import assert from 'node:assert/strict';
import { buildZipArchive, crc32 } from '../src/lib/backupExport.ts';
import { enqueuePendingOp } from '../src/lib/cloudSync.ts';
import { logOutfitWearState, undoOutfitWearState } from '../src/lib/closetStore.ts';
import { findLikelyDuplicates } from '../src/lib/duplicates.ts';
import {
  filterGarments,
  isUnwornSixMonths,
  sortGarments,
} from '../src/lib/sorting.ts';
import { generateLocalStyleOutfits } from '../src/lib/styleEngine.ts';
import type {
  ClosetFilters,
  ClosetState,
  Garment,
  Outfit,
  PendingOperation,
} from '../src/types/closet.ts';

const NOW = new Date('2026-12-24T12:00:00Z');

const mk = (overrides: Partial<Garment>): Garment => ({
  id: overrides.id ?? 'g1',
  slug: overrides.slug ?? 'g1',
  name: overrides.name ?? 'Item',
  description: '',
  category: overrides.category ?? 'Tops',
  subcategory: overrides.subcategory ?? 'Knitwear',
  brand: overrides.brand ?? 'Auralee',
  size: 'M',
  color: overrides.color ?? 'Ecru',
  material: 'Cashmere',
  condition: 'Excellent',
  seasons: overrides.seasons ?? ['Winter'],
  occasions: overrides.occasions ?? ['Everyday'],
  notes: '',
  thumbUrl: '',
  fullUrl: '',
  dominantHex: '#DDD',
  dominantLuminance: overrides.dominantLuminance ?? 0.5,
  manualOrder: overrides.manualOrder,
  wearCount: overrides.wearCount ?? 1,
  lastWorn: overrides.lastWorn === undefined ? '2026-12-20' : overrides.lastWorn,
  archived: overrides.archived ?? false,
  isDemo: true,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
});

const baseFilters: ClosetFilters = {
  tab: 'Everything',
  query: '',
  color: '',
  brand: '',
  season: '',
  occasion: '',
  unwornSixMonths: false,
  showArchived: false,
};

// 1. Light-to-dark sorting
const sorted = sortGarments([
  mk({ id: 'dark', dominantLuminance: 0.04 }),
  mk({ id: 'light', dominantLuminance: 0.88 }),
  mk({ id: 'mid', dominantLuminance: 0.35 }),
]);
assert.deepEqual(
  sorted.map((g) => g.id),
  ['light', 'mid', 'dark'],
  'Default sort must be light-to-dark descending luminance',
);

// 2. Manual override respects rank ahead of luminance
const overridden = sortGarments([
  mk({ id: 'a', dominantLuminance: 0.88, manualOrder: 1 }),
  mk({ id: 'b', dominantLuminance: 0.04, manualOrder: 0 }),
]);
assert.deepEqual(
  overridden.map((g) => g.id),
  ['b', 'a'],
  'Manual order must override luminance sorting',
);

// 3. Unworn 6+ months check
assert.equal(isUnwornSixMonths(mk({ lastWorn: '2026-04-01' }), NOW), true);
assert.equal(isUnwornSixMonths(mk({ lastWorn: null }), NOW), true);
assert.equal(isUnwornSixMonths(mk({ lastWorn: '2026-11-15' }), NOW), false);
assert.equal(isUnwornSixMonths(mk({ lastWorn: '2025-01-01', archived: true }), NOW), false);

// 4. Filter active vs archived + tab + unworn
const pool = [
  mk({ id: 'tee', category: 'Tops', color: 'Chalk', brand: 'Sunspel', lastWorn: '2026-12-20' }),
  mk({ id: 'shoe', category: 'Shoes', color: 'Cream', brand: 'Common Projects', lastWorn: '2026-04-29' }),
  mk({ id: 'old', category: 'Bottoms', archived: true, lastWorn: '2025-01-01' }),
];
assert.equal(filterGarments(pool, baseFilters, NOW).length, 2);
assert.equal(filterGarments(pool, { ...baseFilters, showArchived: true }, NOW).length, 1);
assert.equal(filterGarments(pool, { ...baseFilters, unwornSixMonths: true }, NOW)[0].id, 'shoe');
assert.equal(filterGarments(pool, { ...baseFilters, tab: 'Tops', query: 'sunspel' }, NOW)[0].id, 'tee');

// 5. Duplicate detection
const existing = [
  mk({
    id: 'ecru-knit',
    name: 'Ecru Cashmere Crewneck',
    category: 'Tops',
    subcategory: 'Knitwear',
    color: 'Ecru',
    dominantLuminance: 0.61,
    brand: 'Auralee',
  }),
  mk({
    id: 'ink-trousers',
    name: 'Ink Wide-Leg Wool Trousers',
    category: 'Bottoms',
    subcategory: 'Trousers',
    color: 'Ink',
    dominantLuminance: 0.02,
    brand: 'Toteme',
  }),
];
const dupMatches = findLikelyDuplicates(
  { category: 'Tops', subcategory: 'Knitwear', color: 'Ecru', dominantLuminance: 0.62, name: 'Ecru Crewneck' },
  existing,
);
assert.equal(dupMatches.length, 1);
assert.equal(dupMatches[0].item.id, 'ecru-knit');
assert.ok(dupMatches[0].score >= 65);
assert.equal(
  findLikelyDuplicates(
    { category: 'Shoes', subcategory: 'Loafers', color: 'Obsidian', dominantLuminance: 0.01 },
    existing,
  ).length,
  0,
);

// 6. Idempotent pending-op queue deduplication & reorder coalescing
const op1: PendingOperation = {
  id: 'op-1',
  type: 'wear.log',
  payload: { logId: 'l1', itemId: 'ecru-knit', wornAt: '2026-12-25T00:00:00Z' },
  createdAt: '2026-12-25T00:00:00Z',
};
let q = enqueuePendingOp([], op1);
q = enqueuePendingOp(q, op1);
assert.equal(q.length, 1);
q = enqueuePendingOp(q, {
  id: 'r-1',
  type: 'item.reorder',
  payload: { orders: [{ id: 'a', manualOrder: 0 }] },
  createdAt: '2026-12-25T00:00:01Z',
});
q = enqueuePendingOp(q, {
  id: 'r-2',
  type: 'item.reorder',
  payload: { orders: [{ id: 'a', manualOrder: 1 }] },
  createdAt: '2026-12-25T00:00:02Z',
});
assert.equal(q.length, 2);

// 7. Local "Style me" engine returns 3 looks & strictly excludes archived items
const closet: Garment[] = [
  mk({ id: 'coat', category: 'Outerwear', subcategory: 'Coats', color: 'Charcoal', dominantLuminance: 0.02, occasions: ['Dinner', 'Work'] }),
  mk({ id: 'coat2', category: 'Outerwear', subcategory: 'Coats', color: 'Bone', dominantLuminance: 0.59, occasions: ['Dinner', 'Work'] }),
  mk({ id: 'top1', category: 'Tops', subcategory: 'Knitwear', color: 'Slate', dominantLuminance: 0.04, occasions: ['Dinner'] }),
  mk({ id: 'top2', category: 'Tops', subcategory: 'Knitwear', color: 'Ecru', dominantLuminance: 0.61, occasions: ['Everyday', 'Dinner'] }),
  mk({ id: 'bot1', category: 'Bottoms', subcategory: 'Trousers', color: 'Ink', dominantLuminance: 0.02, occasions: ['Dinner'] }),
  mk({ id: 'bot2', category: 'Bottoms', subcategory: 'Trousers', color: 'Taupe', dominantLuminance: 0.23, occasions: ['Dinner', 'Work'] }),
  mk({ id: 'shoe1', category: 'Shoes', subcategory: 'Sneakers', color: 'Obsidian', dominantLuminance: 0.01, occasions: ['Dinner'] }),
  mk({ id: 'arch-top', category: 'Tops', subcategory: 'T-Shirts', color: 'Chalk', archived: true }),
];
const styled = generateLocalStyleOutfits('Dinner tonight, 6°C and light rain', null, closet);
assert.equal(styled.length, 3);
const seenSigs = new Set<string>();
for (const look of styled) {
  assert.ok(!look.itemIds.includes('arch-top'), 'Archived pieces must never be suggested');
  assert.ok(look.reason.length > 12, 'Each suggestion must include a concrete reason');
  assert.ok(!/\b(\w+)\s+\1\b/i.test(look.reason), `No repeated words in reason: ${look.reason}`);
  seenSigs.add([...look.itemIds].sort().join(','));
}
assert.equal(seenSigs.size, 3, 'All 3 style suggestions should differ');

// 8. Outfit wear logging & atomic undo
const demoOutfit: Outfit = {
  id: 'o-1',
  name: 'Evening',
  notes: '',
  itemIds: ['coat', 'top1'],
  canvas: [],
  wearCount: 2,
  lastWorn: '2026-12-10',
  createdAt: '2026-12-01',
  updatedAt: '2026-12-10',
};
const state: ClosetState = {
  garments: closet,
  outfits: [demoOutfit],
  wearLogs: [],
  styleRequests: [],
  outfitTrayIds: [],
  lastSyncedAt: '2026-12-20',
  demoWiped: false,
};
const worn = logOutfitWearState(state, 'o-1', '2026-12-25T10:00:00Z');
assert.ok(worn);
assert.equal(worn!.nextState.outfits[0].wearCount, 3);
assert.equal(worn!.nextState.garments.find((g) => g.id === 'coat')!.wearCount, 2);
assert.equal(worn!.nextState.wearLogs.length, 2);
const reverted = undoOutfitWearState(worn!.nextState, worn!.undo);
assert.equal(reverted.outfits[0].wearCount, 2);
assert.equal(reverted.garments.find((g) => g.id === 'coat')!.wearCount, 1);
assert.equal(reverted.wearLogs.length, 0);

// 9. Zero-dependency ZIP exporter signatures & CRC32
assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
const zip = buildZipArchive([
  { name: 'closet-backup.json', data: new TextEncoder().encode('{"ok":true}') },
]);
const dv = new DataView(zip.buffer);
assert.equal(dv.getUint32(0, true), 0x04034b50, 'ZIP must start with local file header PK\\x03\\x04');
assert.equal(dv.getUint32(zip.length - 22, true), 0x06054b50, 'ZIP must end with EOCD PK\\x05\\x06');

console.log('ALL CHECKS PASSED (9 assertion groups)');
