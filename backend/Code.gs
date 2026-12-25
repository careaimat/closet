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
  WearLogs: ['id', 'item_id', 'outfit_id', 'worn_at', 'note'],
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
  ],
  Preferences: ['key', 'value', 'updated_at'],
};

const SESSION_TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days
const MAX_BATCH_IMAGES = 12;

/**
 * Run once manually from the Apps Script editor to bootstrap all 6 Sheet tabs,
 * the private Drive folder, and the session signing secret.
 */
function setupCloset() {
  ensureSchema_();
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
    version: '2.0.0',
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

    ensureSchema_();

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
  const provided = String(body.passphrase || '');
  if (!timingSafeEqual_(provided, expected)) {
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
  const items = readTable_('Items').map(rowToGarment_);
  const outfits = readTable_('Outfits').map(rowToOutfit_);
  const wearLogs = readTable_('WearLogs').map(function (r) {
    return {
      id: String(r.id || ''),
      itemId: String(r.item_id || ''),
      outfitId: r.outfit_id ? String(r.outfit_id) : undefined,
      wornAt: String(r.worn_at || ''),
      note: r.note ? String(r.note) : undefined,
    };
  });
  const styleRequests = readTable_('StyleRequests')
    .map(rowToStyleRequest_)
    .sort(function (a, b) { return b.createdAt.localeCompare(a.createdAt); })
    .slice(0, 20);
  const acquisitionsCount = Math.max(0, getSheet_('Acquisitions').getLastRow() - 1);

  return {
    ok: true,
    items: items,
    outfits: outfits,
    wearLogs: wearLogs,
    styleRequests: styleRequests,
    outfitsCount: outfits.length,
    acquisitionsCount: acquisitionsCount,
    preferences: readPreferences_(),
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

function saveWebpToDrive_(filename, base64Data, existingFileId) {
  if (existingFileId) {
    try {
      const old = DriveApp.getFileById(existingFileId);
      old.setTrashed(true);
    } catch (e) {
      // Ignore missing previous file
    }
  }
  const cleanB64 = String(base64Data).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  const bytes = Utilities.base64Decode(cleanB64);
  const blob = Utilities.newBlob(bytes, 'image/webp', filename);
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

    if (body.thumbBase64) {
      thumbFileId = saveWebpToDrive_(slug + '-thumb.webp', body.thumbBase64, thumbFileId);
    }
    if (body.fullBase64) {
      fullFileId = saveWebpToDrive_(slug + '-full.webp', body.fullBase64, fullFileId);
    }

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
      created_at: existing.created_at ? String(existing.created_at) : String(item.createdAt || now),
      updated_at: now,
    };

    const rowValues = headers.map(function (h) { return rowObj[h]; });
    if (found) {
      sheet.getRange(found.rowIndex, 1, 1, headers.length).setValues([rowValues]);
    } else {
      sheet.appendRow(rowValues);
    }

    return { ok: true, item: rowToGarment_(rowObj) };
  } finally {
    lock.releaseLock();
  }
}

function handleItemUpdate_(body) {
  const itemId = String(body.itemId || '');
  const patch = body.patch || {};
  if (!itemId) return { ok: false, error: 'Missing itemId' };
  const merged = Object.assign({}, patch, { id: itemId });
  return handleItemUpsert_({ item: merged });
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
    if (changed) range.setValues(values);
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
    ['thumb_file_id', 'full_file_id'].forEach(function (k) {
      if (obj[k]) {
        try {
          const f = DriveApp.getFileById(String(obj[k]));
          if (isFileOwnedInClosetFolder_(f)) f.setTrashed(true);
        } catch (e) {
          // Ignore missing file
        }
      }
    });
    sheet.deleteRow(found.rowIndex);
    return { ok: true, deleted: true };
  } finally {
    lock.releaseLock();
  }
}

/* ─────────────────────────── Wear Logs (Idempotent) ─────────────────────────── */

