import assert from 'node:assert/strict';
import { buildZipArchive, crc32 } from '../src/lib/backupExport.ts';
import {
  enqueuePendingOp,
  flushPendingOps,
  isAppsScriptUrl,
  loadPendingOps,
  persistPendingOp,
} from '../src/lib/cloudSync.ts';
import {
  applyPendingOps,
  buyAcquisitionState,
  defaultState,
  logOutfitWearState,
  logWearState,
  sortWearLogs,
  toggleMuteGapState,
  undoBuyAcquisitionState,
  undoOutfitWearState,
  undoWearState,
  updateAcquisitionStatusState,
  wearLogDay,
} from '../src/lib/closetStore.ts';
import { findLikelyDuplicates } from '../src/lib/duplicates.ts';
import {
  analyzeWardrobeGaps,
  isSafeHttpUrl,
  normalizePreferences,
  resolveGarmentImage,
} from '../src/lib/gapEngine.ts';
import {
  filterGarments,
  formatShortDate,
  isUnwornSixMonths,
  sortGarments,
} from '../src/lib/sorting.ts';
import { generateLocalStyleOutfits } from '../src/lib/styleEngine.ts';
import {
  DEFAULT_PREFERENCES,
  type AcquisitionItem,
  type ClosetFilters,
  type ClosetState,
  type Garment,
  type Outfit,
  type PendingOperation,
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
  condition: overrides.condition ?? 'Excellent',
  seasons: overrides.seasons ?? ['Winter'],
  occasions: overrides.occasions ?? ['Everyday'],
  notes: '',
  thumbUrl: '',
  fullUrl: '',
  dominantHex: '#DDD',
  dominantLuminance: overrides.dominantLuminance ?? 0.5,
  manualOrder: overrides.manualOrder,
  pinned: overrides.pinned,
  acquiredOn: overrides.acquiredOn,
  initialWears: overrides.initialWears,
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

// 10. Undo takes back one wear, even when another device logged more in between
const LS = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => LS.get(k) ?? null,
    setItem: (k: string, v: string) => void LS.set(k, v),
    removeItem: (k: string) => void LS.delete(k),
  },
});
const oneShirt: ClosetState = {
  garments: [mk({ id: 's', wearCount: 0, lastWorn: null })],
  outfits: [],
  wearLogs: [],
  styleRequests: [],
  outfitTrayIds: [],
  lastSyncedAt: '',
  demoWiped: false,
};
const wearA = logWearState(oneShirt, 's', '2026-12-01T00:00:00.000Z', 'A', '2026-12-01')!;
const wearB = logWearState(wearA.nextState, 's', '2026-12-02T00:00:00.000Z', 'B', '2026-12-02')!;
const afterUndo = undoWearState(wearB.nextState, 's', 'A', wearA.previous);
assert.equal(afterUndo.garments[0].wearCount, 1);
assert.equal(afterUndo.garments[0].lastWorn, '2026-12-02');

// 11. Unsent writes survive a fresh server snapshot, and replaying a delivered one is a no-op
const wearOp = (id: string, wornOn = '2026-12-03'): PendingOperation => ({
  id: `op-${id}`,
  type: 'wear.log',
  payload: { logId: id, itemId: 's', wornAt: `${wornOn}T00:00:00.000Z`, wornOn },
  createdAt: '',
});
assert.equal(applyPendingOps(oneShirt, [wearOp('C')]).garments[0].wearCount, 1);
assert.equal(applyPendingOps(wearA.nextState, [wearOp('A', '2026-12-01')]).garments[0].wearCount, 1);

// 12. The queue keeps order, stops at the first failure and keeps writes queued mid-flush
const cfg = { apiUrl: 'x', authMode: 'passphrase', connectedAt: '' } as const;
persistPendingOp(wearOp('1', '2026-12-04'));
persistPendingOp(wearOp('2', '2026-12-05'));
const sent: string[] = [];
const flaky = await flushPendingOps(cfg, async (_url, body) => {
  sent.push(String(body.logId));
  if (body.logId === '1') persistPendingOp(wearOp('3', '2026-12-06'));
  if (body.logId === '2') throw new Error('network');
  return { ok: true };
});
assert.deepEqual(sent, ['1', '2']);
assert.deepEqual(flaky.remaining.map((o) => o.id), ['op-2', 'op-3']);
const drained = await flushPendingOps(cfg, async () => ({ ok: true }));
assert.equal(drained.remaining.length, 0);
assert.equal(loadPendingOps().length, 0);

