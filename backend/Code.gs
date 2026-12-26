/**
 * PJ's Closet — Private Google Apps Script Backend
 *
 * Backs:
 *  - GitHub Pages desktop web app (passphrase -> HMAC session token)
 *  - Telegram Mini App mobile app (verified initData HMAC-SHA256)
 *  - Local Antigravity CLI `cloud/closet-cloud.mjs` (API_TOKEN bearer)
 *
 * Storage:
 *  - Active Google Sheet with 6 auto-bootstrapped tabs:
 *    Items, Outfits, WearLogs, StyleRequests, Acquisitions, Preferences
 *  - Private Google Drive folder ("PJ's Closet Images") for WebP cutouts
 *    (files stay strictly private; served via authenticated image.get / image.batch)
 *
 * Script Properties required (Project Settings -> Script Properties):
 *  - APP_PASSPHRASE            (required for desktop unlock)
 *  - API_TOKEN                 (required for local Antigravity CLI)
 *  - TELEGRAM_BOT_TOKEN        (optional, for Telegram Mini App auth)
 *  - ALLOWED_TELEGRAM_USER_ID  (optional, numeric Telegram user ID)
 *  - SESSION_SECRET            (auto-generated on first setup if omitted)
 *  - DRIVE_FOLDER_ID           (auto-created on first setup if omitted)
 *  - AI_PROVIDER / AI_API_KEY  (optional Phase 3 hook; unused in $0 queue mode)
 */

const SHEET_SCHEMAS = {
  Items: [
    'id',
    'slug',
    'name',
    'description',
    'category',
    'subcategory',
    'brand',
    'size',
    'color',
    'material',
    'condition',
    'seasons_json',
    'occasions_json',
    'notes',
    'thumb_file_id',
    'full_file_id',
    'dominant_hex',
    'dominant_luminance',
    'manual_order',
    'wear_count',
    'last_worn',
    'archived',
    'is_demo',
    'created_at',
    'updated_at',
    // Added in v3. Rows are read and written by position, so new columns go LAST:
    // anywhere else, every existing Sheet would be read shifted.
    'original_file_id',
    'pinned',
    'initial_wears',
    'acquired_on',
    'deleted_at',
    // Added in v4 (append-only so existing rows never shift)
    'external_image_url',
  ],
  Outfits: [
    'id',
    'name',
    'notes',
    'items_json',
    'canvas_json',
    'wear_count',
    'last_worn',
    'created_at',
    'updated_at',
  ],
  WearLogs: ['id', 'item_id', 'outfit_id', 'worn_at', 'note', 'worn_on'],
  StyleRequests: [
    'id',
    'prompt',
    'weather_json',
    'status',
    'outfits_json',
    'created_at',
    'answered_at',
  ],
  Acquisitions: [
    'id',
    'gap_reason',
    'name',
    'category',
    'subcategory',
    'brand',
    'shop_name',
    'product_url',
    'image_url',
    'price',
    'original_price',
    'currency',
    'discount_note',
    'status',
    'checked_at',
    'created_at',
    'updated_at',
    // Added in v4 (append-only so existing rows never shift)
    'material',
    'quality_note',
    'sizes_available',
    'gap_key',
    'marketplace_tier',
    'bought_item_id',
  ],
  Preferences: ['key', 'value', 'updated_at'],
};

const NON_TEXT_COLUMNS = [
  'dominant_luminance',
  'manual_order',
  'pinned',
  'initial_wears',
  'wear_count',
  'archived',
  'is_demo',
  'price',
  'original_price',
];

const SCHEMA_VERSION = '4';
const MAX_WEEKLY_BACKUPS = 8;
const BACKUP_PREFIX = "PJ's Closet Backup ";

const SESSION_TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days
const MAX_BATCH_IMAGES = 12;
const MAX_UNLOCK_FAILURES = 10;

/**
 * Run once manually from the Apps Script editor to bootstrap all 6 Sheet tabs,
 * the private Drive folder, and the session signing secret.
 */
function setupCloset() {
  upgradeSchema_(true);
  const folder = getImageFolder_();
  getSessionSecret_();
  const props = PropertiesService.getScriptProperties();
  Logger.log('PJ\'s Closet setup complete.');
  Logger.log('Drive folder ID: ' + folder.getId());
  Logger.log('APP_PASSPHRASE configured: ' + Boolean(props.getProperty('APP_PASSPHRASE')));
  Logger.log('API_TOKEN configured: ' + Boolean(props.getProperty('API_TOKEN')));
  Logger.log(
    'TELEGRAM_BOT_TOKEN configured: ' + Boolean(props.getProperty('TELEGRAM_BOT_TOKEN')),
  );
  Logger.log(
    'ALLOWED_TELEGRAM_USER_ID configured: ' +
      Boolean(props.getProperty('ALLOWED_TELEGRAM_USER_ID')),
  );
}

function doGet() {
  return jsonOut_({
    ok: true,
    service: 'pjs-closet',
    version: '3.0.0',
    timestamp: new Date().toISOString(),
  });
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) || '{}';
    const body = JSON.parse(raw);
    const action = String(body.action || '').trim();

    if (!action) {
      return jsonOut_({ ok: false, error: 'Missing action' });
    }

    // Unauthenticated entrypoints (exchange credentials for signed session token)
    if (action === 'auth.unlock') {
      return handleUnlock_(body);
    }
    if (action === 'auth.telegram') {
      return handleTelegramAuth_(body);
    }

    // All other endpoints require valid auth
    const auth = verifyAuth_(body);
    if (!auth.ok) {
      return jsonOut_({ ok: false, error: auth.error || 'Unauthorized', code: 'UNAUTHORIZED' });
    }

    upgradeSchema_(false);

    switch (action) {
      case 'ping':
        return jsonOut_({
          ok: true,
          authMode: auth.mode,
          serverTime: new Date().toISOString(),
        });

      case 'bootstrap':
        return jsonOut_(handleBootstrap_());

      case 'image.get':
        return jsonOut_(handleImageGet_(body));

      case 'image.batch':
        return jsonOut_(handleImageBatch_(body));

      case 'item.upsert':
        return jsonOut_(handleItemUpsert_(body));

      case 'item.update':
        return jsonOut_(handleItemUpdate_(body));

      case 'item.reorder':
        return jsonOut_(handleItemReorder_(body));

      case 'item.delete':
        return jsonOut_(handleItemDelete_(body));

      case 'wear.log':
        return jsonOut_(handleWearLog_(body));

      case 'wear.import':
        return jsonOut_(handleWearImport_(body));

      case 'wear.undo':
        return jsonOut_(handleWearUndo_(body));

      case 'outfit.upsert':
        return jsonOut_(handleOutfitUpsert_(body));

      case 'outfit.delete':
        return jsonOut_(handleOutfitDelete_(body));

      case 'outfit.wear':
        return jsonOut_(handleOutfitWear_(body));

      case 'outfit.wearUndo':
        return jsonOut_(handleOutfitWearUndo_(body));

      case 'style.create':
        return jsonOut_(handleStyleCreate_(body));

      case 'style.list':
        return jsonOut_(handleStyleList_());

      case 'style.answer':
        return jsonOut_(handleStyleAnswer_(body));

      case 'acquisitions.list':
        return jsonOut_(handleAcquisitionsList_(body));

      case 'acquisitions.upsert':
        return jsonOut_(handleAcquisitionsUpsert_(body));

      case 'acquisitions.updateStatus':
        return jsonOut_(handleAcquisitionsUpdateStatus_(body));

      case 'acquisitions.delete':
        return jsonOut_(handleAcquisitionsDelete_(body));

      case 'preferences.get':
        return jsonOut_({ ok: true, preferences: readPreferences_() });

      case 'preferences.set':
        return jsonOut_(handlePreferencesSet_(body));

      default:
        return jsonOut_({ ok: false, error: 'Unknown action: ' + action });
    }
  } catch (err) {
    return jsonOut_({
      ok: false,
      error: err && err.message ? String(err.message) : String(err),
    });
  }
}

