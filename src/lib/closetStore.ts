import {
  createDemoOutfits,
  createDemoSeed,
  createDemoWearLogs,
} from '../data/demoSeed.ts';
import { isSafeHttpUrl, normalizePreferences } from './gapEngine.ts';
import { toLocalDateString } from './sorting.ts';
import {
  DEFAULT_PREFERENCES,
  type AcquisitionItem,
  type AcquisitionStatus,
  type ClosetState,
  type Garment,
  type ManualWant,
  type Outfit,
  type PendingOperation,
  type StyleRequest,
  type WardrobePreferences,
  type WearLogEntry,
} from '../types/closet.ts';

const STORAGE_KEY = 'pjs-closet-store-v1';
export const CANVAS_DRAFT_KEY = 'pjs-closet-canvas-draft-v1';
export const CITY_KEY = 'pjs-closet-city-v1';

/** Personal leftovers kept outside the main store. */
export function clearDeviceTraces(): void {
  try {
    sessionStorage.removeItem(CANVAS_DRAFT_KEY);
    localStorage.removeItem(CITY_KEY);
  } catch {
    // Storage blocked: nothing was saved either
  }
}

export function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function defaultState(): ClosetState {
  return {
    garments: createDemoSeed(),
    outfits: createDemoOutfits(),
    wearLogs: createDemoWearLogs(),
    styleRequests: [],
    acquisitions: [],
    preferences: { ...DEFAULT_PREFERENCES, mutedGapKeys: [], manualWants: [] },
    outfitTrayIds: [],
    lastSyncedAt: new Date().toISOString(),
    demoWiped: false,
  };
}

export function loadClosetState(): ClosetState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw) as Partial<ClosetState>;
    if (!Array.isArray(parsed.garments)) return defaultState();

    // blob: URLs die with the page that made them. Drop them; hydrateCachedThumbnails
    // rebuilds them from IndexedDB on startup, with or without a connection.
    parsed.garments = parsed.garments.map((g) =>
      g.thumbUrl?.startsWith('blob:') ? { ...g, thumbUrl: '' } : g,
    );

    // Refresh demo asset luminance/URLs cleanly while preserving user edits
    const freshSeedMap = new Map(createDemoSeed().map((g) => [g.slug, g]));
    const garments = parsed.garments.map((g) => {
      if (g.isDemo && freshSeedMap.has(g.slug)) {
        const fresh = freshSeedMap.get(g.slug)!;
        return {
          ...g,
          thumbUrl: fresh.thumbUrl,
          fullUrl: fresh.fullUrl,
          dominantHex: fresh.dominantHex,
          dominantLuminance: fresh.dominantLuminance,
        };
      }
      return g;
    });

    const demoWiped = Boolean(parsed.demoWiped);
    const hasDemoGarments = garments.some((g) => g.isDemo);
    const outfits = Array.isArray(parsed.outfits)
      ? parsed.outfits
      : !demoWiped && hasDemoGarments
        ? createDemoOutfits()
        : [];
    const wearLogs =
      Array.isArray(parsed.wearLogs) && parsed.wearLogs.length > 0
        ? parsed.wearLogs
        : !demoWiped && hasDemoGarments
          ? createDemoWearLogs()
          : Array.isArray(parsed.wearLogs)
            ? parsed.wearLogs
            : [];

    return {
      garments,
      outfits,
      wearLogs,
      styleRequests: Array.isArray(parsed.styleRequests) ? parsed.styleRequests : [],
      acquisitions: Array.isArray(parsed.acquisitions) ? parsed.acquisitions : [],
      preferences: normalizePreferences(parsed.preferences),
      outfitTrayIds: Array.isArray(parsed.outfitTrayIds) ? parsed.outfitTrayIds : [],
      lastSyncedAt:
        typeof parsed.lastSyncedAt === 'string'
          ? parsed.lastSyncedAt
          : new Date().toISOString(),
      demoWiped,
    };
  } catch {
    return defaultState();
  }
}

