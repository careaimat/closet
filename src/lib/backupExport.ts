import { fetchRawDriveBytes } from './cloudSync.ts';
import { getCachedImageUrl } from './imageCache.ts';
import type { ClosetState, CloudConfig } from '../types/closet.ts';

// Standard IEEE CRC32 lookup table
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Zero-dependency STORE-mode ZIP builder (ideal for already-compressed WebP cutouts + JSON).
 */
export function buildZipArchive(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const data = file.data;
    const crc = crc32(data);

    // Local file header (30 bytes + filename)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true); // PK\x03\x04
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // STORE (uncompressed)
    lv.setUint16(10, 0, true); // mod time
    lv.setUint16(12, 0x5421, true); // mod date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra length
    lh.set(nameBytes, 30);

    localParts.push(lh, data);

    // Central directory header (46 bytes + filename)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); // PK\x01\x02
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    centralParts.push(ch);
    offset += lh.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // PK\x05\x06
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(eocd, pos);
  return out;
}

async function resolveImageBytes(
  fileId: string | undefined,
  url: string,
  cloudConfig: CloudConfig | null,
): Promise<Uint8Array | null> {
  if (fileId) {
    const cachedUrl = await getCachedImageUrl(fileId);
    if (cachedUrl) {
      const r = await fetch(cachedUrl);
      if (r.ok) return new Uint8Array(await r.arrayBuffer());
    }
    if (cloudConfig) {
      const bytes = await fetchRawDriveBytes(cloudConfig, fileId);
      if (bytes) return bytes;
    }
  }
  if (url && !url.startsWith('blob:')) {
    try {
      const r = await fetch(url);
      if (r.ok) return new Uint8Array(await r.arrayBuffer());
    } catch {
      return null;
    }
  } else if (url && url.startsWith('blob:')) {
    try {
      const r = await fetch(url);
      if (r.ok) return new Uint8Array(await r.arrayBuffer());
    } catch {
      return null;
    }
  }
  return null;
}

export async function exportClosetBackupZip(
  state: ClosetState,
  cloudConfig: CloudConfig | null,
  onProgress?: (label: string) => void,
): Promise<{ filename: string; fileCount: number; missingImages: number }> {
  let missingImages = 0;
  const files: { name: string; data: Uint8Array }[] = [];

  const backupPayload = {
    schemaVersion: 4,
    exportedAt: new Date().toISOString(),
    garments: state.garments.map(({ thumbUrl: _t, fullUrl: _f, ...rest }) => rest),
    outfits: state.outfits,
    wearLogs: state.wearLogs,
    styleRequests: state.styleRequests,
    acquisitions: state.acquisitions,
    preferences: state.preferences,
  };

  files.push({
    name: 'closet-backup.json',
    data: new TextEncoder().encode(JSON.stringify(backupPayload, null, 2)),
  });

  for (let i = 0; i < state.garments.length; i++) {
    const g = state.garments[i];
    onProgress?.(`Packing ${i + 1}/${state.garments.length}`);
    // Placeholder garments bought via Acquire keep their externalImageUrl in JSON only
    if (!g.thumbFileId && !g.fullFileId && g.externalImageUrl) {
      continue;
    }
    const thumbBytes = await resolveImageBytes(g.thumbFileId, g.thumbUrl, cloudConfig);
    // Slugs are not unique ("navy-tee" twice), so the id keeps files from overwriting each other
    const base = `images/${g.slug}--${g.id.slice(-8)}`;
    if (thumbBytes) {
      files.push({ name: `${base}-thumb.webp`, data: thumbBytes });
    } else missingImages++;
    const fullBytes = await resolveImageBytes(g.fullFileId, g.fullUrl, cloudConfig);
    if (fullBytes) {
      files.push({ name: `${base}-full.webp`, data: fullBytes });
    } else missingImages++;
  }

  const zipBytes = buildZipArchive(files);
  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `pjs-closet-backup-${dateStamp}.zip`;
  const blob = new Blob([zipBytes as BlobPart], { type: 'application/zip' });
  const dlUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = dlUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(dlUrl), 10000);

  return { filename, fileCount: files.length, missingImages };
}