/* ─────────────────────────── Auth ─────────────────────────── */

function handleUnlock_(body) {
  const props = PropertiesService.getScriptProperties();
  const expected = props.getProperty('APP_PASSPHRASE') || '';
  if (!expected) {
    return jsonOut_({
      ok: false,
      error: 'APP_PASSPHRASE is not configured in Apps Script properties',
    });
  }
  // This URL is reachable by anyone, so cap guesses across all callers.
  const cache = CacheService.getScriptCache();
  const failures = Number(cache.get('unlock_failures') || 0);
  if (failures >= MAX_UNLOCK_FAILURES) {
    return jsonOut_({ ok: false, error: 'Too many attempts. Try again in 15 minutes.' });
  }
  const provided = String(body.passphrase || '');
  if (!timingSafeEqual_(provided, expected)) {
    cache.put('unlock_failures', String(failures + 1), 15 * 60);
    Utilities.sleep(350);
    return jsonOut_({ ok: false, error: 'Invalid passphrase', code: 'UNAUTHORIZED' });
  }
  const session = mintSessionToken_('passphrase');
  return jsonOut_({
    ok: true,
    sessionToken: session.token,
    expiresAt: session.expiresAt,
    authMode: 'passphrase',
  });
}

function handleTelegramAuth_(body) {
  const check = verifyTelegramInitData_(String(body.initData || ''));
  if (!check.ok) {
    return jsonOut_({ ok: false, error: check.error, code: 'UNAUTHORIZED' });
  }
  const session = mintSessionToken_('telegram:' + check.userId);
  return jsonOut_({
    ok: true,
    sessionToken: session.token,
    expiresAt: session.expiresAt,
    authMode: 'telegram',
    userId: check.userId,
  });
}

function verifyAuth_(body) {
  const props = PropertiesService.getScriptProperties();

  // 1. CLI bearer API token
  const apiToken = String(body.apiToken || '');
  const expectedApiToken = props.getProperty('API_TOKEN') || '';
  if (apiToken && expectedApiToken && timingSafeEqual_(apiToken, expectedApiToken)) {
    return { ok: true, mode: 'cli' };
  }

  // 2. Signed session token (desktop or Telegram)
  const sessionToken = String(body.sessionToken || '');
  if (sessionToken) {
    const verified = verifySessionToken_(sessionToken);
    if (verified.ok) return { ok: true, mode: verified.subject };
  }

  // 3. Direct Telegram initData fallback
  const initData = String(body.initData || '');
  if (initData) {
    const tg = verifyTelegramInitData_(initData);
    if (tg.ok) return { ok: true, mode: 'telegram' };
  }

  return { ok: false, error: 'Authentication required' };
}

function getSessionSecret_() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('SESSION_SECRET');
  if (!secret) {
    secret = Utilities.getUuid() + '-' + Utilities.getUuid();
    props.setProperty('SESSION_SECRET', secret);
  }
  return secret;
}

function mintSessionToken_(subject) {
  const expSec = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const payload = subject + '.' + expSec;
  const payloadB64 = Utilities.base64EncodeWebSafe(payload);
  const sigBytes = Utilities.computeHmacSha256Signature(payloadB64, getSessionSecret_());
  const sigB64 = Utilities.base64EncodeWebSafe(sigBytes);
  return {
    token: payloadB64 + '.' + sigB64,
    expiresAt: new Date(expSec * 1000).toISOString(),
  };
}

function verifySessionToken_(token) {
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false };
  const payloadB64 = parts[0];
  const sigB64 = parts[1];
  const expectedSigBytes = Utilities.computeHmacSha256Signature(
    payloadB64,
    getSessionSecret_(),
  );
  const expectedSigB64 = Utilities.base64EncodeWebSafe(expectedSigBytes);
  if (!timingSafeEqual_(sigB64, expectedSigB64)) return { ok: false };
  const payload = Utilities.newBlob(
    Utilities.base64DecodeWebSafe(payloadB64),
  ).getDataAsString();
  const dotIdx = payload.lastIndexOf('.');
  if (dotIdx === -1) return { ok: false };
  const subject = payload.slice(0, dotIdx);
  const expSec = Number(payload.slice(dotIdx + 1));
  if (!Number.isFinite(expSec) || expSec < Math.floor(Date.now() / 1000)) {
    return { ok: false };
  }
  return { ok: true, subject: subject };
}

function verifyTelegramInitData_(initData) {
  const props = PropertiesService.getScriptProperties();
  const botToken = props.getProperty('TELEGRAM_BOT_TOKEN') || '';
  const allowedUserId = String(props.getProperty('ALLOWED_TELEGRAM_USER_ID') || '').trim();
  if (!botToken || !allowedUserId) {
    return { ok: false, error: 'Telegram auth is not configured' };
  }
  if (!initData) return { ok: false, error: 'Missing initData' };

  const pairs = initData.split('&');
  const map = {};
  let receivedHash = '';
  for (let i = 0; i < pairs.length; i++) {
    const eq = pairs[i].indexOf('=');
    if (eq === -1) continue;
    const k = decodeURIComponent(pairs[i].slice(0, eq));
    const v = decodeURIComponent(pairs[i].slice(eq + 1));
    if (k === 'hash') {
      receivedHash = v;
    } else {
      map[k] = v;
    }
  }
  if (!receivedHash) return { ok: false, error: 'Missing Telegram hash' };

  const keys = Object.keys(map).sort();
  const dataCheckString = keys.map(function (k) { return k + '=' + map[k]; }).join('\n');

  const secretKey = Utilities.computeHmacSha256Signature(botToken, 'WebAppData');
  const computedBytes = Utilities.computeHmacSha256Signature(
    Utilities.newBlob(dataCheckString).getBytes(),
    secretKey,
  );
  const computedHex = bytesToHex_(computedBytes);
  if (!timingSafeEqual_(computedHex, receivedHash.toLowerCase())) {
    return { ok: false, error: 'Invalid Telegram signature' };
  }

  const authDate = Number(map.auth_date || 0);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!authDate || Math.abs(nowSec - authDate) > 86400) {
    return { ok: false, error: 'Telegram auth_date expired' };
  }

  let userObj = null;
  try {
    userObj = JSON.parse(map.user || '{}');
  } catch (e) {
    return { ok: false, error: 'Malformed Telegram user payload' };
  }
  const userId = String(userObj.id || '');
  if (!userId || userId !== allowedUserId) {
    return { ok: false, error: 'Telegram user not authorized' };
  }
  return { ok: true, userId: userId };
}