export function saveClosetState(state: ClosetState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in restricted browsing contexts
  }
}

export function wearLogDay(entry: WearLogEntry): string {
  return entry.wornOn || (entry.wornAt ? entry.wornAt.slice(0, 10) : '');
}

export function sortWearLogs(logs: WearLogEntry[]): WearLogEntry[] {
  return [...logs].sort(
    (a, b) =>
      wearLogDay(b).localeCompare(wearLogDay(a)) ||
      (b.wornAt ?? '').localeCompare(a.wornAt ?? ''),
  );
}

const logDay = wearLogDay;

/** Latest calendar day among logs, or fallback when none remain. */
function latestWearDay(logs: WearLogEntry[], fallback: string | null): string | null {
  return (
    logs.reduce<string | null>((max, l) => {
      const d = logDay(l);
      return d && (!max || d > max) ? d : max;
    }, null) ?? fallback
  );
}

export function isLoggedOnDay(
  wearLogs: WearLogEntry[],
  itemId: string,
  wornOn: string = toLocalDateString(),
): boolean {
  return wearLogs.some((l) => l.itemId === itemId && logDay(l) === wornOn);
}

/**
 * Derives wearCount = initialWears + logCount and lastWorn = latest wornOn
 * for the specified garments, so counts never drift across devices.
 */
function recomputeGarmentWearStats(
  garments: Garment[],
  wearLogs: WearLogEntry[],
  targetIds: Set<string>,
): Garment[] {
  const now = new Date().toISOString();
  return garments.map((g) => {
    if (!targetIds.has(g.id)) return g;
    const itemLogs = wearLogs.filter((l) => l.itemId === g.id);
    const hasInitial = typeof g.initialWears === 'number';
    const nextCount = hasInitial ? g.initialWears! + itemLogs.length : g.wearCount + 1;
    const latest = latestWearDay(itemLogs, null);
    return {
      ...g,
      wearCount: nextCount,
      // Never backwards: lastWorn may come from before the archive had logs
      lastWorn: latest && (!g.lastWorn || latest > g.lastWorn) ? latest : g.lastWorn,
      updatedAt: now,
    };
  });
}

export function logWearState(
  state: ClosetState,
  itemId: string,
  wornAt: string = new Date().toISOString(),
  logId: string = makeId(),
  wornOn: string = toLocalDateString(),
): {
  nextState: ClosetState;
  logEntry: WearLogEntry;
  previous: { wearCount: number; lastWorn: string | null };
  deduplicated?: boolean;
} | null {
  const target = state.garments.find((g) => g.id === itemId);
  if (!target) return null;

  const previous = { wearCount: target.wearCount, lastWorn: target.lastWorn };
  // Enforce 1 wear per piece per local calendar day
  if (isLoggedOnDay(state.wearLogs, itemId, wornOn) || state.wearLogs.some((l) => l.id === logId)) {
    return {
      nextState: state,
      logEntry: { id: logId, itemId, wornAt, wornOn },
      previous,
      deduplicated: true,
    };
  }

  const logEntry: WearLogEntry = { id: logId, itemId, wornAt, wornOn };
  const wearLogs = [logEntry, ...state.wearLogs];
  const garments = recomputeGarmentWearStats(state.garments, wearLogs, new Set([itemId]));

  return {
    nextState: {
      ...state,
      garments,
      wearLogs,
      lastSyncedAt: new Date().toISOString(),
    },
    logEntry,
    previous,
  };
}