function handleWearLog_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const logId = String(body.logId || Utilities.getUuid());
    const itemId = String(body.itemId || '');
    const outfitId = body.outfitId ? String(body.outfitId) : '';
    const wornAt = String(body.wornAt || new Date().toISOString());
    const note = String(body.note || '');
    if (!itemId) return { ok: false, error: 'Missing itemId' };

    const logSheet = getSheet_('WearLogs');
    const existingLog = findRowById_(logSheet, SHEET_SCHEMAS.WearLogs, logId);
    if (existingLog) {
      return { ok: true, deduplicated: true, logId: logId };
    }

    logSheet.appendRow([logId, itemId, outfitId, wornAt, note]);

    const itemSheet = getSheet_('Items');
    const headers = SHEET_SCHEMAS.Items;
    const found = findRowById_(itemSheet, headers, itemId);
    if (found) {
      const wearCol = headers.indexOf('wear_count') + 1;
      const lastCol = headers.indexOf('last_worn') + 1;
      const updCol = headers.indexOf('updated_at') + 1;
      const nextCount = Number(found.values[headers.indexOf('wear_count')] || 0) + 1;
      itemSheet.getRange(found.rowIndex, wearCol).setValue(nextCount);
      itemSheet.getRange(found.rowIndex, lastCol).setValue(wornAt);
      itemSheet.getRange(found.rowIndex, updCol).setValue(new Date().toISOString());
    }

    return { ok: true, logId: logId };
  } finally {
    lock.releaseLock();
  }
}