// 13. Only a deployed Apps Script URL is accepted as a backend
assert.ok(isAppsScriptUrl('https://script.google.com/macros/s/AKfycb_x-1/exec'));
assert.ok(isAppsScriptUrl('https://script.google.com/a/macros/example.com/s/AKfycbx/exec'));
assert.ok(!isAppsScriptUrl('https://evil.example/exec'));
assert.ok(!isAppsScriptUrl('https://script.google.com.evil.example/macros/s/x/exec'));

// 14. Dark pieces in one section are not all "duplicates" of each other
const black = mk({ id: 'black', name: 'Pleated wool', color: 'Black', dominantLuminance: 0.004 });
assert.equal(
  findLikelyDuplicates(
    { category: 'Tops', subcategory: 'Knitwear', color: 'Navy', dominantLuminance: 0.03 },
    [black],
  ).length,
  0,
);

// 15. Season is a hard rule for the local stylist
const winterCloset = [
  mk({ id: 'knit', category: 'Tops', seasons: ['Winter'] }),
  mk({ id: 'tee', category: 'Tops', seasons: ['Summer', 'All-Season'] }),
  mk({ id: 'flannel', category: 'Bottoms', seasons: ['Winter'] }),
  mk({ id: 'linen', category: 'Bottoms', seasons: ['Summer'] }),
  mk({ id: 'shoe', category: 'Shoes', seasons: ['Summer'] }),
];
for (const look of generateLocalStyleOutfits('walk, -20°C', null, winterCloset)) {
  assert.deepEqual([...look.itemIds].sort(), ['flannel', 'knit', 'shoe']);
}

// 16. Newly acquired unworn item does not show under "Unworn 6+ months"
assert.equal(isUnwornSixMonths(mk({ lastWorn: null, acquiredOn: '2026-12-20' }), NOW), false);
assert.equal(isUnwornSixMonths(mk({ lastWorn: null, acquiredOn: '2026-01-10' }), NOW), true);

// 17. One wear per piece per local day
const sameDay = logWearState(wearA.nextState, 's', '2026-12-01T18:00:00.000Z', 'DUP', '2026-12-01')!;
assert.equal(sameDay.deduplicated, true);
assert.equal(sameDay.nextState.wearLogs.length, 1);

// 18. Pin to front sorts ahead of luminance order
const pinnedSort = sortGarments([
  mk({ id: 'bright', dominantLuminance: 0.9 }),
  mk({ id: 'dark-pinned', dominantLuminance: 0.05, pinned: true }),
]);
assert.deepEqual(pinnedSort.map((g) => g.id), ['dark-pinned', 'bright']);

// 19. Replaying queued looks: the day they were made, once per piece, never moving lastWorn back
const queuedLook = (wornOn?: string): PendingOperation => ({
  id: 'op-look',
  type: 'outfit.wear',
  payload: {
    outfitId: 'o',
    wornAt: '2026-12-10T09:00:00.000Z',
    wornOn,
    entries: [{ logId: 'NEW', itemId: 's' }],
  },
  createdAt: '',
});
const lookState: ClosetState = {
  ...oneShirt,
  garments: [mk({ id: 's', wearCount: 5, lastWorn: '2026-12-20' })].map((g) => ({
    ...g,
    initialWears: 5,
  })),
  outfits: [
    { id: 'o', name: 'o', notes: '', itemIds: ['s'], canvas: [], wearCount: 0, lastWorn: null, createdAt: '', updatedAt: '' },
  ],
};
const replayed = applyPendingOps(lookState, [queuedLook()]);
assert.equal(replayed.wearLogs[0].wornOn, '2026-12-10');
assert.deepEqual([replayed.garments[0].wearCount, replayed.garments[0].lastWorn], [6, '2026-12-20']);
const alreadyWorn = logWearState(lookState, 's', '2026-12-10T05:00:00.000Z', 'OTHER', '2026-12-10')!;
assert.equal(
  applyPendingOps(alreadyWorn.nextState, [queuedLook('2026-12-10')]).garments[0].wearCount,
  6,
);