export function undoWearState(
  state: ClosetState,
  itemId: string,
  logId: string,
  previous: { lastWorn: string | null },
): ClosetState {
  if (!state.wearLogs.some((l) => l.id === logId)) return state;
  const wearLogs = state.wearLogs.filter((l) => l.id !== logId);
  const garments = state.garments.map((g) => {
    if (g.id !== itemId) return g;
    const itemLogs = wearLogs.filter((l) => l.itemId === itemId);
    const wearCount =
      typeof g.initialWears === 'number'
        ? g.initialWears + itemLogs.length
        : Math.max(0, g.wearCount - 1);
    return {
      ...g,
      wearCount,
      lastWorn: latestWearDay(itemLogs, previous.lastWorn),
      updatedAt: new Date().toISOString(),
    };
  });
  return {
    ...state,
    garments,
    wearLogs,
    lastSyncedAt: new Date().toISOString(),
  };
}

export function togglePinGarmentState(
  state: ClosetState,
  itemId: string,
): { nextState: ClosetState; nextPinned: boolean } | null {
  const target = state.garments.find((g) => g.id === itemId);
  if (!target) return null;
  const nextPinned = !target.pinned;
  return {
    nextState: updateGarmentState(state, itemId, { pinned: nextPinned }),
    nextPinned,
  };
}

export function updateGarmentState(
  state: ClosetState,
  itemId: string,
  patch: Partial<Omit<Garment, 'id' | 'slug' | 'createdAt'>>,
): ClosetState {
  return {
    ...state,
    garments: state.garments.map((g) =>
      g.id === itemId ? { ...g, ...patch, updatedAt: new Date().toISOString() } : g,
    ),
    lastSyncedAt: new Date().toISOString(),
  };
}

export function toggleArchiveState(
  state: ClosetState,
  itemId: string,
): { nextState: ClosetState; prevArchived: boolean } | null {
  const target = state.garments.find((g) => g.id === itemId);
  if (!target) return null;
  const prevArchived = target.archived;
  return {
    nextState: {
      ...state,
      garments: state.garments.map((g) =>
        g.id === itemId
          ? { ...g, archived: !prevArchived, updatedAt: new Date().toISOString() }
          : g,
      ),
      lastSyncedAt: new Date().toISOString(),
    },
    prevArchived,
  };
}

export function toggleOutfitTrayState(state: ClosetState, itemId: string): ClosetState {
  const exists = state.outfitTrayIds.includes(itemId);
  return {
    ...state,
    outfitTrayIds: exists
      ? state.outfitTrayIds.filter((id) => id !== itemId)
      : [...state.outfitTrayIds, itemId],
    lastSyncedAt: new Date().toISOString(),
  };
}

export function clearOutfitTrayState(state: ClosetState): ClosetState {
  return { ...state, outfitTrayIds: [] };
}

export function upsertOutfitState(state: ClosetState, outfit: Outfit): ClosetState {
  const exists = state.outfits.some((o) => o.id === outfit.id);
  const nextOutfits = exists
    ? state.outfits.map((o) => (o.id === outfit.id ? outfit : o))
    : [outfit, ...state.outfits];
  return {
    ...state,
    outfits: nextOutfits,
    lastSyncedAt: new Date().toISOString(),
  };
}

export function deleteOutfitState(state: ClosetState, outfitId: string): ClosetState {
  return {
    ...state,
    outfits: state.outfits.filter((o) => o.id !== outfitId),
    lastSyncedAt: new Date().toISOString(),
  };
}

export interface OutfitWearUndoPayload {
  outfitId: string;
  previousOutfitWearCount: number;
  previousOutfitLastWorn: string | null;
  entries: {
    logId: string;
    itemId: string;
    previousWearCount: number;
    previousLastWorn: string | null;
  }[];
}