function handleWearUndo_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const logId = String(body.logId || '');
    const itemId = String(body.itemId || '');
    if (!logId || !itemId) return { ok: false, error: 'Missing logId or itemId' };

    const logSheet = getSheet_('WearLogs');
    const foundLog = findRowById_(logSheet, SHEET_SCHEMAS.WearLogs, logId);
    if (foundLog) {
      logSheet.deleteRow(foundLog.rowIndex);
    }

    const itemSheet = getSheet_('Items');
    const headers = SHEET_SCHEMAS.Items;
    const found = findRowById_(itemSheet, headers, itemId);
    if (found) {
      const wearCol = headers.indexOf('wear_count') + 1;
      const lastCol = headers.indexOf('last_worn') + 1;
      const updCol = headers.indexOf('updated_at') + 1;
      const prevCount = Number(body.previousWearCount || 0);
      const prevLast = body.previousLastWorn ? String(body.previousLastWorn) : '';
      itemSheet.getRange(found.rowIndex, wearCol).setValue(prevCount);
      itemSheet.getRange(found.rowIndex, lastCol).setValue(prevLast);
      itemSheet.getRange(found.rowIndex, updCol).setValue(new Date().toISOString());
    }

    return { ok: true };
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
      wear_count: o.wearCount !== undefined ? Number(o.wearCount) : Number(existing.wear_count || 0),
      last_worn: o.lastWorn !== undefined ? o.lastWorn || '' : existing.last_worn ? String(existing.last_worn) : '',
      created_at: existing.created_at ? String(existing.created_at) : String(o.createdAt || now),
      updated_at: now,
    };

    const values = headers.map(function (h) { return obj[h]; });
    if (found) {
      sheet.getRange(found.rowIndex, 1, 1, headers.length).setValues([values]);
    } else {
      sheet.appendRow(values);
    }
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
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const outfitId = String(body.outfitId || '');
    const wornAt = String(body.wornAt || new Date().toISOString());
    const entries = Array.isArray(body.entries) ? body.entries : [];
    const outfitSheet = getSheet_('Outfits');
    const oHeaders = SHEET_SCHEMAS.Outfits;
    const foundOutfit = findRowById_(outfitSheet, oHeaders, outfitId);
    const outfitName = foundOutfit ? String(foundOutfit.values[oHeaders.indexOf('name')] || '') : '';

    const logSheet = getSheet_('WearLogs');
    const itemSheet = getSheet_('Items');
    const iHeaders = SHEET_SCHEMAS.Items;
    let addedAny = false;

    for (let i = 0; i < entries.length; i++) {
      const logId = String(entries[i].logId || Utilities.getUuid());
      const itemId = String(entries[i].itemId || '');
      if (!itemId) continue;
      if (findRowById_(logSheet, SHEET_SCHEMAS.WearLogs, logId)) continue;
      logSheet.appendRow([logId, itemId, outfitId, wornAt, outfitName]);
      addedAny = true;
      const foundItem = findRowById_(itemSheet, iHeaders, itemId);
      if (foundItem) {
        const wcCol = iHeaders.indexOf('wear_count') + 1;
        const lwCol = iHeaders.indexOf('last_worn') + 1;
        const uCol = iHeaders.indexOf('updated_at') + 1;
        itemSheet.getRange(foundItem.rowIndex, wcCol).setValue(Number(foundItem.values[wcCol - 1] || 0) + 1);
        itemSheet.getRange(foundItem.rowIndex, lwCol).setValue(wornAt);
        itemSheet.getRange(foundItem.rowIndex, uCol).setValue(new Date().toISOString());
      }
    }

    if (foundOutfit && addedAny) {
      const owcCol = oHeaders.indexOf('wear_count') + 1;
      const olwCol = oHeaders.indexOf('last_worn') + 1;
      const ouCol = oHeaders.indexOf('updated_at') + 1;
      outfitSheet.getRange(foundOutfit.rowIndex, owcCol).setValue(Number(foundOutfit.values[owcCol - 1] || 0) + 1);
      outfitSheet.getRange(foundOutfit.rowIndex, olwCol).setValue(wornAt);
      outfitSheet.getRange(foundOutfit.rowIndex, ouCol).setValue(new Date().toISOString());
    }

    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function handleOutfitWearUndo_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const outfitId = String(body.outfitId || '');
    const entries = Array.isArray(body.entries) ? body.entries : [];
    const logSheet = getSheet_('WearLogs');
    const itemSheet = getSheet_('Items');
    const iHeaders = SHEET_SCHEMAS.Items;
    const now = new Date().toISOString();

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const foundLog = findRowById_(logSheet, SHEET_SCHEMAS.WearLogs, String(e.logId || ''));
      if (foundLog) logSheet.deleteRow(foundLog.rowIndex);
      const foundItem = findRowById_(itemSheet, iHeaders, String(e.itemId || ''));
      if (foundItem) {
        itemSheet.getRange(foundItem.rowIndex, iHeaders.indexOf('wear_count') + 1).setValue(Number(e.previousWearCount || 0));
        itemSheet.getRange(foundItem.rowIndex, iHeaders.indexOf('last_worn') + 1).setValue(e.previousLastWorn || '');
        itemSheet.getRange(foundItem.rowIndex, iHeaders.indexOf('updated_at') + 1).setValue(now);
      }
    }

    const outfitSheet = getSheet_('Outfits');
    const oHeaders = SHEET_SCHEMAS.Outfits;
    const foundOutfit = findRowById_(outfitSheet, oHeaders, outfitId);
    if (foundOutfit) {
      outfitSheet.getRange(foundOutfit.rowIndex, oHeaders.indexOf('wear_count') + 1).setValue(Number(body.previousOutfitWearCount || 0));
      outfitSheet.getRange(foundOutfit.rowIndex, oHeaders.indexOf('last_worn') + 1).setValue(body.previousOutfitLastWorn || '');
      outfitSheet.getRange(foundOutfit.rowIndex, oHeaders.indexOf('updated_at') + 1).setValue(now);
    }

    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function handleStyleList_() {
  const rows = readTable_('StyleRequests')
    .map(rowToStyleRequest_)
    .sort(function (a, b) { return b.createdAt.localeCompare(a.createdAt); })
    .slice(0, 20);
  return { ok: true, requests: rows };
}