function timingSafeEqual_(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function bytesToHex_(bytes) {
  return bytes
    .map(function (b) {
      const v = b < 0 ? b + 256 : b;
      return ('0' + v.toString(16)).slice(-2);
    })
    .join('');
}

/* ─────────────────────────── Bootstrap & Images ─────────────────────────── */

function handleBootstrap_() {
  const items = readTable_('Items')
    .filter(function (r) { return !r.deleted_at; })
    .map(rowToGarment_);
  const outfits = readTable_('Outfits').map(rowToOutfit_);
  const wearLogs = readTable_('WearLogs').map(function (r) {
    const wornAt = isoText_(r.worn_at);
    return {
      id: String(r.id || ''),
      itemId: String(r.item_id || ''),
      outfitId: r.outfit_id ? String(r.outfit_id) : undefined,
      wornAt: wornAt,
      wornOn: String(r.worn_on || localDay_(wornAt)),
      note: r.note ? String(r.note) : undefined,
    };
  });
  const styleRequests = readTable_('StyleRequests')
    .map(rowToStyleRequest_)
    .sort(function (a, b) { return b.createdAt.localeCompare(a.createdAt); })
    .slice(0, 20);
  const acquisitions = readTable_('Acquisitions').map(rowToAcquisition_);
  const acquisitionsCount = acquisitions.length;

  return {
    ok: true,
    items: items,
    outfits: outfits,
    wearLogs: wearLogs,
    styleRequests: styleRequests,
    acquisitions: acquisitions,
    outfitsCount: outfits.length,
    acquisitionsCount: acquisitionsCount,
    preferences: readPreferences_(),
    schemaVersion: SCHEMA_VERSION,
    serverTime: new Date().toISOString(),
  };
}

function getImageFolder_() {
  const props = PropertiesService.getScriptProperties();
  const existingId = props.getProperty('DRIVE_FOLDER_ID');
  if (existingId) {
    try {
      const f = DriveApp.getFolderById(existingId);
      if (!f.isTrashed()) return f;
    } catch (e) {
      // Recreate below if folder was deleted
    }
  }
  const matches = DriveApp.getFoldersByName("PJ's Closet Images");
  if (matches.hasNext()) {
    const f = matches.next();
    props.setProperty('DRIVE_FOLDER_ID', f.getId());
    return f;
  }
  const created = DriveApp.createFolder("PJ's Closet Images");
  props.setProperty('DRIVE_FOLDER_ID', created.getId());
  return created;
}

function saveWebpToDrive_(filename, base64Data, existingFileId, mimeType) {
  if (existingFileId) {
    try {
      const old = DriveApp.getFileById(existingFileId);
      // fileId can come from the caller: never touch files outside the closet folder
      if (isFileOwnedInClosetFolder_(old)) old.setTrashed(true);
    } catch (e) {
      // Ignore missing previous file
    }
  }
  const cleanB64 = String(base64Data).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  const bytes = Utilities.base64Decode(cleanB64);
  const blob = Utilities.newBlob(bytes, mimeType || 'image/webp', filename);
  const file = getImageFolder_().createFile(blob);
  // Strictly private to owner account (never public link)
  return file.getId();
}

function isFileOwnedInClosetFolder_(file) {
  const folderId = getImageFolder_().getId();
  const parents = file.getParents();
  while (parents.hasNext()) {
    if (parents.next().getId() === folderId) return true;
  }
  return false;
}

function readDriveImage_(fileId) {
  const file = DriveApp.getFileById(String(fileId));
  if (file.isTrashed()) throw new Error('Image file is trashed');
  if (!isFileOwnedInClosetFolder_(file)) {
    throw new Error('Access denied: file is outside closet folder');
  }
  const blob = file.getBlob();
  return {
    fileId: String(fileId),
    mimeType: blob.getContentType() || 'image/webp',
    base64: Utilities.base64Encode(blob.getBytes()),
  };
}

function handleImageGet_(body) {
  const fileId = String(body.fileId || '');
  if (!fileId) return { ok: false, error: 'Missing fileId' };
  const img = readDriveImage_(fileId);
  return { ok: true, image: img };
}

function handleImageBatch_(body) {
  const ids = Array.isArray(body.fileIds) ? body.fileIds.slice(0, MAX_BATCH_IMAGES) : [];
  const images = {};
  for (let i = 0; i < ids.length; i++) {
    const id = String(ids[i] || '');
    if (!id) continue;
    try {
      images[id] = readDriveImage_(id);
    } catch (e) {
      // Skip individual missing file gracefully
    }
  }
  return { ok: true, images: images };
}

/* ─────────────────────────── Items CRUD ─────────────────────────── */

function handleItemUpsert_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    return upsertItemLocked_(body);
  } finally {
    lock.releaseLock();
  }
}

function upsertItemLocked_(body) {
    const item = body.item || {};
    const now = new Date().toISOString();
    const id = String(item.id || Utilities.getUuid());
    const slug = String(item.slug || id)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-|-$/g, '');

    const sheet = getSheet_('Items');
    const headers = SHEET_SCHEMAS.Items;
    const found = findRowById_(sheet, headers, id);
    const existing = found ? rowObject_(headers, found.values) : {};

    let thumbFileId = String(item.thumbFileId || existing.thumb_file_id || '');
    let fullFileId = String(item.fullFileId || existing.full_file_id || '');
    let originalFileId = String(item.originalFileId || existing.original_file_id || '');

    if (body.thumbBase64) {
      thumbFileId = saveWebpToDrive_(slug + '-thumb.webp', body.thumbBase64, thumbFileId);
    }
    if (body.fullBase64) {
      fullFileId = saveWebpToDrive_(slug + '-full.webp', body.fullBase64, fullFileId);
    }
    if (body.originalBase64) {
      const ext = String(body.originalExt || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
      const mimes = { png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' };
      const mime = mimes[ext] || 'image/jpeg';
      originalFileId = saveWebpToDrive_(slug + '-original.' + ext, body.originalBase64, originalFileId, mime);
    }

    const hasRealUpload = Boolean(body.thumbBase64 || body.fullBase64);
    const externalImageUrl = hasRealUpload
      ? ''
      : item.externalImageUrl !== undefined
        ? safeHttpUrl_(item.externalImageUrl)
        : existing.external_image_url
          ? safeHttpUrl_(existing.external_image_url)
          : '';

    const rowObj = {
      id: id,
      slug: slug,
      name: String(item.name || existing.name || 'Untitled piece'),
      description: String(item.description !== undefined ? item.description : existing.description || ''),
      category: String(item.category || existing.category || 'Tops'),
      subcategory: String(item.subcategory || existing.subcategory || 'Other'),
      brand: String(item.brand !== undefined ? item.brand : existing.brand || ''),
      size: String(item.size !== undefined ? item.size : existing.size || ''),
      color: String(item.color !== undefined ? item.color : existing.color || ''),
      material: String(item.material !== undefined ? item.material : existing.material || ''),
      condition: String(item.condition || existing.condition || 'Excellent'),
      seasons_json: JSON.stringify(
        Array.isArray(item.seasons) ? item.seasons : parseJson_(existing.seasons_json, []),
      ),
      occasions_json: JSON.stringify(
        Array.isArray(item.occasions) ? item.occasions : parseJson_(existing.occasions_json, []),
      ),
      notes: String(item.notes !== undefined ? item.notes : existing.notes || ''),
      thumb_file_id: thumbFileId,
      full_file_id: fullFileId,
      original_file_id: originalFileId,
      external_image_url: externalImageUrl,
      dominant_hex: String(item.dominantHex || existing.dominant_hex || '#808080'),
      dominant_luminance:
        item.dominantLuminance !== undefined
          ? Number(item.dominantLuminance)
          : Number(existing.dominant_luminance || 0.25),
      manual_order:
        item.manualOrder === null
          ? ''
          : item.manualOrder !== undefined
            ? Number(item.manualOrder)
            : existing.manual_order !== undefined
              ? existing.manual_order
              : '',
      pinned:
        item.pinned !== undefined
          ? Boolean(item.pinned)
          : existing.pinned === true || String(existing.pinned) === 'true',
      initial_wears:
        item.initialWears !== undefined
          ? Number(item.initialWears)
          : // A new piece that arrives with wears but no logs keeps them as its starting count
            Number((found ? existing.initial_wears : item.wearCount) || 0),
      acquired_on:
        item.acquiredOn !== undefined
          ? item.acquiredOn || ''
          : existing.acquired_on
            ? isoText_(existing.acquired_on).slice(0, 10)
            : '',
      wear_count:
        item.wearCount !== undefined ? Number(item.wearCount) : Number(existing.wear_count || 0),
      last_worn:
        item.lastWorn !== undefined
          ? item.lastWorn || ''
          : existing.last_worn
            ? String(existing.last_worn)
            : '',
      archived:
        item.archived !== undefined
          ? Boolean(item.archived)
          : String(existing.archived) === 'true',
      is_demo:
        item.isDemo !== undefined ? Boolean(item.isDemo) : String(existing.is_demo) === 'true',
      deleted_at:
        item.deletedAt !== undefined
          ? item.deletedAt || ''
          : existing.deleted_at
            ? String(existing.deleted_at)
            : '',
      created_at: existing.created_at ? String(existing.created_at) : String(item.createdAt || now),
      updated_at: now,
    };

    const rowValues = headers.map(function (h) { return rowObj[h]; });
    writeRows_(sheet, headers, found ? found.rowIndex : sheet.getLastRow() + 1, [rowValues]);

    return { ok: true, item: rowToGarment_(rowObj) };
}

function handleItemUpdate_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const itemId = String(body.itemId || '');
    const patch = body.patch || {};
    if (!itemId) return { ok: false, error: 'Missing itemId' };
    const found = findRowById_(getSheet_('Items'), SHEET_SCHEMAS.Items, itemId);
    if (!found) return { ok: true, skipped: true }; // deleted elsewhere: do not resurrect
    const existing = rowObject_(SHEET_SCHEMAS.Items, found.values);
    if (existing.deleted_at) return { ok: true, skipped: true }; // soft-deleted
    const merged = Object.assign({}, patch, { id: itemId });
    return upsertItemLocked_({ item: merged });
  } finally {
    lock.releaseLock();
  }
}