export function logOutfitWearState(
  state: ClosetState,
  outfitId: string,
  wornAt: string = new Date().toISOString(),
  knownEntries?: { logId: string; itemId: string }[],
  wornOn: string = toLocalDateString(),
): { nextState: ClosetState; undo: OutfitWearUndoPayload; skippedCount: number } | null {
  const outfit = state.outfits.find((o) => o.id === outfitId);
  if (!outfit) return null;

  const knownLogIds = new Map(knownEntries?.map((e) => [e.itemId, e.logId]));
  const memberIds = knownEntries ? [...knownLogIds.keys()] : [...new Set(outfit.itemIds)];
  const garmentMap = new Map(state.garments.map((g) => [g.id, g]));
  const entries: OutfitWearUndoPayload['entries'] = [];
  const newLogs: WearLogEntry[] = [];
  let skippedCount = 0;

  for (const itemId of memberIds) {
    const g = garmentMap.get(itemId);
    if (!g || (g.archived && !knownEntries)) continue;
    if (isLoggedOnDay(state.wearLogs, itemId, wornOn)) {
      skippedCount++;
      continue;
    }
    const logId = knownLogIds.get(itemId) ?? makeId();
    entries.push({
      logId,
      itemId,
      previousWearCount: g.wearCount,
      previousLastWorn: g.lastWorn,
    });
    newLogs.push({ id: logId, itemId, outfitId: outfit.id, wornAt, wornOn, note: outfit.name });
  }

  if (entries.length === 0) {
    return {
      nextState: state,
      undo: {
        outfitId,
        previousOutfitWearCount: outfit.wearCount,
        previousOutfitLastWorn: outfit.lastWorn,
        entries: [],
      },
      skippedCount,
    };
  }

  const incrementedSet = new Set(entries.map((e) => e.itemId));
  const now = new Date().toISOString();
  const wearLogs = [...newLogs, ...state.wearLogs];
  const nextGarments = recomputeGarmentWearStats(state.garments, wearLogs, incrementedSet);

  return {
    nextState: {
      ...state,
      outfits: state.outfits.map((o) =>
        o.id === outfitId
          ? {
              ...o,
              // Same rule as the server: one wear per look per day
              wearCount:
                o.wearCount +
                (state.wearLogs.some((l) => l.outfitId === o.id && logDay(l) === wornOn) ? 0 : 1),
              lastWorn: !o.lastWorn || wornOn > o.lastWorn ? wornOn : o.lastWorn,
              updatedAt: now,
            }
          : o,
      ),
      garments: nextGarments,
      wearLogs,
      lastSyncedAt: now,
    },
    undo: {
      outfitId,
      previousOutfitWearCount: outfit.wearCount,
      previousOutfitLastWorn: outfit.lastWorn,
      entries,
    },
    skippedCount,
  };
}

export function undoOutfitWearState(
  state: ClosetState,
  undo: OutfitWearUndoPayload,
): ClosetState {
  const now = new Date().toISOString();
  const logIds = new Set(undo.entries.map((e) => e.logId));
  const removedLogs = state.wearLogs.filter((l) => logIds.has(l.id));
  if (removedLogs.length === 0) return state;
  const removedItems = new Set(removedLogs.map((l) => l.itemId));
  const prevByItem = new Map(undo.entries.map((e) => [e.itemId, e]));
  const wearLogs = state.wearLogs.filter((l) => !logIds.has(l.id));
  return {
    ...state,
    outfits: state.outfits.map((o) =>
      o.id === undo.outfitId
        ? {
            ...o,
            wearCount: Math.max(0, o.wearCount - 1),
            lastWorn: latestWearDay(
              wearLogs.filter((l) => l.outfitId === o.id),
              undo.previousOutfitLastWorn,
            ),
            updatedAt: now,
          }
        : o,
    ),
    garments: state.garments.map((g) => {
      if (!removedItems.has(g.id)) return g;
      const itemLogs = wearLogs.filter((l) => l.itemId === g.id);
      const wearCount =
        typeof g.initialWears === 'number'
          ? g.initialWears + itemLogs.length
          : Math.max(0, g.wearCount - 1);
      return {
        ...g,
        wearCount,
        lastWorn: latestWearDay(itemLogs, prevByItem.get(g.id)?.previousLastWorn ?? null),
        updatedAt: now,
      };
    }),
    wearLogs,
    lastSyncedAt: now,
  };
}

