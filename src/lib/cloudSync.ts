import { normalizePreferences } from './gapEngine.ts';
import { getCachedImageUrl, putCachedImageBase64 } from './imageCache.ts';
import type {
  AcquisitionItem,
  CloudConfig,
  Garment,
  Outfit,
  PendingOperation,
  StyleRequest,
  WardrobePreferences,
  WearLogEntry,
  WeatherSnapshot,
} from '../types/closet.ts';

const CLOUD_CONFIG_KEY = 'pjs-closet-cloud-config-v1';
const PENDING_OPS_KEY = 'pjs-closet-pending-ops-v1';
const API_URL_HINT_KEY = 'pjs-closet-api-url-hint-v1';

const BATCH_SIZE = 8;
const PARALLEL_BATCHES = 3;
const REQUEST_TIMEOUT_MS = 60_000;

let cloudSessionEpoch = 0;

/** Incremented on Disconnect so in-flight syncs and image loads cannot write stale data back. */
export function getCloudSessionEpoch(): number {
  return cloudSessionEpoch;
}

/** Only a deployed Apps Script web app can be a closet backend. */
export function isAppsScriptUrl(value: string): boolean {
  return /^https:\/\/script\.google\.com\/(a\/)?macros\/[\w./-]+\/exec$/.test(value.trim());
}

interface ApiResponse<T = Record<string, unknown>> {
  ok: boolean;
  error?: string;
  code?: string;
  [key: string]: unknown;
  data?: T;
}