function handleItemReorder_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const orders = Array.isArray(body.orders) ? body.orders : [];
    const sheet = getSheet_('Items');
    const headers = SHEET_SCHEMAS.Items;
    const idCol = headers.indexOf('id');
    const orderCol = headers.indexOf('manual_order');
    const updatedCol = headers.indexOf('updated_at');
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return { ok: true };

    const range = sheet.getRange(2, 1, lastRow - 1, headers.length);
    const values = range.getValues();
    const map = {};
    for (let i = 0; i < orders.length; i++) {
      map[String(orders[i].id)] = orders[i].manualOrder;
    }
    const now = new Date().toISOString();
    let changed = false;
    for (let r = 0; r < values.length; r++) {
      const id = String(values[r][idCol]);
      if (Object.prototype.hasOwnProperty.call(map, id)) {
        const nextVal = map[id];
        values[r][orderCol] = nextVal === null || nextVal === undefined ? '' : Number(nextVal);
        values[r][updatedCol] = now;
        changed = true;
      }
    }
    if (changed) writeRows_(sheet, headers, 2, values);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function handleItemDelete_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const itemId = String(body.itemId || '');
    if (!itemId) return { ok: false, error: 'Missing itemId' };
    const sheet = getSheet_('Items');
    const headers = SHEET_SCHEMAS.Items;
    const found = findRowById_(sheet, headers, itemId);
    if (!found) return { ok: true, deleted: false };
    const obj = rowObject_(headers, found.values);
    const now = new Date().toISOString();
    // Soft-delete preserves outfit & wear-history references cleanly
    obj.deleted_at = now;
    obj.archived = true;
    obj.updated_at = now;
    writeRows_(sheet, headers, found.rowIndex, [headers.map(function (h) { return obj[h]; })]);
    return { ok: true, deleted: true, deletedAt: now };
  } finally {
    lock.releaseLock();
  }
}

/* ─────────────────────────── Wear Logs (Idempotent + 1/day + Derived) ─────────────────────────── */

function handleWearLog_(body) {
  const itemId = String(body.itemId || '');
  if (!itemId) return { ok: false, error: 'Missing itemId' };
  const logId = String(body.logId || Utilities.getUuid());
  const wornAt = String(body.wornAt || new Date().toISOString());
  const wornOn = String(body.wornOn || localDay_(wornAt));
  const res = applyWear_(
    [{ logId: logId, itemId: itemId }],
    body.outfitId ? String(body.outfitId) : '',
    wornAt,
    String(body.note || ''),
    wornOn,
  );
  return res.added ? { ok: true, logId: logId, wornOn: wornOn } : { ok: true, deduplicated: true, logId: logId, wornOn: wornOn };
}

function handleWearUndo_(body) {
  if (!body.logId || !body.itemId) return { ok: false, error: 'Missing logId or itemId' };
  undoWear_([body], '', '');
  return { ok: true };
}

/**
 * Appends wear logs (at most once per item per local calendar day wornOn), and
 * derives wear_count = initial_wears + logCount and last_worn = max(worn_on).
 */
function applyWear_(entries, outfitId, wornAt, note, wornOn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const day = String(wornOn || localDay_(wornAt));
    const existingLogs = readTable_('WearLogs');
    const knownLogIds = {};
    const wornOnDay = {};
    existingLogs.forEach(function (r) {
      knownLogIds[String(r.id)] = true;
      const rDay = String(r.worn_on || localDay_(r.worn_at));
      if (rDay) wornOnDay[String(r.item_id) + '|' + rDay] = true;
    });
    const fresh = entries.filter(function (e) {
      const itemId = String(e.itemId || '');
      const logId = String(e.logId || '');
      return itemId && logId && !knownLogIds[logId] && !wornOnDay[itemId + '|' + day];
    });
    if (!fresh.length) return { added: 0 };

    const outfit = outfitId
      ? findRowById_(getSheet_('Outfits'), SHEET_SCHEMAS.Outfits, outfitId)
      : null;
    const label = note || (outfit ? String(rowObject_(SHEET_SCHEMAS.Outfits, outfit.values).name || '') : '');
    const logSheet = getSheet_('WearLogs');
    writeRows_(
      logSheet,
      SHEET_SCHEMAS.WearLogs,
      logSheet.getLastRow() + 1,
      fresh.map(function (e) {
        return [String(e.logId), String(e.itemId), outfitId, wornAt, label, day];
      }),
    );
    const allLogs = readTable_('WearLogs');
    const wornIds = fresh.map(function (e) { return String(e.itemId); });
    recomputeItemCounters_(wornIds, allLogs);
    if (outfit) recomputeOutfitCounters_([outfitId], allLogs);
    return { added: fresh.length };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Removes wear logs by id and recomputes derived counters from remaining logs.
 */
function undoWear_(entries, outfitId, previousOutfitLastWorn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const logSheet = getSheet_('WearLogs');
    const removed = [];
    entries.forEach(function (e) {
      const found = findRowById_(logSheet, SHEET_SCHEMAS.WearLogs, String(e.logId || ''));
      if (!found) return;
      logSheet.deleteRow(found.rowIndex);
      removed.push(e);
    });
    if (!removed.length) return;

    const logs = readTable_('WearLogs');
    const fallback = {};
    removed.forEach(function (e) { fallback[String(e.itemId)] = e.previousLastWorn || ''; });
    recomputeItemCounters_(Object.keys(fallback), logs, fallback);
    if (outfitId) {
      const outfitFallback = {};
      outfitFallback[outfitId] = previousOutfitLastWorn || '';
      recomputeOutfitCounters_([outfitId], logs, outfitFallback);
    }
  } finally {
    lock.releaseLock();
  }
}

function recomputeItemCounters_(ids, allLogs, fallbacks) {
  const sheet = getSheet_('Items');
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  const headers = SHEET_SCHEMAS.Items;
  const rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const now = new Date().toISOString();
  const logByItem = {};
  allLogs.forEach(function (l) {
    const k = String(l.item_id || '');
    if (!logByItem[k]) logByItem[k] = [];
    logByItem[k].push(l);
  });

  rows.forEach(function (values, i) {
    const id = String(values[0]);
    if (ids.indexOf(id) === -1) return;
    const row = rowObject_(headers, values);
    const itemLogs = logByItem[id] || [];
    const base = Number(row.initial_wears || 0);
    row.wear_count = base + itemLogs.length;
    const latest = itemLogs.reduce(function (max, l) {
      const d = String(l.worn_on || localDay_(l.worn_at));
      return d > max ? d : max;
    }, '');
    // Undo: the latest log left, else what it was before. Adding: never move backwards,
    // because last_worn may come from before the archive had logs.
    row.last_worn = fallbacks ? latest || fallbacks[id] || '' : laterIso_(row.last_worn, latest);
    row.updated_at = now;
    writeRows_(sheet, headers, i + 2, [headers.map(function (h) { return row[h]; })]);
  });
}