export function upsertStyleRequestState(
  state: ClosetState,
  req: StyleRequest,
): ClosetState {
  const exists = state.styleRequests.some((r) => r.id === req.id);
  const next = exists
    ? state.styleRequests.map((r) => (r.id === req.id ? req : r))
    : [req, ...state.styleRequests];
  return {
    ...state,
    styleRequests: next,
    lastSyncedAt: new Date().toISOString(),
  };
}

export function upsertGarmentState(state: ClosetState, garment: Garment): ClosetState {
  const exists = state.garments.some((g) => g.id === garment.id);
  const nextGarments = exists
    ? state.garments.map((g) => (g.id === garment.id ? garment : g))
    : [garment, ...state.garments];
  return {
    ...state,
    garments: nextGarments,
    lastSyncedAt: new Date().toISOString(),
  };
}

export function deleteGarmentState(state: ClosetState, itemId: string): ClosetState {
  return {
    ...state,
    garments: state.garments.filter((g) => g.id !== itemId),
    outfitTrayIds: state.outfitTrayIds.filter((id) => id !== itemId),
    lastSyncedAt: new Date().toISOString(),
  };
}

export function upsertAcquisitionState(
  state: ClosetState,
  acquisition: AcquisitionItem,
): ClosetState {
  const exists = state.acquisitions.some((a) => a.id === acquisition.id);
  const next = exists
    ? state.acquisitions.map((a) => (a.id === acquisition.id ? acquisition : a))
    : [acquisition, ...state.acquisitions];
  return {
    ...state,
    acquisitions: next,
    lastSyncedAt: new Date().toISOString(),
  };
}

export function updateAcquisitionStatusState(
  state: ClosetState,
  id: string,
  status: AcquisitionStatus,
  boughtItemId?: string | null,
): ClosetState {
  const now = new Date().toISOString();
  return {
    ...state,
    acquisitions: state.acquisitions.map((a) =>
      a.id === id
        ? {
            ...a,
            status,
            boughtItemId: boughtItemId !== undefined ? boughtItemId : a.boughtItemId,
            updatedAt: now,
          }
        : a,
    ),
    lastSyncedAt: now,
  };
}

export function buyAcquisitionState(
  state: ClosetState,
  acqId: string,
  boughtItemId: string = makeId(),
  todayLocal: string = toLocalDateString(),
): {
  nextState: ClosetState;
  placeholder: Garment;
  previousStatus: AcquisitionStatus;
} | null {
  const acq = state.acquisitions.find((a) => a.id === acqId);
  if (!acq) return null;
  const previousStatus = acq.status;
  const now = new Date().toISOString();
  const placeholder: Garment = {
    id: boughtItemId,
    slug: boughtItemId,
    name: acq.name || 'New piece',
    description: acq.qualityNote || 'Purchased via Acquire.',
    category: acq.category,
    subcategory: acq.subcategory || 'Other',
    brand: acq.brand || '',
    size: '',
    color: '',
    material: acq.material || '',
    condition: 'New',
    seasons: ['All-Season'],
    occasions: ['Everyday'],
    notes: `Bought via Acquire (${acq.shopName || 'shop'}). Send real garment photos in chat to replace preview.`,
    thumbUrl: '',
    fullUrl: '',
    externalImageUrl: isSafeHttpUrl(acq.imageUrl) ? acq.imageUrl.trim() : undefined,
    dominantHex: '#8C8882',
    dominantLuminance: 0.25,
    pinned: false,
    initialWears: 0,
    acquiredOn: todayLocal,
    deletedAt: null,
    wearCount: 0,
    lastWorn: null,
    archived: false,
    isDemo: false,
    createdAt: now,
    updatedAt: now,
  };
  const withItem = upsertGarmentState(state, placeholder);
  const nextState = updateAcquisitionStatusState(withItem, acqId, 'bought', boughtItemId);
  return { nextState, placeholder, previousStatus };
}

