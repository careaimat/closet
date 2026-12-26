import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AcquireView } from './components/AcquireView.tsx';
import { CategoryTabs } from './components/CategoryTabs.tsx';
import { ConnectCloudModal } from './components/ConnectCloudModal.tsx';
import { FilterBar } from './components/FilterBar.tsx';
import { GarmentGrid } from './components/GarmentGrid.tsx';
import { Header } from './components/Header.tsx';
import { ItemCardModal } from './components/ItemCardModal.tsx';
import { OutfitStudioView } from './components/OutfitStudioView.tsx';
import { StyleMeView } from './components/StyleMeView.tsx';
import { Toast } from './components/Toast.tsx';
import { TodayView } from './components/TodayView.tsx';
import { WearHistoryView } from './components/WearHistoryView.tsx';
import { exportClosetBackupZip } from './lib/backupExport.ts';
import {
  authenticateTelegram,
  clearApiUrlHint,
  clearPendingOps,
  consumeApiUrlFromQuery,
  createStyleRequestCloud,
  fetchBootstrap,
  fetchHighResImage,
  fetchStyleRequestsCloud,
  flushPendingOps,
  getCloudSessionEpoch,
  hydrateCachedThumbnails,
  hydrateThumbnails,
  loadCloudConfig,
  loadPendingOps,
  persistPendingOp,
  saveCloudConfig,
  unlockWithPassphrase,
  withSyncLock,
  type FlushResult,
} from './lib/cloudSync.ts';
import {
  addManualWantState,
  applyPendingOps,
  buyAcquisitionState,
  clearDeviceTraces,
  clearOutfitTrayState,
  defaultState,
  deleteOutfitState,
  isLoggedOnDay,
  loadClosetState,
  logOutfitWearState,
  logWearState,
  makeId,
  removeManualWantState,
  resetManualOrderState,
  restoreDemoState,
  saveClosetState,
  toggleArchiveState,
  toggleMuteGapState,
  toggleOutfitTrayState,
  togglePinGarmentState,
  undoBuyAcquisitionState,
  undoOutfitWearState,
  undoWearState,
  updateAcquisitionStatusState,
  updateGarmentState,
  updatePreferencesState,
  upsertOutfitState,
  upsertStyleRequestState,
  wipeDemoState,
} from './lib/closetStore.ts';
import { preferencesProfilePayload } from './lib/gapEngine.ts';
import { clearImageCache } from './lib/imageCache.ts';
import {
  filterGarments,
  groupBySubcategory,
  isUnwornSixMonths,
  sortGarments,
  toLocalDateString,
  type GarmentSection,
} from './lib/sorting.ts';
import { autoArrangeCanvas, generateLocalStyleOutfits } from './lib/styleEngine.ts';
import {
  getTelegramInitData,
  initTelegram,
  isTelegramContext,
  triggerHaptic,
} from './lib/telegram.ts';
import {
  TABS,
  type AcquisitionItem,
  type AcquisitionStatus,
  type Category,
  type ClosetFilters,
  type ClosetState,
  type CloudConfig,
  type Garment,
  type Outfit,
  type PendingOperation,
  type StyleOutfitSuggestion,
  type StyleRequest,
  type SyncStatus,
  type TabId,
  type ToastAction,
  type ViewLayout,
  type WardrobePreferences,
  type WeatherSnapshot,
  type WorkspaceView,
} from './types/closet.ts';

const EMPTY_FILTERS: ClosetFilters = {
  tab: 'Everything',
  query: '',
  color: '',
  brand: '',
  season: '',
  occasion: '',
  unwornSixMonths: false,
  showArchived: false,
};