/** A look's wear count is the number of different days it was logged. */
function recomputeOutfitCounters_(ids, allLogs, fallbacks) {
  const sheet = getSheet_('Outfits');
  const headers = SHEET_SCHEMAS.Outfits;
  const now = new Date().toISOString();
  ids.forEach(function (id) {
    const found = findRowById_(sheet, headers, id);
    if (!found) return;
    const days = {};
    let latest = '';
    allLogs.forEach(function (l) {
      if (String(l.outfit_id) !== id) return;
      const d = String(l.worn_on || localDay_(l.worn_at));
      days[d] = true;
      if (d > latest) latest = d;
    });
    const row = rowObject_(headers, found.values);
    row.wear_count = Object.keys(days).length;
    row.last_worn = fallbacks ? latest || fallbacks[id] || '' : laterIso_(row.last_worn, latest);
    row.updated_at = now;
    writeRows_(sheet, headers, found.rowIndex, [headers.map(function (h) { return row[h]; })]);
  });
}

/**
 * Restores history in bulk (CLI `restore`). Unlike wear.log it keeps every log as it was,
 * including old same-day repeats, and skips only ids that already exist.
 */
function handleWearImport_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const known = {};
    readTable_('WearLogs').forEach(function (r) { known[String(r.id)] = true; });
    const fresh = (Array.isArray(body.logs) ? body.logs : []).filter(function (l) {
      if (!l.id || !l.itemId || known[String(l.id)]) return false;
      known[String(l.id)] = true;
      return true;
    });
    const sheet = getSheet_('WearLogs');
    writeRows_(
      sheet,
      SHEET_SCHEMAS.WearLogs,
      sheet.getLastRow() + 1,
      fresh.map(function (l) {
        const wornAt = String(l.wornAt || '');
        return [
          String(l.id),
          String(l.itemId),
          String(l.outfitId || ''),
          wornAt,
          String(l.note || ''),
          String(l.wornOn || localDay_(wornAt)),
        ];
      }),
    );
    const all = readTable_('WearLogs');
    const unique = function (key) {
      const seen = {};
      fresh.forEach(function (l) { if (l[key]) seen[String(l[key])] = true; });
      return Object.keys(seen);
    };
    recomputeItemCounters_(unique('itemId'), all);
    recomputeOutfitCounters_(unique('outfitId'), all);
    return { ok: true, added: fresh.length };
  } finally {
    lock.releaseLock();
  }
}

/* ─────────────────────────── Outfits & Style Requests ─────────────────────────── */

function handleOutfitUpsert_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const o = body.outfit || {};
    const now = new Date().toISOString();
    const id = String(o.id || Utilities.getUuid());
    const sheet = getSheet_('Outfits');
    const headers = SHEET_SCHEMAS.Outfits;
    const found = findRowById_(sheet, headers, id);
    const existing = found ? rowObject_(headers, found.values) : {};

    const obj = {
      id: id,
      name: String(o.name || existing.name || 'Untitled look'),
      notes: String(o.notes !== undefined ? o.notes : existing.notes || ''),
      items_json: JSON.stringify(Array.isArray(o.itemIds) ? o.itemIds : parseJson_(existing.items_json, [])),
      canvas_json: JSON.stringify(Array.isArray(o.canvas) ? o.canvas : parseJson_(existing.canvas_json, [])),
      // Counters on an existing look only move through outfit.wear / outfit.wearUndo
      wear_count: Number((found ? existing.wear_count : o.wearCount) || 0),
      last_worn: String((found ? existing.last_worn : o.lastWorn) || ''),
      created_at: existing.created_at ? String(existing.created_at) : String(o.createdAt || now),
      updated_at: now,
    };

    const values = headers.map(function (h) { return obj[h]; });
    writeRows_(sheet, headers, found ? found.rowIndex : sheet.getLastRow() + 1, [values]);
    return { ok: true, outfit: rowToOutfit_(obj) };
  } finally {
    lock.releaseLock();
  }
}

function handleOutfitDelete_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const id = String(body.outfitId || '');
    if (!id) return { ok: false, error: 'Missing outfitId' };
    const sheet = getSheet_('Outfits');
    const found = findRowById_(sheet, SHEET_SCHEMAS.Outfits, id);
    if (found) sheet.deleteRow(found.rowIndex);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function handleOutfitWear_(body) {
  const wornAt = String(body.wornAt || new Date().toISOString());
  applyWear_(
    Array.isArray(body.entries) ? body.entries : [],
    String(body.outfitId || ''),
    wornAt,
    '',
    String(body.wornOn || localDay_(wornAt)),
  );
  return { ok: true };
}

function handleOutfitWearUndo_(body) {
  undoWear_(
    Array.isArray(body.entries) ? body.entries : [],
    String(body.outfitId || ''),
    body.previousOutfitLastWorn,
  );
  return { ok: true };
}

function handleStyleList_() {
  const rows = readTable_('StyleRequests')
    .map(rowToStyleRequest_)
    .sort(function (a, b) { return b.createdAt.localeCompare(a.createdAt); })
    .slice(0, 20);
  return { ok: true, requests: rows };
}

function handleStyleCreate_(body) {
  const prompt = String(body.prompt || '').trim();
  if (!prompt) return { ok: false, error: 'Missing style prompt' };
  const weather = body.weather || null;
  const now = new Date().toISOString();
  const id = String(body.id || Utilities.getUuid());

  // A retried request returns the first answer instead of paying for a second one
  const prior = findRowById_(getSheet_('StyleRequests'), SHEET_SCHEMAS.StyleRequests, id);
  if (prior) {
    return {
      ok: true,
      request: rowToStyleRequest_(rowObject_(SHEET_SCHEMAS.StyleRequests, prior.values)),
    };
  }

  let status = 'pending';
  let outfits = [];
  let answeredAt = '';

  // Optional 24/7 instant mode if AI_API_KEY is configured (unless user chooses Antigravity queue)
  const props = PropertiesService.getScriptProperties();
  const apiKey = props.getProperty('AI_API_KEY') || '';
  const skipAi = body.skipAi === true;
  if (apiKey && !skipAi) {
    try {
      const provider = String(props.getProperty('AI_PROVIDER') || 'gemini').toLowerCase();
      const modelOverride = String(props.getProperty('AI_MODEL') || '').trim();
      const activeItems = readTable_('Items')
        .filter(function (r) { return !r.deleted_at; })
        .map(rowToGarment_)
        .filter(function (g) { return !g.archived && !g.deletedAt; });
      const categoryById = {};
      activeItems.forEach(function (g) { categoryById[g.id] = g.category; });
      const aiOutfits = callOptionalAiStylist_(
        provider,
        apiKey,
        prompt,
        weather,
        activeItems,
        modelOverride,
      );
      if (Array.isArray(aiOutfits) && aiOutfits.length > 0) {
        outfits = aiOutfits
          .slice(0, 3)
          .map(function (o) {
            return {
              title: String(o.title || 'Curated look'),
              itemIds: (Array.isArray(o.itemIds) ? o.itemIds : []).filter(function (id) {
                return Object.prototype.hasOwnProperty.call(categoryById, String(id));
              }),
              reason: String(o.reason || ''),
            };
          })
          .filter(function (o) { return isWearableLook_(o.itemIds, categoryById); });
        if (outfits.length > 0) {
          status = 'done';
          answeredAt = new Date().toISOString();
        }
      }
    } catch (e) {
      // Leave row pending for Antigravity queue if external AI call fails
    }
  }

  // Lock only for the write: the AI call above can take many seconds, and holding the
  // script lock through it would make every wear or edit time out meanwhile.
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = getSheet_('StyleRequests');
    writeRows_(sheet, SHEET_SCHEMAS.StyleRequests, sheet.getLastRow() + 1, [[
      id,
      prompt,
      weather ? JSON.stringify(weather) : '',
      status,
      JSON.stringify(outfits),
      now,
      answeredAt,
    ]]);
  } finally {
    lock.releaseLock();
  }

  return {
    ok: true,
    request: {
      id: id,
      prompt: prompt,
      weather: weather,
      status: status,
      outfits: outfits,
      createdAt: now,
      answeredAt: answeredAt || null,
    },
  };
}