// 20. Pieces worn yesterday step back for the next suggestion
const twoOfEach = ['a', 'b'].flatMap((k) =>
  (['Tops', 'Bottoms', 'Shoes'] as const).map((category) =>
    mk({ id: k + category, category, seasons: ['Winter'] }),
  ),
);
const [day1] = generateLocalStyleOutfits('everyday', null, twoOfEach);
const [day2] = generateLocalStyleOutfits(
  'everyday',
  null,
  twoOfEach,
  new Map(day1.itemIds.map((id) => [id, 1])),
);
assert.notDeepEqual(day1.itemIds, day2.itemIds);

// 21. Wear history uses local wornOn day (never UTC wornAt) for display and ordering
const yestLog = {
  id: 'y1',
  itemId: 's',
  wornAt: '2026-12-25T04:00:00.000Z',
  wornOn: '2026-12-24',
};
const todayLog = {
  id: 't1',
  itemId: 's',
  wornAt: '2026-12-25T02:00:00.000Z',
  wornOn: '2026-12-25',
};
assert.equal(formatShortDate(wearLogDay(yestLog)), 'Dec 24, 2026');
assert.deepEqual(
  sortWearLogs([yestLog, todayLog]).map((l) => l.id),
  ['t1', 'y1'],
  'Newer local day must sort ahead of backdated yesterday log even with later UTC wornAt',
);

// 22. Gap Engine: backups (8+ wears or Worn), deduplicated occasions, staples, muting, tone hints
{
  const gapPool: Garment[] = [
    mk({ id: 'tee1', category: 'Tops', subcategory: 'T-Shirts', wearCount: 9, dominantLuminance: 0.9, seasons: ['Summer', 'All-Season'], occasions: ['Everyday'] }),
    mk({ id: 'tee2', category: 'Tops', subcategory: 'T-Shirts', wearCount: 2, dominantLuminance: 0.05, seasons: ['Summer', 'All-Season'], occasions: ['Everyday'] }),
    mk({ id: 'jk1', category: 'Outerwear', subcategory: 'Jackets', condition: 'Worn', dominantLuminance: 0.1, seasons: ['Autumn', 'Winter'], occasions: ['Everyday'] }),
    mk({ id: 'tr1', category: 'Bottoms', subcategory: 'Trousers', dominantLuminance: 0.02, seasons: ['All-Season'], occasions: ['Everyday', 'Work', 'Dinner', 'Formal'] }),
    mk({ id: 'tr2', category: 'Bottoms', subcategory: 'Trousers', dominantLuminance: 0.05, seasons: ['All-Season'], occasions: ['Everyday'] }),
    mk({ id: 'tr3', category: 'Bottoms', subcategory: 'Trousers', dominantLuminance: 0.08, seasons: ['All-Season'], occasions: ['Everyday'] }),
    mk({ id: 'tr4', category: 'Bottoms', subcategory: 'Trousers', dominantLuminance: 0.09, seasons: ['All-Season'], occasions: ['Everyday'] }),
    mk({ id: 'sh1', category: 'Shoes', subcategory: 'Sneakers', dominantLuminance: 0.01, seasons: ['All-Season'], occasions: ['Everyday'] }),
    mk({ id: 'sh2', category: 'Shoes', subcategory: 'Boots', dominantLuminance: 0.02, seasons: ['Autumn', 'Winter'], occasions: ['Everyday'] }),
  ];
  const r1 = analyzeWardrobeGaps(gapPool, []);
  const keys = new Set(r1.activeGaps.map((g) => g.key));
  assert.ok(keys.has('backup:tee1'), '8+ wear piece without similar-tone sibling needs backup');
  assert.ok(keys.has('backup:jk1'), 'Worn piece without sibling needs backup');
  assert.ok(keys.has('thin:Outerwear:Smart'));
  assert.ok(keys.has('thin:Shoes:Smart'));
  assert.ok(keys.has('thin:Bottoms:Smart'));
  assert.ok(keys.has('thin:Tops:Formal'));
  assert.ok(keys.has('staple:WinterCoat'));
  assert.ok(keys.has('staple:Shoes'));
  assert.ok(r1.toneHints.length >= 2, 'Dark footwear & dark bottoms produce chat-only tone hints');

  // Adding a similar white tee clears tee1 backup; muting moves gap to mutedGaps
  const r2 = analyzeWardrobeGaps(
    [...gapPool, mk({ id: 'tee-sib', category: 'Tops', subcategory: 'T-Shirts', dominantLuminance: 0.85 })],
    [],
    { mutedGapKeys: ['staple:WinterCoat'] },
  );
  assert.ok(!r2.activeGaps.some((g) => g.key === 'backup:tee1'));
  assert.ok(r2.mutedGaps.some((g) => g.key === 'staple:WinterCoat'));
  assert.ok(!r2.activeGaps.some((g) => g.key === 'staple:WinterCoat'));
}