export function App() {
  const [state, setReactState] = useState<ClosetState>(() => loadClosetState());
  const stateRef = useRef(state);
  // Updaters here also queue cloud writes and toasts, so each must run exactly once, right
  // away. React's own updater form may defer or repeat them, which used to strand writes.
  const setState = useCallback((update: (prev: ClosetState) => ClosetState) => {
    stateRef.current = update(stateRef.current);
    setReactState(stateRef.current);
  }, []);
  const [activeView, setActiveView] = useState<WorkspaceView>(() => {
    try {
      const url = new URL(window.location.href);
      const v = url.searchParams.get('view');
      if (
        v === 'today' ||
        v === 'outfits' ||
        v === 'style' ||
        v === 'history' ||
        v === 'acquisitions' ||
        v === 'archive'
      ) {
        url.searchParams.delete('view');
        window.history.replaceState({}, '', url.pathname + url.search + url.hash);
        return v;
      }
    } catch {
      // Ignore
    }
    return 'archive';
  });
  const [filters, setFilters] = useState<ClosetFilters>(EMPTY_FILTERS);
  const [layout, setLayout] = useState<ViewLayout>('continuous');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastAction | null>(null);
  const [exportLabel, setExportLabel] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [apiQueryMeta] = useState<{ hint: string | null; fromQuery: boolean }>(() =>
    consumeApiUrlFromQuery(),
  );
  const apiUrlHint = apiQueryMeta.hint;
  const [cloudConfig, setCloudConfig] = useState<CloudConfig | null>(() => loadCloudConfig());
  const [cloudModalOpen, setCloudModalOpen] = useState<boolean>(
    () => apiQueryMeta.fromQuery && !loadCloudConfig() && !isTelegramContext(),
  );
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() =>
    loadCloudConfig() ? 'syncing' : 'local',
  );
  const [syncError, setSyncError] = useState<string | null>(null);
  const [pendingOps, setPendingOps] = useState<PendingOperation[]>(() => loadPendingOps());
  const [highResUrls, setHighResUrls] = useState<Record<string, string>>({});

  useEffect(() => {
    initTelegram();
  }, []);

  useEffect(() => {
    saveClosetState(state);
  }, [state]);

  const showToast = useCallback((next: Omit<ToastAction, 'id'>) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ id: makeId(), ...next });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 5200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const applyThumbs = useCallback(
    (thumbs: Record<string, string>) => {
      setState((prev) => ({
        ...prev,
        garments: prev.garments.map((g) =>
          thumbs[g.id] ? { ...g, thumbUrl: thumbs[g.id] } : g,
        ),
      }));
    },
    [setState],
  );

  /** Shows the outcome of a flush. Returns false when there is no point in going on. */
  const reportFlush = useCallback((res: FlushResult): boolean => {
    setPendingOps(res.remaining);
    if (res.unauthorized) {
      setSyncStatus('error');
      setSyncError('Session expired. Unlock again to resume syncing.');
      return false;
    }
    if (res.remaining.length > 0) {
      setSyncStatus(res.rejected ? 'error' : 'offline');
      setSyncError(res.rejected);
      return !res.rejected;
    }
    setSyncStatus('synced');
    setSyncError(null);
    return true;
  }, []);

  const syncWithCloud = useCallback(
    async (cfg: CloudConfig, mayReauth = true): Promise<void> => {
      const epoch = getCloudSessionEpoch();
      const stale = () => epoch !== getCloudSessionEpoch() || !loadCloudConfig();

      setSyncStatus('syncing');
      setSyncError(null);

      // Inside Telegram an expired session renews itself from initData
      const reauth = async (): Promise<boolean> => {
        const initData = getTelegramInitData();
        if (stale() || !mayReauth || !initData) return false;
        const fresh = await authenticateTelegram(cfg.apiUrl, initData);
        if (stale()) return true;
        setCloudConfig(fresh);
        await syncWithCloud(fresh, false);
        return true;
      };

      try {
        const result = await withSyncLock(async () => {
          if (stale()) return null;
          const flushed = await flushPendingOps(cfg);
          if (stale()) return null;
          return { flushed, data: flushed.unauthorized ? null : await fetchBootstrap(cfg) };
        });
        if (!result || stale()) return;
        if (!result.data) {
          if (!(await reauth()) && !stale()) reportFlush(result.flushed);
          return;
        }

        const { data } = result;
        setState((prev) => {
          const thumbs = new Map(prev.garments.map((g) => [g.thumbFileId, g.thumbUrl]));
          const snapshot: ClosetState = {
            ...prev,
            garments: data.items.map((g) => ({
              ...g,
              thumbUrl: (g.thumbFileId && thumbs.get(g.thumbFileId)) || '',
            })),
            outfits: data.outfits,
            wearLogs: data.wearLogs,
            styleRequests: data.styleRequests,
            acquisitions: data.acquisitions,
            preferences: data.preferences,
            lastSyncedAt: data.serverTime,
          };
          return applyPendingOps(snapshot, loadPendingOps());
        });
        reportFlush({ ...result.flushed, remaining: loadPendingOps() });
        await hydrateThumbnails(cfg, data.items, (updates) => {
          if (!stale()) applyThumbs(updates);
        });
      } catch (err) {
        if (stale()) return;
        const code = (err as Error & { code?: string })?.code;
        try {
          if (code === 'UNAUTHORIZED' && (await reauth())) return;
        } catch {
          // Fall through and show the original error
        }
        if (stale()) return;
        setSyncError(err instanceof Error ? err.message : 'Sync failed');
        setSyncStatus(code === 'UNAUTHORIZED' || navigator.onLine ? 'error' : 'offline');
      }
    },
    [applyThumbs, reportFlush, setState],
  );

  useEffect(() => {
    let cancelled = false;
    const initCloud = async () => {
      const existing = loadCloudConfig();
      const tgInitData = getTelegramInitData();

      if (existing?.sessionToken) {
        const epoch = getCloudSessionEpoch();
        // Cached images first, so the closet is usable before (or without) the network
        void hydrateCachedThumbnails(stateRef.current.garments).then((updates) => {
          if (!cancelled && epoch === getCloudSessionEpoch() && loadCloudConfig()) {
            applyThumbs(updates);
          }
        });
        await syncWithCloud(existing);
        return;
      }

      if (tgInitData && apiUrlHint) {
        setSyncStatus('syncing');
        try {
          const authed = await authenticateTelegram(apiUrlHint, tgInitData);
          if (cancelled) return;
          setCloudConfig(authed);
          await syncWithCloud(authed);
        } catch (err) {
          if (cancelled) return;
          setSyncStatus('error');
          setSyncError(err instanceof Error ? err.message : 'Telegram sign-in failed');
        }
      }
    };
    void initCloud();
    return () => {
      cancelled = true;
    };
  }, [apiUrlHint, applyThumbs, syncWithCloud]);

  // Catch up when the connection returns, or when the app is reopened after a while
  useEffect(() => {
    if (!cloudConfig) return;
    let hiddenAt = 0;
    const onOnline = () => void syncWithCloud(cloudConfig);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
      } else if (loadPendingOps().length > 0 || Date.now() - hiddenAt > 60_000) {
        void syncWithCloud(cloudConfig);
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [cloudConfig, syncWithCloud]);

  useEffect(() => {
    if (!selectedId || !cloudConfig) return;
    const garment = state.garments.find((g) => g.id === selectedId);
    if (!garment?.fullFileId || highResUrls[selectedId]) return;
    let cancelled = false;
    void fetchHighResImage(cloudConfig, garment.fullFileId).then((url) => {
      if (!cancelled && url) {
        setHighResUrls((prev) => ({ ...prev, [selectedId]: url }));
      }
    }).catch(() => undefined); // offline: the thumbnail stays up
    return () => {
      cancelled = true;
    };
  }, [selectedId, cloudConfig, state.garments, highResUrls]);

  const queueCloudOp = useCallback(
    (op: PendingOperation) => {
      if (!cloudConfig) return;
      const epoch = getCloudSessionEpoch();
      setPendingOps(persistPendingOp(op));
      setSyncStatus('syncing');
      void withSyncLock(() => flushPendingOps(cloudConfig)).then((res) => {
        if (epoch !== getCloudSessionEpoch() || !loadCloudConfig()) return;
        if (res.unauthorized) void syncWithCloud(cloudConfig);
        else reportFlush(res);
      });
    },
    [cloudConfig, reportFlush, syncWithCloud],
  );

  const activePool = useMemo(
    () => state.garments.filter((g) => !g.archived),
    [state.garments],
  );
  const archivedCount = useMemo(
    () => state.garments.filter((g) => g.archived).length,
    [state.garments],
  );
  const unwornCount = useMemo(
    () => activePool.filter((g) => isUnwornSixMonths(g)).length,
    [activePool],
  );

  const tabCounts = useMemo(() => {
    const source = filters.showArchived
      ? state.garments.filter((g) => g.archived)
      : activePool;
    const out = {} as Record<TabId, number>;
    for (const tab of TABS) {
      out[tab] =
        tab === 'Everything'
          ? source.length
          : source.filter((g) => g.category === tab).length;
    }
    return out;
  }, [state.garments, activePool, filters.showArchived]);

  const colors = useMemo(
    () => [...new Set(state.garments.map((g) => g.color).filter(Boolean))].sort(),
    [state.garments],
  );
  const brands = useMemo(
    () => [...new Set(state.garments.map((g) => g.brand).filter(Boolean))].sort(),
    [state.garments],
  );

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (filters.color) n++;
    if (filters.brand) n++;
    if (filters.season) n++;
    if (filters.occasion) n++;
    if (filters.unwornSixMonths) n++;
    if (filters.showArchived) n++;
    return n;
  }, [filters]);

  const filteredItems = useMemo(
    () => sortGarments(filterGarments(state.garments, filters), 'luminance'),
    [state.garments, filters],
  );

  const showSectionHeaders = filters.tab !== 'Everything' || layout === 'sectioned';

  const sections: GarmentSection[] = useMemo(() => {
    if (!showSectionHeaders) {
      return [{ key: 'all', title: 'Everything', items: filteredItems }];
    }
    return groupBySubcategory(
      filteredItems,
      filters.tab === 'Everything' ? undefined : filters.tab,
    );
  }, [filteredItems, showSectionHeaders, filters.tab]);

  const flatVisible = useMemo(() => sections.flatMap((s) => s.items), [sections]);

  const selectedGarment = useMemo(() => {
    if (!selectedId) return null;
    return state.garments.find((g) => g.id === selectedId) ?? null;
  }, [selectedId, state.garments]);

  const selectedIndex = useMemo(() => {
    if (!selectedId) return -1;
    return flatVisible.findIndex((g) => g.id === selectedId);
  }, [flatVisible, selectedId]);

  const hasManualOrder = useMemo(
    () => state.garments.some((g) => typeof g.manualOrder === 'number'),
    [state.garments],
  );
  const hasDemoItems = useMemo(
    () => state.garments.some((g) => g.isDemo),
    [state.garments],
  );

  const handleUpdateFilters = useCallback((patch: Partial<ClosetFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleClearFilters = useCallback(() => {
    setFilters((prev) => ({ ...EMPTY_FILTERS, tab: prev.tab }));
  }, []);

  const handleWoreToday = useCallback(
    (item: Garment) => {
      triggerHaptic('light');
      const wornAt = new Date().toISOString();
      const wornOn = toLocalDateString();
      setState((prev) => {
        const res = logWearState(prev, item.id, wornAt, undefined, wornOn);
        if (!res) return prev;
        if (res.deduplicated) {
          showToast({ message: `${item.name} already logged today` });
          return prev;
        }
        queueCloudOp({
          id: makeId(),
          type: 'wear.log',
          payload: { logId: res.logEntry.id, itemId: item.id, wornAt, wornOn },
          createdAt: wornAt,
        });
        showToast({
          message: `Logged wear for ${item.name}`,
          undoLabel: 'Undo',
          onUndo: () => {
            setState((current) =>
              undoWearState(current, item.id, res.logEntry.id, res.previous),
            );
            queueCloudOp({
              id: makeId(),
              type: 'wear.undo',
              payload: {
                logId: res.logEntry.id,
                itemId: item.id,
                previousWearCount: res.previous.wearCount,
                previousLastWorn: res.previous.lastWorn,
              },
              createdAt: new Date().toISOString(),
            });
          },
        });
        return res.nextState;
      });
    },
    [queueCloudOp, showToast],
  );

  const handleToggleOutfitTray = useCallback(
    (item: Garment) => {
      triggerHaptic('light');
      const alreadyIn = state.outfitTrayIds.includes(item.id);
      setState((prev) => toggleOutfitTrayState(prev, item.id));
      showToast({
        message: alreadyIn
          ? `Removed ${item.name} from look`
          : `Staged ${item.name} for an outfit`,
      });
    },
    [state.outfitTrayIds, showToast],
  );

  const handleToggleArchive = useCallback(
    (item: Garment) => {
      triggerHaptic('medium');
      setState((prev) => {
        const res = toggleArchiveState(prev, item.id);
        if (!res) return prev;
        const nowArchived = !res.prevArchived;
        queueCloudOp({
          id: makeId(),
          type: 'item.update',
          payload: { itemId: item.id, patch: { archived: nowArchived } },
          createdAt: new Date().toISOString(),
        });
        showToast({
          message: nowArchived
            ? `Archived ${item.name}`
            : `Restored ${item.name} to closet`,
          undoLabel: 'Undo',
          onUndo: () => {
            setState((current) =>
              updateGarmentState(current, item.id, { archived: res.prevArchived }),
            );
            queueCloudOp({
              id: makeId(),
              type: 'item.update',
              payload: { itemId: item.id, patch: { archived: res.prevArchived } },
              createdAt: new Date().toISOString(),
            });
          },
        });
        return res.nextState;
      });
      if (!item.archived && !filters.showArchived) setSelectedId(null);
      else if (item.archived && filters.showArchived) setSelectedId(null);
    },
    [filters.showArchived, queueCloudOp, showToast],
  );

  const handleSaveEdit = useCallback(
    (itemId: string, patch: Partial<Omit<Garment, 'id' | 'slug' | 'createdAt'>>) => {
      setState((prev) => updateGarmentState(prev, itemId, patch));
      queueCloudOp({
        id: makeId(),
        type: 'item.update',
        payload: { itemId, patch },
        createdAt: new Date().toISOString(),
      });
      showToast({ message: 'Saved changes' });
    },
    [queueCloudOp, showToast],
  );

  const handleTogglePin = useCallback(
    (item: Garment) => {
      triggerHaptic('light');
      setState((prev) => {
        const res = togglePinGarmentState(prev, item.id);
        if (!res) return prev;
        queueCloudOp({
          id: makeId(),
          type: 'item.update',
          payload: { itemId: item.id, patch: { pinned: res.nextPinned } },
          createdAt: new Date().toISOString(),
        });
        showToast({
          message: res.nextPinned ? `Pinned ${item.name} to front` : `Unpinned ${item.name}`,
        });
        return res.nextState;
      });
    },
    [queueCloudOp, showToast],
  );

  const handleResetOrder = useCallback(() => {
    setState((prev) => {
      const next = resetManualOrderState(prev);
      queueCloudOp({
        id: makeId(),
        type: 'item.reorder',
        payload: { orders: next.garments.map((g) => ({ id: g.id, manualOrder: null })) },
        createdAt: new Date().toISOString(),
      });
      return next;
    });
    showToast({ message: 'Sorted automatically light to dark' });
  }, [queueCloudOp, showToast]);

  const handleSaveOutfit = useCallback(
    (outfit: Outfit) => {
      setState((prev) => upsertOutfitState(prev, outfit));
      queueCloudOp({
        id: makeId(),
        type: 'outfit.upsert',
        payload: { outfit },
        createdAt: new Date().toISOString(),
      });
      showToast({ message: `Saved look “${outfit.name}”` });
    },
    [queueCloudOp, showToast],
  );

  const handleDeleteOutfit = useCallback(
    (outfitId: string) => {
      const deleted = state.outfits.find((o) => o.id === outfitId);
      setState((prev) => deleteOutfitState(prev, outfitId));
      queueCloudOp({
        id: makeId(),
        type: 'outfit.delete',
        payload: { outfitId },
        createdAt: new Date().toISOString(),
      });
      if (deleted) {
        showToast({
          message: `Removed “${deleted.name}”`,
          undoLabel: 'Undo',
          onUndo: () => {
            setState((current) => upsertOutfitState(current, deleted));
            queueCloudOp({
              id: makeId(),
              type: 'outfit.upsert',
              payload: { outfit: deleted },
              createdAt: new Date().toISOString(),
            });
          },
        });
      }
    },
    [state.outfits, queueCloudOp, showToast],
  );

  const handleWearOutfit = useCallback(
    (outfit: Outfit) => {
      triggerHaptic('medium');
      const wornAt = new Date().toISOString();
      const wornOn = toLocalDateString();
      setState((prev) => {
        const res = logOutfitWearState(prev, outfit.id, wornAt, undefined, wornOn);
        if (!res) return prev;
        if (res.undo.entries.length === 0) {
          showToast({ message: `“${outfit.name}” is already logged today` });
          return prev;
        }
        queueCloudOp({
          id: makeId(),
          type: 'outfit.wear',
          payload: {
            outfitId: outfit.id,
            wornAt,
            wornOn,
            entries: res.undo.entries.map((e) => ({ logId: e.logId, itemId: e.itemId })),
          },
          createdAt: wornAt,
        });
        showToast({
          message: `Logged look “${outfit.name}” (${res.undo.entries.length} pieces)`,
          undoLabel: 'Undo',
          onUndo: () => {
            setState((current) => undoOutfitWearState(current, res.undo));
            queueCloudOp({
              id: makeId(),
              type: 'outfit.wearUndo',
              payload: res.undo,
              createdAt: new Date().toISOString(),
            });
          },
        });
        return res.nextState;
      });
    },
    [queueCloudOp, showToast],
  );

  const handleStyleSubmit = useCallback(
    async (
      prompt: string,
      weather: WeatherSnapshot | null,
      forceLocal = false,
      skipAi = false,
    ) => {
      if (cloudConfig && !forceLocal) {
        try {
          const effectiveSkipAi = skipAi || cloudConfig.styleMode === 'queue';
          const req = await createStyleRequestCloud(cloudConfig, makeId(), prompt, weather, effectiveSkipAi);
          setState((prev) => upsertStyleRequestState(prev, req));
          showToast({
            message:
              req.status === 'done'
                ? 'Styled 3 looks from your closet'
                : 'Request saved — preparing your looks',
          });
          return;
        } catch (err) {
          showToast({
            message:
              err instanceof Error
                ? `${err.message} — generated local preview`
                : 'Generated local preview',
          });
        }
      }

      const outfits = generateLocalStyleOutfits(prompt, weather, state.garments);
      const now = new Date().toISOString();
      const localReq: StyleRequest = {
        id: makeId(),
        prompt,
        weather,
        status: 'done',
        outfits,
        createdAt: now,
        answeredAt: now,
      };
      setState((prev) => upsertStyleRequestState(prev, localReq));
      showToast({ message: `Styled ${outfits.length} looks from your closet` });
    },
    [cloudConfig, state.garments, showToast],
  );

  const handleRefreshStyleQueue = useCallback(async () => {
    if (!cloudConfig) return;
    try {
      const requests = await fetchStyleRequestsCloud(cloudConfig);
      setState((prev) => ({ ...prev, styleRequests: requests }));
    } catch {
      // Quiet retry on next poll
    }
  }, [cloudConfig]);

  const handleSaveSuggestion = useCallback(
    (suggestion: StyleOutfitSuggestion) => {
      const now = new Date().toISOString();
      const items = suggestion.itemIds
        .map((id) => state.garments.find((g) => g.id === id))
        .filter((g): g is Garment => Boolean(g && !g.archived));
      const outfit: Outfit = {
        id: makeId(),
        name: suggestion.title,
        notes: suggestion.reason,
        itemIds: items.map((g) => g.id),
        canvas: autoArrangeCanvas(items),
        wearCount: 0,
        lastWorn: null,
        isDemo: false,
        createdAt: now,
        updatedAt: now,
      };
      handleSaveOutfit(outfit);
      setActiveView('outfits');
    },
    [state.garments, handleSaveOutfit],
  );

  const handleWearSuggestion = useCallback(
    (suggestion: StyleOutfitSuggestion, wornOn: string = toLocalDateString()) => {
      const now = new Date().toISOString();
      const items = suggestion.itemIds
        .map((id) => state.garments.find((g) => g.id === id))
        .filter((g): g is Garment => Boolean(g && !g.archived));
      const draft: Outfit = {
        id: makeId(),
        name: suggestion.title,
        notes: suggestion.reason,
        itemIds: items.map((g) => g.id),
        canvas: autoArrangeCanvas(items),
        wearCount: 0,
        lastWorn: null,
        isDemo: false,
        createdAt: now,
        updatedAt: now,
      };
      setState((prev) => {
        // The same pieces again are the same look, not another entry in Saved looks
        const key = (ids: string[]) => [...ids].sort().join();
        const existing = prev.outfits.find((o) => key(o.itemIds) === key(draft.itemIds));
        const outfit = existing ?? draft;
        const withOutfit = existing ? prev : upsertOutfitState(prev, outfit);
        const res = logOutfitWearState(withOutfit, outfit.id, now, undefined, wornOn);
        if (!res) return prev;
        if (res.undo.entries.length === 0) {
          showToast({ message: 'These pieces are already logged for that day' });
          return prev;
        }
        if (!existing) {
          queueCloudOp({
            id: makeId(),
            type: 'outfit.upsert',
            payload: { outfit },
            createdAt: now,
          });
        }
        queueCloudOp({
          id: makeId(),
          type: 'outfit.wear',
          payload: {
            outfitId: outfit.id,
            wornAt: now,
            wornOn,
            entries: res.undo.entries.map((e) => ({ logId: e.logId, itemId: e.itemId })),
          },
          createdAt: now,
        });
        showToast({
          message: existing ? `Logged “${outfit.name}”` : `Saved & logged “${outfit.name}”`,
          undoLabel: 'Undo',
          onUndo: () => {
            setState((current) => {
              const undone = undoOutfitWearState(current, res.undo);
              return existing ? undone : deleteOutfitState(undone, outfit.id);
            });
            const at = new Date().toISOString();
            queueCloudOp({
              id: makeId(),
              type: 'outfit.wearUndo',
              payload: res.undo,
              createdAt: at,
            });
            if (!existing) {
              queueCloudOp({
                id: makeId(),
                type: 'outfit.delete',
                payload: { outfitId: outfit.id },
                createdAt: at,
              });
            }
          },
        });
        return res.nextState;
      });
    },
    [state.garments, queueCloudOp, showToast],
  );

  const handleExportBackup = useCallback(async () => {
    setExportLabel('Exporting…');
    try {
      const { filename, fileCount, missingImages } = await exportClosetBackupZip(
        state,
        cloudConfig,
        (msg) => setExportLabel(msg),
      );
      showToast({
        message: missingImages
          ? `Exported, but ${missingImages} images could not be fetched. Try again online.`
          : `Exported ${filename} (${fileCount} files)`,
      });
    } catch (err) {
      showToast({
        message: err instanceof Error ? err.message : 'Backup export failed',
      });
    } finally {
      setExportLabel(null);
    }
  }, [state, cloudConfig, showToast]);

  const handleWipeDemo = useCallback(() => {
    triggerHaptic('medium');
    setSelectedId(null);
    setState((prev) => wipeDemoState(prev));
    showToast({
      message: 'Demo wardrobe cleared',
      undoLabel: 'Restore',
      onUndo: () => {
        setState((current) => restoreDemoState(current));
      },
    });
  }, [showToast]);

  const handleRestoreDemo = useCallback(() => {
    setState((prev) => restoreDemoState(prev));
    showToast({ message: 'Restored demo wardrobe & looks' });
  }, [showToast]);

  const handleSetAcquisitionStatus = useCallback(
    (item: AcquisitionItem, status: AcquisitionStatus) => {
      triggerHaptic('light');
      const prevStatus = item.status;
      setState((prev) => updateAcquisitionStatusState(prev, item.id, status));
      queueCloudOp({
        id: makeId(),
        type: 'acquisitions.updateStatus',
        payload: { id: item.id, status },
        createdAt: new Date().toISOString(),
      });
      if (status === 'dismissed') {
        showToast({
          message: `Dismissed ${item.name}`,
          undoLabel: 'Undo',
          onUndo: () => {
            setState((current) => updateAcquisitionStatusState(current, item.id, prevStatus));
            queueCloudOp({
              id: makeId(),
              type: 'acquisitions.updateStatus',
              payload: { id: item.id, status: prevStatus },
              createdAt: new Date().toISOString(),
            });
          },
        });
      } else if (status === 'saved') {
        showToast({ message: `Saved ${item.name}` });
      }
    },
    [queueCloudOp, showToast],
  );

  const handleBuyAcquisition = useCallback(
    (item: AcquisitionItem) => {
      triggerHaptic('medium');
      const boughtItemId = makeId();
      const todayLocal = toLocalDateString();
      setState((prev) => {
        const res = buyAcquisitionState(prev, item.id, boughtItemId, todayLocal);
        if (!res) return prev;
        const now = new Date().toISOString();
        queueCloudOp({
          id: makeId(),
          type: 'item.upsert',
          payload: { item: res.placeholder },
          createdAt: now,
        });
        queueCloudOp({
          id: makeId(),
          type: 'acquisitions.updateStatus',
          payload: { id: item.id, status: 'bought', boughtItemId },
          createdAt: now,
        });
        showToast({
          message: `Added ${item.name} to Archive`,
          undoLabel: 'Undo',
          onUndo: () => {
            const undoNow = new Date().toISOString();
            setState((current) =>
              undoBuyAcquisitionState(current, item.id, res.previousStatus, boughtItemId),
            );
            queueCloudOp({
              id: makeId(),
              type: 'item.delete',
              payload: { itemId: boughtItemId },
              createdAt: undoNow,
            });
            queueCloudOp({
              id: makeId(),
              type: 'acquisitions.updateStatus',
              payload: { id: item.id, status: res.previousStatus, boughtItemId: null },
              createdAt: undoNow,
            });
          },
        });
        return res.nextState;
      });
    },
    [queueCloudOp, showToast],
  );

  const handleToggleMuteGap = useCallback(
    (gapKey: string) => {
      triggerHaptic('light');
      setState((prev) => {
        const next = toggleMuteGapState(prev, gapKey);
        queueCloudOp({
          id: makeId(),
          type: 'preferences.set',
          payload: { key: 'muted_gaps', value: next.preferences.mutedGapKeys },
          createdAt: new Date().toISOString(),
        });
        return next;
      });
    },
    [queueCloudOp],
  );

  const handleAddManualWant = useCallback(
    (want: { text: string; category?: Category | ''; maxBudget?: number | null }) => {
      triggerHaptic('light');
      const now = new Date().toISOString();
      setState((prev) => {
        const next = addManualWantState(prev, {
          id: makeId(),
          text: want.text,
          category: want.category,
          maxBudget: want.maxBudget,
          createdAt: now,
        });
        queueCloudOp({
          id: makeId(),
          type: 'preferences.set',
          payload: { key: 'manual_wants', value: next.preferences.manualWants },
          createdAt: now,
        });
        return next;
      });
      showToast({ message: `Added “${want.text}” to Looking for` });
    },
    [queueCloudOp, showToast],
  );

  const handleRemoveManualWant = useCallback(
    (wantId: string) => {
      setState((prev) => {
        const next = removeManualWantState(prev, wantId);
        queueCloudOp({
          id: makeId(),
          type: 'preferences.set',
          payload: { key: 'manual_wants', value: next.preferences.manualWants },
          createdAt: new Date().toISOString(),
        });
        return next;
      });
    },
    [queueCloudOp],
  );

  const handleSavePreferences = useCallback(
    (prefs: WardrobePreferences) => {
      setState((prev) => updatePreferencesState(prev, prefs));
      queueCloudOp({
        id: makeId(),
        type: 'preferences.set',
        payload: { key: 'shopping_profile', value: preferencesProfilePayload(prefs) },
        createdAt: new Date().toISOString(),
      });
      showToast({ message: 'Shopping profile saved' });
    },
    [queueCloudOp, showToast],
  );

  const handleOpenArchiveItem = useCallback((itemId: string) => {
    setActiveView('archive');
    setSelectedId(itemId);
  }, []);

  const handleConnectCloud = useCallback(
    async (apiUrl: string, passphrase: string) => {
      const cfg = await unlockWithPassphrase(apiUrl, passphrase);
      setCloudConfig(cfg);
      await syncWithCloud(cfg);
      setCloudModalOpen(false);
      showToast({ message: 'Connected to private Google archive' });
    },
    [showToast, syncWithCloud],
  );

  const handleDisconnectCloud = useCallback(() => {
    const unsent = loadPendingOps().length;
    if (
      unsent > 0 &&
      !window.confirm(`${unsent} change(s) have not reached your Sheet and will be lost. Disconnect?`)
    ) {
      return;
    }
    saveCloudConfig(null);
    clearPendingOps();
    clearApiUrlHint();
    void clearImageCache();
    setCloudConfig(null);
    setPendingOps([]);
    setHighResUrls({});
    setSyncStatus('local');
    setSyncError(null);
    setCloudModalOpen(false);
    setSelectedId(null);
    clearDeviceTraces();
    setState(() => defaultState()); // leave no wardrobe data behind on this device
    showToast({ message: 'Disconnected. Your closet was removed from this device.' });
  }, [showToast]);

  return (
    <div className="closet-shell">
      <Header
        activeView={activeView}
        onSelectView={setActiveView}
        visibleCount={filteredItems.length}
        totalActiveCount={filters.showArchived ? archivedCount : activePool.length}
        query={filters.query}
        onQueryChange={(query) => handleUpdateFilters({ query })}
        filtersOpen={filtersOpen}
        activeFilterCount={activeFilterCount}
        onToggleFilters={() => setFiltersOpen((o) => !o)}
        outfitTrayCount={state.outfitTrayIds.length}
        hasDemoItems={hasDemoItems}
        syncStatus={syncStatus}
        pendingCount={pendingOps.length}
        exportLabel={exportLabel}
        onOpenCloud={() => setCloudModalOpen(true)}
        onExportBackup={() => void handleExportBackup()}
        onWipeDemo={handleWipeDemo}
        onRestoreDemo={handleRestoreDemo}
        searchOpen={searchOpen}
        onSearchOpenChange={setSearchOpen}
      />

      {activeView === 'archive' && (
        <>
          <CategoryTabs
            activeTab={filters.tab}
            counts={tabCounts}
            onSelectTab={(tab) => handleUpdateFilters({ tab })}
            layout={layout}
            onLayoutChange={setLayout}
            hasManualOrder={hasManualOrder}
            onResetOrder={handleResetOrder}
          />

          <FilterBar
            open={filtersOpen}
            filters={filters}
            colors={colors}
            brands={brands}
            unwornCount={unwornCount}
            archivedCount={archivedCount}
            activeFilterCount={activeFilterCount}
            onChange={handleUpdateFilters}
            onClearAll={handleClearFilters}
          />

          <GarmentGrid
            sections={sections}
            showSectionHeaders={showSectionHeaders}
            onSelect={(item) => setSelectedId(item.id)}
            totalGarmentsInStore={state.garments.length}
            hasActiveFilters={activeFilterCount > 0 || Boolean(filters.query)}
            showArchived={filters.showArchived}
            onClearFilters={handleClearFilters}
            onRestoreDemo={handleRestoreDemo}
          />
        </>
      )}

      {activeView === 'today' && (
        <TodayView
          garments={state.garments}
          wearLogs={state.wearLogs}
          onWearLook={(s, wornOn) => handleWearSuggestion(s, wornOn)}
          onSaveLook={handleSaveSuggestion}
          onInspectGarment={(item) => setSelectedId(item.id)}
        />
      )}

      {activeView === 'outfits' && (
        <OutfitStudioView
          garments={state.garments}
          outfits={state.outfits}
          outfitTrayIds={state.outfitTrayIds}
          onClearTray={() => setState((prev) => clearOutfitTrayState(prev))}
          onSaveOutfit={handleSaveOutfit}
          onDeleteOutfit={handleDeleteOutfit}
          onWearOutfit={handleWearOutfit}
          onInspectGarment={(item) => setSelectedId(item.id)}
        />
      )}

      {activeView === 'style' && (
        <StyleMeView
          garments={state.garments}
          requests={state.styleRequests}
          isCloudConnected={Boolean(cloudConfig)}
          onSubmitRequest={handleStyleSubmit}
          onRefreshQueue={handleRefreshStyleQueue}
          onSaveSuggestion={handleSaveSuggestion}
          onWearSuggestion={handleWearSuggestion}
          onInspectGarment={(item) => setSelectedId(item.id)}
        />
      )}

      {activeView === 'history' && (
        <WearHistoryView
          garments={state.garments}
          wearLogs={state.wearLogs}
          onInspectGarment={(item) => setSelectedId(item.id)}
        />
      )}

      {activeView === 'acquisitions' && (
        <AcquireView
          garments={state.garments}
          wearLogs={state.wearLogs}
          acquisitions={state.acquisitions}
          preferences={state.preferences}
          onSetStatus={handleSetAcquisitionStatus}
          onBuy={handleBuyAcquisition}
          onOpenArchiveItem={handleOpenArchiveItem}
          onToggleMuteGap={handleToggleMuteGap}
          onAddManualWant={handleAddManualWant}
          onRemoveManualWant={handleRemoveManualWant}
          onSavePreferences={handleSavePreferences}
        />
      )}

      {selectedGarment && (
        <ItemCardModal
          garment={selectedGarment}
          highResOverrideUrl={highResUrls[selectedGarment.id] ?? null}
          inOutfitTray={state.outfitTrayIds.includes(selectedGarment.id)}
          canPrev={selectedIndex > 0}
          canNext={selectedIndex >= 0 && selectedIndex < flatVisible.length - 1}
          positionInOrder={selectedIndex >= 0 ? selectedIndex : 0}
          totalInOrder={flatVisible.length}
          onPrev={() => {
            if (selectedIndex > 0) setSelectedId(flatVisible[selectedIndex - 1].id);
          }}
          onNext={() => {
            if (selectedIndex >= 0 && selectedIndex < flatVisible.length - 1) {
              setSelectedId(flatVisible[selectedIndex + 1].id);
            }
          }}
          onClose={() => setSelectedId(null)}
          onWoreToday={handleWoreToday}
          onToggleOutfitTray={handleToggleOutfitTray}
          onToggleArchive={handleToggleArchive}
          onSaveEdit={handleSaveEdit}
          onTogglePin={handleTogglePin}
          wornToday={isLoggedOnDay(state.wearLogs, selectedGarment.id, toLocalDateString())}
        />
      )}

      {cloudModalOpen && (
        <ConnectCloudModal
          config={cloudConfig}
          initialApiUrlHint={apiUrlHint}
          syncStatus={syncStatus}
          syncError={syncError}
          pendingCount={pendingOps.length}
          lastSyncedAt={state.lastSyncedAt}
          isTelegram={isTelegramContext()}
          onToggleStyleMode={() => {
            if (!cloudConfig) return;
            const nextCfg: CloudConfig = {
              ...cloudConfig,
              styleMode: cloudConfig.styleMode === 'queue' ? 'auto' : 'queue',
            };
            saveCloudConfig(nextCfg);
            setCloudConfig(nextCfg);
          }}
          onConnect={handleConnectCloud}
          onSyncNow={async () => {
            if (cloudConfig) await syncWithCloud(cloudConfig);
          }}
          onDisconnect={handleDisconnectCloud}
          onClose={() => setCloudModalOpen(false)}
        />
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
export default App;