/**
 * A look needs a top, one bottom and one pair of shoes. A category the closet has
 * nothing in is not required, so a half-filled closet still gets answers.
 */
function isWearableLook_(itemIds, categoryById) {
  const n = {};
  itemIds.forEach(function (id) {
    const c = categoryById[String(id)];
    n[c] = (n[c] || 0) + 1;
  });
  const owned = {};
  Object.keys(categoryById).forEach(function (id) { owned[categoryById[id]] = true; });
  return (
    (n.Tops >= 1 || !owned.Tops) &&
    (n.Bottoms === 1 || !owned.Bottoms) &&
    (n.Shoes === 1 || !owned.Shoes)
  );
}

function handleStyleAnswer_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const id = String(body.id || '');
    const outfits = Array.isArray(body.outfits) ? body.outfits : [];
    if (!id) return { ok: false, error: 'Missing style request id' };
    const sheet = getSheet_('StyleRequests');
    const headers = SHEET_SCHEMAS.StyleRequests;
    const found = findRowById_(sheet, headers, id);
    if (!found) return { ok: false, error: 'Style request not found: ' + id };
    const now = new Date().toISOString();
    sheet.getRange(found.rowIndex, headers.indexOf('status') + 1).setValue('done');
    sheet.getRange(found.rowIndex, headers.indexOf('outfits_json') + 1).setValue(JSON.stringify(outfits));
    sheet.getRange(found.rowIndex, headers.indexOf('answered_at') + 1).setValue(now);
    return { ok: true, id: id, status: 'done', answeredAt: now };
  } finally {
    lock.releaseLock();
  }
}

function callOptionalAiStylist_(provider, apiKey, prompt, weather, activeItems, modelOverride) {
  const compact = activeItems.map(function (g) {
    return {
      id: g.id,
      name: g.name,
      description: g.description,
      category: g.category,
      subcategory: g.subcategory,
      color: g.color,
      material: g.material,
      seasons: g.seasons,
      occasions: g.occasions,
      notes: g.notes,
      dominantLuminance: g.dominantLuminance,
      wearCount: g.wearCount,
    };
  });
  const sysPrompt =
    'You are a quiet luxury personal stylist. Using ONLY item IDs from the provided closet JSON, ' +
    'return STRICT JSON array of exactly 3 distinct outfits: ' +
    '[{"title":"...","itemIds":["..."],"reason":"One concise concrete sentence why it works."}]. ' +
    'Consider silhouette proportions, fabric weight, drape, weather, occasion, personal pairing notes, ' +
    'and tonal cohesion across the 3 looks (avoid repeating the exact same combination). ' +
    'Never invent items not in the list.';
  const userMsg =
    'Request: ' + prompt + '\nWeather: ' + JSON.stringify(weather || {}) +
    '\nCloset: ' + JSON.stringify(compact);

  if (provider === 'openai') {
    const oaiModel = modelOverride || 'gpt-4.1-mini';
    const res = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + apiKey },
      payload: JSON.stringify({
        model: oaiModel,
        temperature: 0.6,
        messages: [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userMsg },
        ],
      }),
    });
    const text = JSON.parse(res.getContentText()).choices[0].message.content;
    return JSON.parse(text.replace(/```json|```/g, '').trim());
  }

  // Default: Gemini 3.5 Flash-Lite (gemini-2.5-flash retired Dec 1, 2026; override via AI_MODEL)
  const geminiModel = modelOverride || 'gemini-3.5-flash-lite';
  const url =
    'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(geminiModel) +
    ':generateContent';
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-goog-api-key': apiKey }, // header, not URL, so it never lands in an error message
    payload: JSON.stringify({
      contents: [{ parts: [{ text: sysPrompt + '\n\n' + userMsg }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.6 },
    }),
  });
  const rawText = JSON.parse(res.getContentText()).candidates[0].content.parts[0].text;
  return JSON.parse(rawText);
}

/* ─────────────────────────── Reserved: Acquisitions & Preferences ─────────────────────────── */

function handleAcquisitionsList_(body) {
  const statusFilter = body.status ? String(body.status) : '';
  const items = readTable_('Acquisitions')
    .filter(function (r) {
      return !statusFilter || String(r.status) === statusFilter;
    })
    .map(rowToAcquisition_);
  return { ok: true, acquisitions: items };
}

function safeHttpUrl_(value) {
  const s = value === undefined || value === null ? '' : String(value).trim();
  return /^https?:\/\//i.test(s) ? s : '';
}

function normalizeMarketplaceTier_(value) {
  const v = String(value || '').toLowerCase().trim();
  if (v === 'brand' || v === 'marketplace' || v === 'retail') return v;
  return 'retail';
}

function handleAcquisitionsUpsert_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const a = body.acquisition || {};
    const now = new Date().toISOString();
    const id = String(a.id || Utilities.getUuid());
    const sheet = getSheet_('Acquisitions');
    const headers = SHEET_SCHEMAS.Acquisitions;
    const found = findRowById_(sheet, headers, id);
    const existing = found ? rowObject_(headers, found.values) : {};

    const obj = {
      id: id,
      gap_reason: String(a.gapReason !== undefined ? a.gapReason : existing.gap_reason || ''),
      name: String(a.name !== undefined ? a.name : existing.name || ''),
      category: String(a.category || existing.category || 'Tops'),
      subcategory: String(a.subcategory !== undefined ? a.subcategory : existing.subcategory || ''),
      brand: String(a.brand !== undefined ? a.brand : existing.brand || ''),
      shop_name: String(a.shopName !== undefined ? a.shopName : existing.shop_name || ''),
      product_url:
        a.productUrl !== undefined
          ? safeHttpUrl_(a.productUrl)
          : safeHttpUrl_(existing.product_url),
      image_url:
        a.imageUrl !== undefined
          ? safeHttpUrl_(a.imageUrl)
          : safeHttpUrl_(existing.image_url),
      price:
        a.price !== undefined
          ? a.price === null || a.price === ''
            ? ''
            : Number(a.price)
          : existing.price !== undefined && existing.price !== ''
            ? existing.price
            : '',
      original_price:
        a.originalPrice !== undefined
          ? a.originalPrice === null || a.originalPrice === ''
            ? ''
            : Number(a.originalPrice)
          : existing.original_price !== undefined && existing.original_price !== ''
            ? existing.original_price
            : '',
      currency: String(a.currency !== undefined ? a.currency : existing.currency || ''),
      discount_note: String(a.discountNote !== undefined ? a.discountNote : existing.discount_note || ''),
      status: String(a.status || existing.status || 'suggested'),
      checked_at: String(a.checkedAt || existing.checked_at || now),
      created_at: existing.created_at ? String(existing.created_at) : now,
      updated_at: now,
      material: String(a.material !== undefined ? a.material : existing.material || ''),
      quality_note: String(a.qualityNote !== undefined ? a.qualityNote : existing.quality_note || ''),
      sizes_available: String(
        a.sizesAvailable !== undefined ? a.sizesAvailable : existing.sizes_available || '',
      ),
      gap_key: String(a.gapKey !== undefined ? a.gapKey : existing.gap_key || ''),
      marketplace_tier:
        a.marketplaceTier !== undefined
          ? normalizeMarketplaceTier_(a.marketplaceTier)
          : normalizeMarketplaceTier_(existing.marketplace_tier),
      bought_item_id:
        a.boughtItemId !== undefined
          ? a.boughtItemId === null || a.boughtItemId === ''
            ? ''
            : String(a.boughtItemId)
          : existing.bought_item_id
            ? String(existing.bought_item_id)
            : '',
    };

    const values = headers.map(function (h) { return obj[h]; });
    writeRows_(sheet, headers, found ? found.rowIndex : sheet.getLastRow() + 1, [values]);
    return { ok: true, acquisition: rowToAcquisition_(obj) };
  } finally {
    lock.releaseLock();
  }
}

