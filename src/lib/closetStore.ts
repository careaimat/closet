import {
  createDemoOutfits,
  createDemoSeed,
  createDemoWearLogs,
} from '../data/demoSeed.ts';
import type {
  ClosetState,
  Garment,
  Outfit,
  StyleRequest,
  WearLogEntry,
} from '../types/closet.ts';

const STORAGE_KEY = 'pjs-closet-store-v1';

export function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function defaultState(): ClosetState {
  return {
    garments: createDemoSeed(),
    outfits: createDemoOutfits(),
    wearLogs: createDemoWearLogs(),
    styleRequests: [],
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

export function logWearState(
  state: ClosetState,
  itemId: string,
  wornAt: string = new Date().toISOString(),
): {
  nextState: ClosetState;
  logEntry: WearLogEntry;
  previous: { wearCount: number; lastWorn: string | null };
} | null {
  const target = state.garments.find((g) => g.id === itemId);
  if (!target) return null;

  const previous = { wearCount: target.wearCount, lastWorn: target.lastWorn };
  const logEntry: WearLogEntry = { id: makeId(), itemId, wornAt };

  const garments = state.garments.map((g) =>
    g.id === itemId
      ? {
          ...g,
          wearCount: g.wearCount + 1,
          lastWorn: wornAt,
          updatedAt: new Date().toISOString(),
        }
      : g,
  );

  return {
    nextState: {
      ...state,
      garments,
      wearLogs: [logEntry, ...state.wearLogs],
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
  previous: { wearCount: number; lastWorn: string | null },
): ClosetState {
  return {
    ...state,
    garments: state.garments.map((g) =>
      g.id === itemId
        ? {
            ...g,
            wearCount: previous.wearCount,
            lastWorn: previous.lastWorn,
            updatedAt: new Date().toISOString(),
          }
        : g,
    ),
    wearLogs: state.wearLogs.filter((l) => l.id !== logId),
    lastSyncedAt: new Date().toISOString(),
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
): { nextState: ClosetState; undo: OutfitWearUndoPayload } | null {
  const outfit = state.outfits.find((o) => o.id === outfitId);
  if (!outfit) return null;

  const memberIds = [...new Set(outfit.itemIds)];
  const garmentMap = new Map(state.garments.map((g) => [g.id, g]));
  const entries: OutfitWearUndoPayload['entries'] = [];
  const newLogs: WearLogEntry[] = [];

  for (const itemId of memberIds) {
    const g = garmentMap.get(itemId);
    if (!g || g.archived) continue;
    const logId = makeId();
    entries.push({
      logId,
      itemId,
      previousWearCount: g.wearCount,
      previousLastWorn: g.lastWorn,
    });
    newLogs.push({ id: logId, itemId, outfitId: outfit.id, wornAt, note: outfit.name });
  }

  const incrementedSet = new Set(entries.map((e) => e.itemId));
  const now = new Date().toISOString();

  return {
    nextState: {
      ...state,
      outfits: state.outfits.map((o) =>
        o.id === outfitId
          ? { ...o, wearCount: o.wearCount + 1, lastWorn: wornAt, updatedAt: now }
          : o,
      ),
      garments: state.garments.map((g) =>
        incrementedSet.has(g.id)
          ? { ...g, wearCount: g.wearCount + 1, lastWorn: wornAt, updatedAt: now }
          : g,
      ),
      wearLogs: [...newLogs, ...state.wearLogs],
      lastSyncedAt: now,
    },
    undo: {
      outfitId,
      previousOutfitWearCount: outfit.wearCount,
      previousOutfitLastWorn: outfit.lastWorn,
      entries,
    },
  };
}

export function undoOutfitWearState(
  state: ClosetState,
  undo: OutfitWearUndoPayload,
): ClosetState {
  const now = new Date().toISOString();
  const prevByItem = new Map(undo.entries.map((e) => [e.itemId, e]));
  const logIds = new Set(undo.entries.map((e) => e.logId));
  return {
    ...state,
    outfits: state.outfits.map((o) =>
      o.id === undo.outfitId
        ? {
            ...o,
            wearCount: undo.previousOutfitWearCount,
            lastWorn: undo.previousOutfitLastWorn,
            updatedAt: now,
          }
        : o,
    ),
    garments: state.garments.map((g) => {
      const prev = prevByItem.get(g.id);
      if (!prev) return g;
      return {
        ...g,
        wearCount: prev.previousWearCount,
        lastWorn: prev.previousLastWorn,
        updatedAt: now,
      };
    }),
    wearLogs: state.wearLogs.filter((l) => !logIds.has(l.id)),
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