export function undoBuyAcquisitionState(
  state: ClosetState,
  acqId: string,
  previousStatus: AcquisitionStatus,
  boughtItemId: string,
): ClosetState {
  const withoutItem = deleteGarmentState(state, boughtItemId);
  return updateAcquisitionStatusState(withoutItem, acqId, previousStatus, null);
}

export function updatePreferencesState(
  state: ClosetState,
  preferences: WardrobePreferences,
): ClosetState {
  return {
    ...state,
    preferences,
    lastSyncedAt: new Date().toISOString(),
  };
}

export function toggleMuteGapState(state: ClosetState, gapKey: string): ClosetState {
  const current = state.preferences.mutedGapKeys;
  const mutedGapKeys = current.includes(gapKey)
    ? current.filter((k) => k !== gapKey)
    : [...current, gapKey];
  return updatePreferencesState(state, { ...state.preferences, mutedGapKeys });
}

export function addManualWantState(state: ClosetState, want: ManualWant): ClosetState {
  return updatePreferencesState(state, {
    ...state.preferences,
    manualWants: [want, ...state.preferences.manualWants],
  });
}

export function removeManualWantState(state: ClosetState, wantId: string): ClosetState {
  return updatePreferencesState(state, {
    ...state.preferences,
    manualWants: state.preferences.manualWants.filter((w) => w.id !== wantId),
  });
}

export function reorderInSection(
  state: ClosetState,
  orderedIds: string[],
  itemId: string,
  direction: -1 | 1,
): ClosetState {
  const idx = orderedIds.indexOf(itemId);
  const nextIdx = idx + direction;
  if (idx === -1 || nextIdx < 0 || nextIdx >= orderedIds.length) return state;

  const swapped = [...orderedIds];
  [swapped[idx], swapped[nextIdx]] = [swapped[nextIdx], swapped[idx]];
  const rankMap = new Map(swapped.map((id, i) => [id, i]));

  return {
    ...state,
    garments: state.garments.map((g) =>
      rankMap.has(g.id)
        ? { ...g, manualOrder: rankMap.get(g.id), updatedAt: new Date().toISOString() }
        : g,
    ),
    lastSyncedAt: new Date().toISOString(),
  };
}

export function resetManualOrderState(state: ClosetState, ids?: string[]): ClosetState {
  const idSet = ids ? new Set(ids) : null;
  return {
    ...state,
    garments: state.garments.map((g) => {
      if (idSet && !idSet.has(g.id)) return g;
      const { manualOrder: _removed, ...rest } = g;
      return { ...rest, updatedAt: new Date().toISOString() };
    }),
    lastSyncedAt: new Date().toISOString(),
  };
}

export function wipeDemoState(state: ClosetState): ClosetState {
  const kept = state.garments.filter((g) => !g.isDemo);
  const keptIds = new Set(kept.map((g) => g.id));
  return {
    ...state,
    garments: kept,
    outfits: state.outfits.filter((o) => !o.isDemo),
    wearLogs: state.wearLogs.filter((l) => keptIds.has(l.itemId)),
    outfitTrayIds: state.outfitTrayIds.filter((id) => keptIds.has(id)),
    demoWiped: true,
    lastSyncedAt: new Date().toISOString(),
  };
}

export function restoreDemoState(state: ClosetState): ClosetState {
  const existingSlugs = new Set(state.garments.map((g) => g.slug));
  const missingDemos = createDemoSeed().filter((g) => !existingSlugs.has(g.slug));
  const existingOutfitIds = new Set(state.outfits.map((o) => o.id));
  const missingOutfits = createDemoOutfits().filter((o) => !existingOutfitIds.has(o.id));
  const existingLogIds = new Set(state.wearLogs.map((l) => l.id));
  const missingLogs = createDemoWearLogs().filter((l) => !existingLogIds.has(l.id));
  return {
    ...state,
    garments: [...state.garments, ...missingDemos],
    outfits: [...state.outfits, ...missingOutfits],
    wearLogs: [...state.wearLogs, ...missingLogs],
    demoWiped: false,
    lastSyncedAt: new Date().toISOString(),
  };
}