export function loadCloudConfig(): CloudConfig | null {
  try {
    const raw = localStorage.getItem(CLOUD_CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CloudConfig>;
    if (!parsed.apiUrl || typeof parsed.apiUrl !== 'string') return null;
    return {
      apiUrl: parsed.apiUrl.trim(),
      sessionToken: parsed.sessionToken,
      expiresAt: parsed.expiresAt,
      authMode: parsed.authMode === 'telegram' ? 'telegram' : 'passphrase',
      styleMode: parsed.styleMode === 'queue' ? 'queue' : 'auto',
      connectedAt: parsed.connectedAt ?? new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveCloudConfig(config: CloudConfig | null): void {
  try {
    if (!config) {
      cloudSessionEpoch++;
      localStorage.removeItem(CLOUD_CONFIG_KEY);
    } else {
      localStorage.setItem(CLOUD_CONFIG_KEY, JSON.stringify(config));
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Reads `?api=<deployment_url>` once on first Telegram/desktop open, saves it to
 * localStorage, and strips it from the address bar so private URLs don't linger.
 */
export function consumeApiUrlFromQuery(): { hint: string | null; fromQuery: boolean } {
  if (typeof window === 'undefined') return { hint: null, fromQuery: false };
  try {
    const url = new URL(window.location.href);
    const param = url.searchParams.get('api');
    if (param) {
      url.searchParams.delete('api');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    }
    // A link may introduce an endpoint, never swap the one this device already uses:
    // otherwise any stranger's link could collect your passphrase.
    if (param && isAppsScriptUrl(param) && !loadCloudConfig()) {
      localStorage.setItem(API_URL_HINT_KEY, param.trim());
      return { hint: param.trim(), fromQuery: true };
    }
    return { hint: localStorage.getItem(API_URL_HINT_KEY), fromQuery: false };
  } catch {
    return { hint: null, fromQuery: false };
  }
}

export function clearApiUrlHint(): void {
  try {
    localStorage.removeItem(API_URL_HINT_KEY);
  } catch {
    // Ignore
  }
}

export function maskApiUrl(apiUrl: string): string {
  try {
    const u = new URL(apiUrl);
    const parts = u.pathname.split('/').filter(Boolean);
    const id = parts.length >= 3 ? parts[2] : parts[parts.length - 1] ?? '';
    const shortId = id.length > 10 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id;
    return `${u.hostname} / ${shortId}`;
  } catch {
    return 'Google Apps Script';
  }
}

async function postAppsScript(
  apiUrl: string,
  payload: Record<string, unknown>,
): Promise<ApiResponse> {
  const res = await fetch(apiUrl.trim(), {
    method: 'POST',
    // text/plain avoids CORS preflight OPTIONS requests on Google Apps Script
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    redirect: 'follow',
    body: JSON.stringify(payload),
    // A stalled mobile connection must not block the sync queue forever
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Cloud request failed (${res.status})`);
  }
  const data = (await res.json()) as ApiResponse;
  return data;
}

export async function unlockWithPassphrase(
  apiUrl: string,
  passphrase: string,
): Promise<CloudConfig> {
  const cleanUrl = apiUrl.trim();
  const data = await postAppsScript(cleanUrl, {
    action: 'auth.unlock',
    passphrase,
  });
  if (!data.ok || typeof data.sessionToken !== 'string') {
    throw new Error(data.error || 'Could not unlock cloud archive');
  }
  const cfg: CloudConfig = {
    apiUrl: cleanUrl,
    sessionToken: data.sessionToken,
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : undefined,
    authMode: 'passphrase',
    styleMode: loadCloudConfig()?.styleMode, // renewing a session must not reset this choice
    connectedAt: new Date().toISOString(),
  };
  saveCloudConfig(cfg);
  return cfg;
}

export async function authenticateTelegram(
  apiUrl: string,
  initData: string,
): Promise<CloudConfig> {
  const epoch = cloudSessionEpoch;
  const cleanUrl = apiUrl.trim();
  const data = await postAppsScript(cleanUrl, {
    action: 'auth.telegram',
    initData,
  });
  if (epoch !== cloudSessionEpoch) {
    throw new Error('Disconnected');
  }
  if (!data.ok || typeof data.sessionToken !== 'string') {
    throw new Error(data.error || 'Telegram authorization failed');
  }
  const cfg: CloudConfig = {
    apiUrl: cleanUrl,
    sessionToken: data.sessionToken,
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : undefined,
    authMode: 'telegram',
    styleMode: loadCloudConfig()?.styleMode, // renewing a session must not reset this choice
    connectedAt: new Date().toISOString(),
  };
  saveCloudConfig(cfg);
  return cfg;
}

export async function fetchBootstrap(config: CloudConfig): Promise<{
  items: Garment[];
  outfits: Outfit[];
  wearLogs: WearLogEntry[];
  styleRequests: StyleRequest[];
  acquisitions: AcquisitionItem[];
  preferences: WardrobePreferences;
  serverTime: string;
}> {
  const data = await postAppsScript(config.apiUrl, {
    action: 'bootstrap',
    sessionToken: config.sessionToken,
  });
  if (!data.ok) {
    const err = new Error(data.error || 'Failed to sync archive');
    if (data.code === 'UNAUTHORIZED') {
      (err as Error & { code?: string }).code = 'UNAUTHORIZED';
    }
    throw err;
  }
  return {
    items: Array.isArray(data.items) ? (data.items as Garment[]) : [],
    outfits: Array.isArray(data.outfits) ? (data.outfits as Outfit[]) : [],
    wearLogs: Array.isArray(data.wearLogs) ? (data.wearLogs as WearLogEntry[]) : [],
    styleRequests: Array.isArray(data.styleRequests)
      ? (data.styleRequests as StyleRequest[])
      : [],
    acquisitions: Array.isArray(data.acquisitions)
      ? (data.acquisitions as AcquisitionItem[])
      : [],
    preferences: normalizePreferences(data.preferences),
    serverTime:
      typeof data.serverTime === 'string' ? data.serverTime : new Date().toISOString(),
  };
}

export async function fetchRawDriveBytes(
  config: CloudConfig,
  fileId: string,
): Promise<Uint8Array | null> {
  if (!fileId) return null;
  try {
    const data = await postAppsScript(config.apiUrl, {
      action: 'image.get',
      sessionToken: config.sessionToken,
      fileId,
    });
    if (!data.ok || !data.image || typeof data.image !== 'object') return null;
    const img = data.image as { base64?: string };
    if (!img.base64) return null;
    const clean = img.base64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export async function createStyleRequestCloud(
  config: CloudConfig,
  id: string,
  prompt: string,
  weather: WeatherSnapshot | null,
  skipAi = false,
): Promise<StyleRequest> {
  const data = await postAppsScript(config.apiUrl, {
    action: 'style.create',
    sessionToken: config.sessionToken,
    id,
    prompt,
    weather,
    skipAi,
  });
  if (!data.ok || !data.request) {
    throw new Error(data.error || 'Could not submit style request');
  }
  return data.request as StyleRequest;
}

export async function fetchStyleRequestsCloud(
  config: CloudConfig,
): Promise<StyleRequest[]> {
  const data = await postAppsScript(config.apiUrl, {
    action: 'style.list',
    sessionToken: config.sessionToken,
  });
  if (!data.ok) {
    throw new Error(data.error || 'Could not load style requests');
  }
  return Array.isArray(data.requests) ? (data.requests as StyleRequest[]) : [];
}

/** Rebuilds image URLs from IndexedDB only. Works with no connection at all. */
export async function hydrateCachedThumbnails(items: Garment[]): Promise<Record<string, string>> {
  const found = await Promise.all(
    items.map(async (g) => [g.id, await getCachedImageUrl(g.thumbFileId ?? '')] as const),
  );
  return Object.fromEntries(found.filter((e): e is [string, string] => Boolean(e[1])));
}

export interface ImageLoadDeps {
  send?: typeof postAppsScript;
  getCached?: typeof getCachedImageUrl;
  putCached?: typeof putCachedImageBase64;
}

/**
 * Hydrates cached IndexedDB URLs immediately, then batch-fetches any missing
 * private Drive thumbnails in small chunks so 200+ items load smoothly on phone.
 */
export async function hydrateThumbnails(
  config: CloudConfig,
  items: Garment[],
  onBatch: (updates: Record<string, string>) => void,
  deps: ImageLoadDeps = {},
): Promise<void> {
  const epoch = cloudSessionEpoch;
  const alive = () => epoch === cloudSessionEpoch;
  const send = deps.send ?? postAppsScript;
  const getCached = deps.getCached ?? getCachedImageUrl;
  const putCached = deps.putCached ?? putCachedImageBase64;

  const found = await Promise.all(
    items.map(async (g) => [g.id, await getCached(g.thumbFileId ?? '')] as const),
  );
  if (!alive()) return;
  const cached = Object.fromEntries(found.filter((e): e is [string, string] => Boolean(e[1])));
  if (Object.keys(cached).length > 0) onBatch(cached);

  const missing = items.flatMap((g) =>
    g.thumbFileId && !cached[g.id] ? [{ itemId: g.id, fileId: g.thumbFileId }] : [],
  );
  const chunks: (typeof missing)[] = [];
  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    chunks.push(missing.slice(i, i + BATCH_SIZE));
  }

  const loadChunk = async (chunk: typeof missing) => {
    if (!alive()) return;
    const data = await send(config.apiUrl, {
      action: 'image.batch',
      sessionToken: config.sessionToken,
      fileIds: chunk.map((c) => c.fileId),
    });
    if (!alive() || !data.ok || !data.images || typeof data.images !== 'object') return;
    const images = data.images as Record<string, { mimeType?: string; base64?: string }>;
    const updates: Record<string, string> = {};
    for (const entry of chunk) {
      if (!alive()) return;
      const img = images[entry.fileId];
      if (!img?.base64) continue;
      updates[entry.itemId] = await putCached(
        entry.fileId,
        img.base64,
        img.mimeType || 'image/webp',
      );
    }
    if (alive() && Object.keys(updates).length > 0) onBatch(updates);
  };

  const worker = async () => {
    for (let chunk = chunks.shift(); chunk; chunk = chunks.shift()) {
      if (!alive()) return;
      // One bad batch leaves a few placeholders; it must not stop the rest
      await loadChunk(chunk).catch(() => undefined);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_BATCHES }, worker));
}

export async function fetchHighResImage(
  config: CloudConfig,
  fileId: string,
  deps: ImageLoadDeps = {},
): Promise<string | null> {
  if (!fileId) return null;
  const epoch = cloudSessionEpoch;
  const alive = () => epoch === cloudSessionEpoch;
  const send = deps.send ?? postAppsScript;
  const getCached = deps.getCached ?? getCachedImageUrl;
  const putCached = deps.putCached ?? putCachedImageBase64;

  const cached = await getCached(fileId);
  if (!alive()) return null;
  if (cached) return cached;

  const data = await send(config.apiUrl, {
    action: 'image.get',
    sessionToken: config.sessionToken,
    fileId,
  });
  if (!alive() || !data.ok || !data.image || typeof data.image !== 'object') return null;
  const img = data.image as { mimeType?: string; base64?: string };
  if (!img.base64) return null;
  return putCached(fileId, img.base64, img.mimeType || 'image/webp');
}

/* ─────────────────────────── Idempotent Pending Queue ─────────────────────────── */

export function loadPendingOps(): PendingOperation[] {
  try {
    const raw = localStorage.getItem(PENDING_OPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PendingOperation[]) : [];
  } catch {
    return [];
  }
}

export function savePendingOps(ops: PendingOperation[]): void {
  try {
    localStorage.setItem(PENDING_OPS_KEY, JSON.stringify(ops));
  } catch {
    // Ignore storage errors
  }
}

/** Adds an operation to the offline queue. Only the latest full reorder is worth sending. */
export function enqueuePendingOp(
  ops: PendingOperation[],
  next: PendingOperation,
): PendingOperation[] {
  if (ops.some((op) => op.id === next.id)) return ops;
  if (next.type === 'item.reorder') {
    return [...ops.filter((op) => op.type !== 'item.reorder'), next];
  }
  return [...ops, next];
}

/** Saves the operation to disk before anything else can run, then returns the queue. */
export function persistPendingOp(op: PendingOperation): PendingOperation[] {
  const next = enqueuePendingOp(loadPendingOps(), op);
  savePendingOps(next);
  return next;
}

export function clearPendingOps(): void {
  savePendingOps([]);
}

let syncChain: Promise<unknown> = Promise.resolve();

/**
 * Runs one sync job at a time, across tabs where the browser supports Web Locks.
 * Two overlapping flushes would send writes twice, out of order, and overwrite each
 * other's view of what is left in the queue.
 */
export function withSyncLock<T>(job: () => Promise<T>): Promise<T> {
  const run = () =>
    typeof navigator !== 'undefined' && navigator.locks
      ? (navigator.locks.request('pjs-closet-sync', job) as Promise<T>)
      : job();
  const result = syncChain.then(run, run);
  syncChain = result.catch(() => undefined);
  return result;
}

export interface FlushResult {
  remaining: PendingOperation[];
  unauthorized: boolean;
  /** Set when the server answered but refused the write (as opposed to being unreachable). */
  rejected: string | null;
}

/**
 * Sends queued writes oldest first and removes each one only after the server confirms it.
 * Stops at the first failure so an Undo can never overtake the wear it undoes.
 * Call inside withSyncLock.
 */
export async function flushPendingOps(
  config: CloudConfig,
  send: typeof postAppsScript = postAppsScript,
): Promise<FlushResult> {
  const epoch = cloudSessionEpoch;
  for (;;) {
    if (epoch !== cloudSessionEpoch) {
      return { remaining: [], unauthorized: false, rejected: null };
    }
    // Re-read each time: more writes may have been queued while the last one was in flight
    const op = loadPendingOps()[0];
    if (!op) return { remaining: [], unauthorized: false, rejected: null };
    let rejected: string | null = null;
    let unauthorized = false;
    try {
      const res = await send(config.apiUrl, {
        action: op.type,
        sessionToken: config.sessionToken,
        ...op.payload,
      });
      if (epoch !== cloudSessionEpoch) {
        return { remaining: [], unauthorized: false, rejected: null };
      }
      if (res.ok) {
        savePendingOps(loadPendingOps().filter((o) => o.id !== op.id));
        continue;
      }
      unauthorized = res.code === 'UNAUTHORIZED';
      rejected = unauthorized ? null : res.error || 'The server refused a change';
    } catch {
      if (epoch !== cloudSessionEpoch) {
        return { remaining: [], unauthorized: false, rejected: null };
      }
      // Unreachable: keep everything queued for the next attempt
    }
    return { remaining: loadPendingOps(), unauthorized, rejected };
  }
}
