import { getCachedImageUrl, putCachedImageBase64 } from './imageCache.ts';
import type {
  CloudConfig,
  Garment,
  Outfit,
  PendingOperation,
  StyleRequest,
  WearLogEntry,
  WeatherSnapshot,
} from '../types/closet.ts';

const CLOUD_CONFIG_KEY = 'pjs-closet-cloud-config-v1';
const PENDING_OPS_KEY = 'pjs-closet-pending-ops-v1';
const API_URL_HINT_KEY = 'pjs-closet-api-url-hint-v1';

const BATCH_SIZE = 8;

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
      connectedAt: parsed.connectedAt ?? new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveCloudConfig(config: CloudConfig | null): void {
  try {
    if (!config) {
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
    if (param && param.startsWith('https://')) {
      localStorage.setItem(API_URL_HINT_KEY, param.trim());
      url.searchParams.delete('api');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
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
    connectedAt: new Date().toISOString(),
  };
  saveCloudConfig(cfg);
  return cfg;
}

export async function authenticateTelegram(
  apiUrl: string,
  initData: string,
): Promise<CloudConfig> {
  const cleanUrl = apiUrl.trim();
  const data = await postAppsScript(cleanUrl, {
    action: 'auth.telegram',
    initData,
  });
  if (!data.ok || typeof data.sessionToken !== 'string') {
    throw new Error(data.error || 'Telegram authorization failed');
  }
  const cfg: CloudConfig = {
    apiUrl: cleanUrl,
    sessionToken: data.sessionToken,
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : undefined,
    authMode: 'telegram',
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
  prompt: string,
  weather: WeatherSnapshot | null,
  skipAi = false,
): Promise<StyleRequest> {
  const data = await postAppsScript(config.apiUrl, {
    action: 'style.create',
    sessionToken: config.sessionToken,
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

/**
 * Hydrates cached IndexedDB URLs immediately, then batch-fetches any missing
 * private Drive thumbnails in small chunks so 200+ items load smoothly on phone.
 */
export async function hydrateThumbnails(
  config: CloudConfig,
  items: Garment[],
  onBatch: (updates: Record<string, string>) => void,
): Promise<void> {
  const cachedUpdates: Record<string, string> = {};
  const missing: { itemId: string; fileId: string }[] = [];

  for (const item of items) {
    if (!item.thumbFileId) continue;
    const hit = await getCachedImageUrl(item.thumbFileId);
    if (hit) {
      cachedUpdates[item.id] = hit;
    } else {
      missing.push({ itemId: item.id, fileId: item.thumbFileId });
    }
  }

  if (Object.keys(cachedUpdates).length > 0) {
    onBatch(cachedUpdates);
  }

  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    const chunk = missing.slice(i, i + BATCH_SIZE);
    const data = await postAppsScript(config.apiUrl, {
      action: 'image.batch',
      sessionToken: config.sessionToken,
      fileIds: chunk.map((c) => c.fileId),
    });
    if (!data.ok || !data.images || typeof data.images !== 'object') continue;
    const images = data.images as Record<
      string,
      { mimeType?: string; base64?: string }
    >;
    const updates: Record<string, string> = {};
    for (const entry of chunk) {
      const img = images[entry.fileId];
      if (!img?.base64) continue;
      updates[entry.itemId] = await putCachedImageBase64(
        entry.fileId,
        img.base64,
        img.mimeType || 'image/webp',
      );
    }
    if (Object.keys(updates).length > 0) {
      onBatch(updates);
    }
  }
}

export async function fetchHighResImage(
  config: CloudConfig,
  fileId: string,
): Promise<string | null> {
  if (!fileId) return null;
  const cached = await getCachedImageUrl(fileId);
  if (cached) return cached;

  const data = await postAppsScript(config.apiUrl, {
    action: 'image.get',
    sessionToken: config.sessionToken,
    fileId,
  });
  if (!data.ok || !data.image || typeof data.image !== 'object') return null;
  const img = data.image as { mimeType?: string; base64?: string };
  if (!img.base64) return null;
  return putCachedImageBase64(fileId, img.base64, img.mimeType || 'image/webp');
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

/**
 * Adds an idempotent operation to the offline queue.
 * Coalesces duplicate ops with the same `id` or matching `item.update` target.
 */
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

export function clearPendingOps(): void {
  savePendingOps([]);
}

export async function flushPendingOps(
  config: CloudConfig,
): Promise<{ remaining: PendingOperation[]; flushedCount: number; unauthorized: boolean }> {
  const queue = loadPendingOps();
  if (queue.length === 0) {
    return { remaining: [], flushedCount: 0, unauthorized: false };
  }

  let flushedCount = 0;
  const remaining: PendingOperation[] = [];
  let unauthorized = false;

  for (let i = 0; i < queue.length; i++) {
    const op = queue[i];
    if (unauthorized) {
      remaining.push(op);
      continue;
    }
    try {
      const res = await postAppsScript(config.apiUrl, {
        action: op.type,
        sessionToken: config.sessionToken,
        ...op.payload,
      });
      if (res.ok) {
        flushedCount++;
      } else if (res.code === 'UNAUTHORIZED') {
        unauthorized = true;
        remaining.push(op);
      } else {
        remaining.push(op);
      }
    } catch {
      // Keep this and subsequent ops queued for next reconnect
      remaining.push(op);
      for (let j = i + 1; j < queue.length; j++) {
        remaining.push(queue[j]);
      }
      break;
    }
  }

  savePendingOps(remaining);
  return { remaining, flushedCount, unauthorized };
}