function handleAcquisitionsUpdateStatus_(body) {
  const acq = { id: body.id, status: body.status };
  if (Object.prototype.hasOwnProperty.call(body, 'boughtItemId')) {
    acq.boughtItemId = body.boughtItemId;
  }
  return handleAcquisitionsUpsert_({ acquisition: acq });
}

function handleAcquisitionsDelete_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const id = String(body.id || '');
    if (!id) return { ok: false, error: 'Missing acquisition id' };
    const sheet = getSheet_('Acquisitions');
    const found = findRowById_(sheet, SHEET_SCHEMAS.Acquisitions, id);
    if (!found) return { ok: true, deleted: false };
    sheet.deleteRow(found.rowIndex);
    return { ok: true, deleted: true };
  } finally {
    lock.releaseLock();
  }
}

function readPreferences_() {
  const rows = readTable_('Preferences');
  const prefs = {};
  for (let i = 0; i < rows.length; i++) {
    const k = String(rows[i].key || '');
    if (!k) continue;
    prefs[k] = parseJson_(rows[i].value, String(rows[i].value || ''));
  }
  return prefs;
}

function handlePreferencesSet_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const key = String(body.key || '').trim();
    if (!key) return { ok: false, error: 'Missing preference key' };
    const valueStr =
      typeof body.value === 'string' ? body.value : JSON.stringify(body.value);
    const now = new Date().toISOString();
    const sheet = getSheet_('Preferences');
    const lastRow = sheet.getLastRow();
    if (lastRow >= 2) {
      const data = sheet.getRange(2, 1, lastRow - 1, 3).getValues();
      for (let i = 0; i < data.length; i++) {
        if (String(data[i][0]) === key) {
          writeRows_(sheet, SHEET_SCHEMAS.Preferences, i + 2, [[key, valueStr, now]]);
          return { ok: true, key: key, value: body.value };
        }
      }
    }
    writeRows_(sheet, SHEET_SCHEMAS.Preferences, lastRow + 1, [[key, valueStr, now]]);
    return { ok: true, key: key, value: body.value };
  } finally {
    lock.releaseLock();
  }
}

/* ─────────────────────────── Sheet Helpers ─────────────────────────── */

function ensureSchema_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEET_SCHEMAS).forEach(function (name) {
    let sheet = ss.getSheetByName(name);
    const headers = SHEET_SCHEMAS[name];
    if (!sheet) sheet = ss.insertSheet(name);
    // A new tab has 26 columns; Items needs more
    const reserve = Math.max(headers.length, sheet.getLastColumn()) + 5 - sheet.getMaxColumns();
    if (reserve > 0) sheet.insertColumnsAfter(sheet.getMaxColumns(), reserve);
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    } else {
      // Non-destructively append any new schema columns on existing sheets
      const existingWidth = sheet.getLastColumn();
      const existingHeaders = sheet
        .getRange(1, 1, 1, Math.max(1, existingWidth))
        .getValues()[0]
        .map(function (h) { return String(h).trim(); });
      const missing = headers.filter(function (h) { return existingHeaders.indexOf(h) === -1; });
      const order = existingHeaders.concat(missing);
      headers.forEach(function (h, i) {
        if (order[i] === h) return;
        // Stop before reading or writing anything shifted
        throw new Error(
          'Sheet tab "' + name + '": column ' + (i + 1) + ' should be "' + h + '" but is "' +
            order[i] + '". Restore the original column order, then try again.',
        );
      });
      if (missing.length > 0) {
        const startCol = existingHeaders.length + 1;
        sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
      }
    }
  });
}

/**
 * Brings an older Sheet up to SCHEMA_VERSION once, before anything reads it. Runs by itself
 * on the first request after an update, and keeps a copy of the Sheet from before.
 */
function upgradeSchema_(force) {
  const props = PropertiesService.getScriptProperties();
  if (!force && props.getProperty('SCHEMA_VERSION') === SCHEMA_VERSION) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    if (props.getProperty('SCHEMA_VERSION') !== SCHEMA_VERSION) {
      ensureSchema_(); // adds headers only, and stops here if the columns are not as expected
      if (getSheet_('Items').getLastRow() > 1) runWeeklyBackup();
      backfillV3_();
      props.setProperty('SCHEMA_VERSION', SCHEMA_VERSION);
    } else {
      ensureSchema_();
    }
  } finally {
    lock.releaseLock();
  }
  handlePreferencesSet_({ key: 'schema_version', value: SCHEMA_VERSION });
}

/** Fills v3 columns on rows written by earlier versions. Only touches blank cells and old timestamps. */
function backfillV3_() {
  const rewrite = function (tab, change) {
    const sheet = getSheet_(tab);
    const count = sheet.getLastRow() - 1;
    if (count < 1) return;
    const headers = SHEET_SCHEMAS[tab];
    const rows = sheet.getRange(2, 1, count, headers.length).getValues();
    writeRows_(sheet, headers, 2, rows.map(function (values) {
      if (values[0] === '') return values; // an empty row stays where it is
      const row = rowObject_(headers, values);
      change(row);
      return headers.map(function (h) { return row[h]; });
    }));
  };
  const logCount = {};
  rewrite('WearLogs', function (r) {
    r.worn_at = isoText_(r.worn_at);
    r.worn_on = r.worn_on || localDay_(r.worn_at);
    logCount[String(r.item_id)] = (logCount[String(r.item_id)] || 0) + 1;
  });
  rewrite('Items', function (r) {
    r.last_worn = localDay_(r.last_worn);
    // Wears from before logging started become the starting count, so totals carry over
    if (r.initial_wears === '') {
      r.initial_wears = Math.max(0, Number(r.wear_count || 0) - (logCount[String(r.id)] || 0));
    }
  });
  rewrite('Outfits', function (r) { r.last_worn = localDay_(r.last_worn); });
}

/**
 * Installs a weekly automatic Google Sheet backup trigger (keeps last 8 copies).
 * Run once manually from the Apps Script editor if you want automatic backups.
 */
function setupWeeklyBackup() {
  const triggers = ScriptApp.getProjectTriggers();
  const exists = triggers.some(function (t) { return t.getHandlerFunction() === 'runWeeklyBackup'; });
  if (!exists) {
    ScriptApp.newTrigger('runWeeklyBackup')
      .timeBased()
      .onWeekDay(ScriptApp.WeekDay.SUNDAY)
      .atHour(3)
      .create();
  }
  Logger.log('Weekly backup trigger ready (keeps latest ' + MAX_WEEKLY_BACKUPS + ' copies).');
}