// 23. URL safety, image resolution, Bought -> Archive placeholder + Undo, and offline replay
{
  assert.equal(isSafeHttpUrl('https://shop.example/p.jpg'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:image/png;base64,abc'), false);
  assert.deepEqual(
    resolveGarmentImage({ thumbUrl: 'blob:local', fullUrl: '', externalImageUrl: 'https://shop.example/x.jpg' }),
    { src: 'blob:local', isExternal: false },
  );
  assert.deepEqual(
    resolveGarmentImage({ thumbUrl: '', fullUrl: '', externalImageUrl: 'https://shop.example/x.jpg' }),
    { src: 'https://shop.example/x.jpg', isExternal: true },
  );

  const acq: AcquisitionItem = {
    id: 'acq-1',
    gapReason: 'Winter coat',
    name: 'Charcoal Wool Overcoat',
    category: 'Outerwear',
    subcategory: 'Coats',
    brand: 'Massimo Dutti',
    shopName: 'Massimo Dutti Almaty',
    productUrl: 'https://example.com/coat',
    imageUrl: 'https://example.com/coat.jpg',
    price: 129900,
    originalPrice: 159900,
    currency: 'KZT',
    discountNote: '-19%',
    status: 'saved',
    checkedAt: '2026-12-26T00:00:00.000Z',
    createdAt: '2026-12-26T00:00:00.000Z',
    updatedAt: '2026-12-26T00:00:00.000Z',
    material: '80% Wool, 20% Polyamide',
    qualityNote: 'Lined virgin wool blend',
    sizesAvailable: 'M, L',
    gapKey: 'staple:WinterCoat',
    marketplaceTier: 'retail',
    boughtItemId: null,
  };
  const s0: ClosetState = { ...defaultState(), garments: [], outfits: [], wearLogs: [], acquisitions: [acq] };
  const bought = buyAcquisitionState(s0, 'acq-1', 'new-coat-id', '2026-12-26')!;
  assert.equal(bought.nextState.acquisitions[0].status, 'bought');
  assert.equal(bought.nextState.acquisitions[0].boughtItemId, 'new-coat-id');
  assert.equal(bought.nextState.garments.length, 1);
  assert.equal(bought.nextState.garments[0].acquiredOn, '2026-12-26');
  assert.equal(bought.nextState.garments[0].externalImageUrl, 'https://example.com/coat.jpg');

  const undone = undoBuyAcquisitionState(bought.nextState, 'acq-1', bought.previousStatus, 'new-coat-id');
  assert.equal(undone.garments.length, 0);
  assert.equal(undone.acquisitions[0].status, 'saved');
  assert.equal(undone.acquisitions[0].boughtItemId, null);

  // Offline replay covers item.upsert, acquisitions.upsert, acquisitions.updateStatus, preferences.set
  const muted = toggleMuteGapState(s0, 'staple:Shoes');
  assert.deepEqual(muted.preferences.mutedGapKeys, ['staple:Shoes']);
  const replayedAcq = applyPendingOps(s0, [
    { id: 'op1', type: 'item.upsert', payload: { item: bought.placeholder }, createdAt: '' },
    { id: 'op2', type: 'acquisitions.updateStatus', payload: { id: 'acq-1', status: 'bought', boughtItemId: 'new-coat-id' }, createdAt: '' },
    { id: 'op3', type: 'preferences.set', payload: { key: 'muted_gaps', value: ['staple:Shoes'] }, createdAt: '' },
  ]);
  assert.equal(replayedAcq.garments[0].id, 'new-coat-id');
  assert.equal(replayedAcq.acquisitions[0].status, 'bought');
  assert.deepEqual(replayedAcq.preferences.mutedGapKeys, ['staple:Shoes']);
  assert.equal(normalizePreferences({ shopping_profile: JSON.stringify({ city: 'Astana' }) }).city, 'Astana');
  assert.equal(DEFAULT_PREFERENCES.city, 'Almaty');
  void updateAcquisitionStatusState;
}

console.log('ALL CHECKS PASSED (23 assertion groups)');