/**
 * Replays writes that have not reached the server yet on top of a fresh server snapshot,
 * so a sync never makes something you just did disappear. Safe when the server already
 * has an operation but its reply was lost.
 */
export function applyPendingOps(state: ClosetState, ops: PendingOperation[]): ClosetState {
  // Writes queued by an earlier version carry no wornOn; use the day they were made, not today
  const dayOf = (p: { wornAt: string; wornOn?: string }) =>
    p.wornOn ?? toLocalDateString(new Date(p.wornAt));
  return ops.reduce((s, op) => {
    const hasLog = (id: string) => s.wearLogs.some((l) => l.id === id);
    switch (op.type) {
      case 'wear.log': {
        const { logId, itemId, wornAt } = op.payload;
        return hasLog(logId)
          ? s
          : (logWearState(s, itemId, wornAt, logId, dayOf(op.payload))?.nextState ?? s);
      }
      case 'wear.undo':
        return undoWearState(s, op.payload.itemId, op.payload.logId, {
          lastWorn: op.payload.previousLastWorn,
        });
      case 'item.update':
        return updateGarmentState(s, op.payload.itemId, op.payload.patch);
      case 'item.reorder': {
        const rank = new Map(op.payload.orders.map((o) => [o.id, o.manualOrder]));
        return {
          ...s,
          garments: s.garments.map((g) =>
            rank.has(g.id) ? { ...g, manualOrder: rank.get(g.id) ?? undefined } : g,
          ),
        };
      }
      case 'item.delete':
        return { ...s, garments: s.garments.filter((g) => g.id !== op.payload.itemId) };
      case 'outfit.upsert': {
        const { outfit } = op.payload;
        const onServer = s.outfits.find((o) => o.id === outfit.id);
        return upsertOutfitState(
          s,
          onServer
            ? { ...outfit, wearCount: onServer.wearCount, lastWorn: onServer.lastWorn }
            : outfit,
        );
      }
      case 'outfit.delete':
        return deleteOutfitState(s, op.payload.outfitId);
      case 'outfit.wear': {
        const { outfitId, wornAt, entries } = op.payload;
        if (entries.some((e) => hasLog(e.logId))) return s;
        return logOutfitWearState(s, outfitId, wornAt, entries, dayOf(op.payload))?.nextState ?? s;
      }
      case 'outfit.wearUndo':
        return undoOutfitWearState(s, op.payload);
      case 'item.upsert':
        return upsertGarmentState(s, op.payload.item);
      case 'acquisitions.upsert':
        return upsertAcquisitionState(s, op.payload.acquisition);
      case 'acquisitions.updateStatus':
        return updateAcquisitionStatusState(
          s,
          op.payload.id,
          op.payload.status,
          op.payload.boughtItemId,
        );
      case 'preferences.set': {
        const { key, value } = op.payload;
        if (key === 'shopping_profile' && value && typeof value === 'object') {
          return updatePreferencesState(s, normalizePreferences({
            shopping_profile: value,
            muted_gaps: s.preferences.mutedGapKeys,
            manual_wants: s.preferences.manualWants,
          }));
        }
        if (key === 'muted_gaps' && Array.isArray(value)) {
          return updatePreferencesState(s, {
            ...s.preferences,
            mutedGapKeys: value.map((k) => String(k)),
          });
        }
        if (key === 'manual_wants' && Array.isArray(value)) {
          return updatePreferencesState(s, normalizePreferences({
            shopping_profile: s.preferences,
            muted_gaps: s.preferences.mutedGapKeys,
            manual_wants: value,
          }));
        }
        return s;
      }
    }
  }, state);
}