function handleStyleCreate_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const prompt = String(body.prompt || '').trim();
    if (!prompt) return { ok: false, error: 'Missing style prompt' };
    const weather = body.weather || null;
    const now = new Date().toISOString();
    const id = String(body.id || Utilities.getUuid());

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
          .map(rowToGarment_)
          .filter(function (g) { return !g.archived; });
        const validIds = {};
        for (let i = 0; i < activeItems.length; i++) {
          validIds[activeItems[i].id] = true;
        }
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
                  return validIds[String(id)];
                }),
                reason: String(o.reason || ''),
              };
            })
            .filter(function (o) { return o.itemIds.length > 0; });
          if (outfits.length > 0) {
            status = 'done';
            answeredAt = new Date().toISOString();
          }
        }
      } catch (e) {
        // Leave row pending for Antigravity queue if external AI call fails
      }
    }

    const sheet = getSheet_('StyleRequests');
    sheet.appendRow([
      id,
      prompt,
      weather ? JSON.stringify(weather) : '',
      status,
      JSON.stringify(outfits),
      now,
      answeredAt,
    ]);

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
  } finally {
    lock.releaseLock();
  }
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

  // Default: Gemini 2.5 Flash (free tier supported via Google AI Studio; override via AI_MODEL)
  const geminiModel = modelOverride || 'gemini-2.5-flash';
  const url =
    'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(geminiModel) +
    ':generateContent?key=' +
    encodeURIComponent(apiKey);
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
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
      name: String(a.name || existing.name || ''),
      category: String(a.category || existing.category || 'Tops'),
      subcategory: String(a.subcategory || existing.subcategory || ''),
      brand: String(a.brand || existing.brand || ''),
      shop_name: String(a.shopName || existing.shop_name || ''),
      product_url: String(a.productUrl || existing.product_url || ''),
      image_url: String(a.imageUrl || existing.image_url || ''),
      price: a.price !== undefined && a.price !== null ? Number(a.price) : existing.price || '',
      original_price:
        a.originalPrice !== undefined && a.originalPrice !== null
          ? Number(a.originalPrice)
          : existing.original_price || '',
      currency: String(a.currency || existing.currency || ''),
      discount_note: String(a.discountNote || existing.discount_note || ''),
      status: String(a.status || existing.status || 'suggested'),
      checked_at: String(a.checkedAt || existing.checked_at || now),
      created_at: existing.created_at ? String(existing.created_at) : now,
      updated_at: now,
    };

    const values = headers.map(function (h) { return obj[h]; });
    if (found) {
      sheet.getRange(found.rowIndex, 1, 1, headers.length).setValues([values]);
    } else {
      sheet.appendRow(values);
    }
    return { ok: true, acquisition: rowToAcquisition_(obj) };
  } finally {
    lock.releaseLock();
  }
}

function handleAcquisitionsUpdateStatus_(body) {
  return handleAcquisitionsUpsert_({
    acquisition: { id: body.id, status: body.status },
  });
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
          sheet.getRange(i + 2, 2, 1, 2).setValues([[valueStr, now]]);
          return { ok: true, key: key, value: body.value };
        }
      }
    }
    sheet.appendRow([key, valueStr, now]);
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
    if (!sheet) {
      sheet = ss.insertSheet(name);
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    } else if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    }
  });
}

function getSheet_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(name);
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
    dominantHex: String(r.dominant_hex || '#808080'),
    dominantLuminance: Number(r.dominant_luminance || 0.25),
    manualOrder: hasManual ? Number(manualRaw) : undefined,
    wearCount: Number(r.wear_count || 0),
    lastWorn: r.last_worn ? String(r.last_worn) : null,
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
    lastWorn: r.last_worn ? String(r.last_worn) : null,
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
    productUrl: String(r.product_url || ''),
    imageUrl: String(r.image_url || ''),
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