/** Copies the active Spreadsheet into private Drive folder "PJ's Closet Backups". */
function runWeeklyBackup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const matches = DriveApp.getFoldersByName("PJ's Closet Backups");
  const folder = matches.hasNext() ? matches.next() : DriveApp.createFolder("PJ's Closet Backups");
  const stamp = new Date().toISOString().slice(0, 10);
  const copyFile = DriveApp.getFileById(ss.getId()).makeCopy(BACKUP_PREFIX + stamp, folder);

  const backups = [];
  const iter = folder.getFiles();
  while (iter.hasNext()) {
    const f = iter.next();
    // Only prune our own copies, never something else kept in this folder
    if (!f.isTrashed() && f.getName().indexOf(BACKUP_PREFIX) === 0) backups.push(f);
  }
  backups.sort(function (a, b) {
    return b.getDateCreated().getTime() - a.getDateCreated().getTime();
  });
  for (let i = MAX_WEEKLY_BACKUPS; i < backups.length; i++) {
    backups[i].setTrashed(true);
  }
  return copyFile.getId();
}

function getSheet_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    // Bootstrap lazily instead of re-checking all six tabs on every request
    ensureSchema_();
    sheet = ss.getSheetByName(name);
  }
  if (!sheet) throw new Error('Sheet tab missing: ' + name);
  return sheet;
}

function readTable_(name) {
  const sheet = getSheet_(name);
  const lastRow = sheet.getLastRow();
  const headers = SHEET_SCHEMAS[name];
  if (lastRow < 2) return [];
  const rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  return rows
    .filter(function (r) { return r[0] !== '' && r[0] !== null; })
    .map(function (r) { return rowObject_(headers, r); });
}

function literal_(v) {
  // Text format alone does not stop "=..." from running as a formula; a leading apostrophe
  // does, and Sheets drops it again when the cell is read.
  return typeof v === 'string' && /^[='+]/.test(v) ? "'" + v : v;
}

/**
 * Writes whole rows with text columns forced to plain text, so Sheets cannot turn
 * a size like "10-12" into a date, "032" into 32, or a note starting with "=" into a formula.
 */
function writeRows_(sheet, headers, rowIndex, rows) {
  if (!rows.length) return;
  const missing = rowIndex + rows.length - 1 - sheet.getMaxRows();
  if (missing > 0) sheet.insertRowsAfter(sheet.getMaxRows(), missing + 50);
  const formats = headers.map(function (h) {
    return NON_TEXT_COLUMNS.indexOf(h) === -1 ? '@' : 'General';
  });
  sheet
    .getRange(rowIndex, 1, rows.length, headers.length)
    .setNumberFormats(rows.map(function () { return formats; }))
    .setValues(rows.map(function (row) { return row.map(literal_); }));
}

/** Older rows may hold real Date cells where Sheets coerced the text. */
function isoText_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return v.toISOString();
  return v ? String(v) : '';
}

/** Calendar day in the Sheet's own time zone (File > Settings), not UTC. */
function localDay_(v) {
  const iso = isoText_(v);
  if (iso.length <= 10) return iso;
  const date = new Date(iso);
  if (isNaN(date.getTime())) return iso.slice(0, 10);
  const zone = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
  return Utilities.formatDate(date, zone, 'yyyy-MM-dd');
}

function laterIso_(a, b) {
  const x = isoText_(a);
  const y = isoText_(b);
  return x > y ? x : y;
}

function rowObject_(headers, values) {
  const obj = {};
  for (let i = 0; i < headers.length; i++) {
    obj[headers[i]] = values[i];
  }
  return obj;
}

function findRowById_(sheet, headers, id) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  const rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const idStr = String(id);
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) === idStr) {
      return { rowIndex: i + 2, values: rows[i] };
    }
  }
  return null;
}

function rowToGarment_(r) {
  const thumbFileId = r.thumb_file_id ? String(r.thumb_file_id) : '';
  const fullFileId = r.full_file_id ? String(r.full_file_id) : '';
  const originalFileId = r.original_file_id ? String(r.original_file_id) : '';
  const manualRaw = r.manual_order;
  const hasManual = manualRaw !== '' && manualRaw !== null && manualRaw !== undefined;
  return {
    id: String(r.id),
    slug: String(r.slug || r.id),
    name: String(r.name || ''),
    description: String(r.description || ''),
    category: String(r.category || 'Tops'),
    subcategory: String(r.subcategory || ''),
    brand: String(r.brand || ''),
    size: String(r.size || ''),
    color: String(r.color || ''),
    material: String(r.material || ''),
    condition: String(r.condition || 'Excellent'),
    seasons: parseJson_(r.seasons_json, []),
    occasions: parseJson_(r.occasions_json, []),
    notes: String(r.notes || ''),
    thumbUrl: '',
    fullUrl: '',
    thumbFileId: thumbFileId || undefined,
    fullFileId: fullFileId || undefined,
    originalFileId: originalFileId || undefined,
    externalImageUrl: r.external_image_url ? safeHttpUrl_(r.external_image_url) || undefined : undefined,
    dominantHex: String(r.dominant_hex || '#808080'),
    dominantLuminance: Number(r.dominant_luminance || 0.25),
    manualOrder: hasManual ? Number(manualRaw) : undefined,
    pinned: r.pinned === true || String(r.pinned).toLowerCase() === 'true',
    initialWears: Number(r.initial_wears || 0),
    acquiredOn: isoText_(r.acquired_on) ? isoText_(r.acquired_on).slice(0, 10) : null,
    deletedAt: isoText_(r.deleted_at) || null,
    wearCount: Number(r.wear_count || 0),
    lastWorn: isoText_(r.last_worn) || null,
    archived: r.archived === true || String(r.archived).toLowerCase() === 'true',
    isDemo: r.is_demo === true || String(r.is_demo).toLowerCase() === 'true',
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

function rowToOutfit_(r) {
  return {
    id: String(r.id),
    name: String(r.name || ''),
    notes: String(r.notes || ''),
    itemIds: parseJson_(r.items_json, []),
    canvas: parseJson_(r.canvas_json, []),
    wearCount: Number(r.wear_count || 0),
    lastWorn: isoText_(r.last_worn) || null,
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

function rowToStyleRequest_(r) {
  return {
    id: String(r.id),
    prompt: String(r.prompt || ''),
    weather: r.weather_json ? parseJson_(r.weather_json, null) : null,
    status: String(r.status || 'pending'),
    outfits: parseJson_(r.outfits_json, []),
    createdAt: String(r.created_at || ''),
    answeredAt: r.answered_at ? String(r.answered_at) : null,
  };
}

function rowToAcquisition_(r) {
  return {
    id: String(r.id),
    gapReason: String(r.gap_reason || ''),
    name: String(r.name || ''),
    category: String(r.category || 'Tops'),
    subcategory: String(r.subcategory || ''),
    brand: String(r.brand || ''),
    shopName: String(r.shop_name || ''),
    productUrl: safeHttpUrl_(r.product_url),
    imageUrl: safeHttpUrl_(r.image_url),
    price: r.price !== '' && r.price !== null && r.price !== undefined ? Number(r.price) : null,
    originalPrice:
      r.original_price !== '' && r.original_price !== null && r.original_price !== undefined
        ? Number(r.original_price)
        : null,
    currency: String(r.currency || ''),
    discountNote: String(r.discount_note || ''),
    status: String(r.status || 'suggested'),
    checkedAt: String(r.checked_at || ''),
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
    material: String(r.material || ''),
    qualityNote: String(r.quality_note || ''),
    sizesAvailable: String(r.sizes_available || ''),
    gapKey: String(r.gap_key || ''),
    marketplaceTier: normalizeMarketplaceTier_(r.marketplace_tier),
    boughtItemId: r.bought_item_id ? String(r.bought_item_id) : null,
  };
}

function parseJson_(raw, fallback) {
  if (typeof raw !== 'string') return raw !== undefined && raw !== null ? raw : fallback;
  if (!raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}
