import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { makeBackend } from './gas-mock.mjs';

const CODE = fileURLToPath(new URL('../backend/Code.gs', import.meta.url));
const T1 = '2026-12-01T05:00:00.000Z';
const T2 = '2026-12-02T05:00:00.000Z';
const seed = (be, item = {}) =>
  be.cli('item.upsert', { item: { id: 'i1', name: 'Tee', category: 'Tops', ...item } });
const items = (be) => be.cli('bootstrap').items;

// Text stays text
for (const size of ['10-12', '032', '=1+1']) {
  const be = makeBackend(CODE);
  seed(be, { size });
  assert.equal(items(be)[0].size, size);
}

// Undo on one device keeps a wear from another; 1 wear per piece per local day; derived counts
{
  const be = makeBackend(CODE);
  seed(be, { initialWears: 5 });
  be.cli('wear.log', { logId: 'A', itemId: 'i1', wornAt: T1, wornOn: '2026-12-01' });
  be.cli('wear.log', { logId: 'B', itemId: 'i1', wornAt: T2, wornOn: '2026-12-02' });
  be.cli('wear.log', { logId: 'B', itemId: 'i1', wornAt: T2, wornOn: '2026-12-02' }); // retry
  be.cli('wear.log', { logId: 'DUP_DAY', itemId: 'i1', wornAt: T2, wornOn: '2026-12-02' }); // same day blocked
  assert.equal(items(be)[0].wearCount, 7); // 5 initial + 2 logs
  be.cli('wear.undo', { logId: 'A', itemId: 'i1', previousWearCount: 5, previousLastWorn: null });
  be.cli('wear.undo', { logId: 'A', itemId: 'i1', previousWearCount: 5, previousLastWorn: null });
  assert.equal(items(be)[0].wearCount, 6);
  be.cli('wear.log', { logId: 'C', itemId: 'i1', wornAt: T1, wornOn: '2026-11-30' });
  assert.equal(items(be)[0].lastWorn, '2026-12-02');
}

// Soft-delete preserves row + hides from bootstrap; original_file_id stored; weekly backup prunes to 8
{
  const be = makeBackend(CODE);
  be.cli('item.upsert', {
    item: { id: 'soft1', name: 'Coat', category: 'Outerwear', acquiredOn: '2026-12-20' },
    originalBase64: 'eA==',
    originalExt: 'jpg',
  });
  const boot1 = be.cli('bootstrap');
  assert.ok(boot1.items[0].originalFileId);
  assert.equal(boot1.items[0].acquiredOn, '2026-12-20');
  be.cli('item.delete', { itemId: 'soft1' });
  assert.equal(items(be).length, 0);
  assert.equal(be.sheets.Items.rows.length, 2, 'Soft-delete keeps row in sheet');
  be.ctx.setupCloset();
  assert.equal(String(be.cli('preferences.get').preferences.schema_version), '3');
  for (let i = 0; i < 10; i++) be.ctx.runWeeklyBackup();
  const liveBackups = Object.values(be.files).filter((f) => f.folderId === 'backups-folder' && !f.trashed);
  assert.equal(liveBackups.length, 8);
}

// Look counters, retries and undo
{
  const be = makeBackend(CODE);
  seed(be);
  const outfit = { id: 'o1', name: 'Look', itemIds: ['i1'], canvas: [], wearCount: 0 };
  const entries = [{ logId: 'L', itemId: 'i1', previousLastWorn: null }];
  be.cli('outfit.upsert', { outfit });
  be.cli('outfit.wear', { outfitId: 'o1', wornAt: T1, entries });
  be.cli('outfit.wear', { outfitId: 'o1', wornAt: T1, entries });
  be.cli('outfit.upsert', { outfit }); // stale copy from another device
  assert.equal(be.cli('bootstrap').outfits[0].wearCount, 1);
  be.cli('outfit.wearUndo', { outfitId: 'o1', entries, previousOutfitLastWorn: null });
  const after = be.cli('bootstrap');
  assert.deepEqual(
    [after.outfits[0].wearCount, after.items[0].wearCount, after.items[0].lastWorn],
    [0, 0, null],
  );
  assert.equal(after.wearLogs.length, 0);
}

// Late edits do not bring back a deleted piece
{
  const be = makeBackend(CODE);
  seed(be);
  be.cli('item.delete', { itemId: 'i1' });
  be.cli('item.update', { itemId: 'i1', patch: { notes: 'late' } });
  assert.equal(items(be).length, 0);
}

// A session can only trash files inside the closet folder; guessing is capped
{
  const be = makeBackend(CODE);
  const { sessionToken } = be.raw({ action: 'auth.unlock', passphrase: 'pass' });
  be.drive.addFile('PRIVATE', 'another-folder');
  be.raw({
    action: 'item.upsert',
    sessionToken,
    item: { id: 'z', thumbFileId: 'PRIVATE' },
    thumbBase64: 'eA==',
  });
  assert.equal(be.files.PRIVATE.trashed, false);
  for (let i = 0; i < 10; i++) be.raw({ action: 'auth.unlock', passphrase: `guess${i}` });
  assert.match(be.raw({ action: 'auth.unlock', passphrase: 'pass' }).error, /Too many/);
  assert.equal(be.raw({ action: 'ping' }).code, 'UNAUTHORIZED');
  assert.equal(be.raw({ action: 'ping', sessionToken }).ok, true);
}

// AI stylist: not under the lock, incomplete looks dropped, retries answered once
{
  const looks = [
    { title: 'Two shoes', itemIds: ['s1', 's2'], reason: '' },
    { title: 'Whole look', itemIds: ['t', 'b', 's1', 'invented'], reason: '' },
  ];
  const reply = { candidates: [{ content: { parts: [{ text: JSON.stringify(looks) }] } }] };
  const be = makeBackend(CODE, {
    AI_API_KEY: 'secret',
    __ai: () => ({ getContentText: () => JSON.stringify(reply) }),
  });
  for (const [id, category] of [['t', 'Tops'], ['b', 'Bottoms'], ['s1', 'Shoes'], ['s2', 'Shoes']]) {
    be.cli('item.upsert', { item: { id, name: id, category } });
  }
  const res = be.cli('style.create', { id: 'r1', prompt: 'dinner' });
  be.cli('style.create', { id: 'r1', prompt: 'dinner' });
  assert.deepEqual(res.request.outfits.map((o) => o.itemIds), [['t', 'b', 's1']]);
  assert.equal(be.cli('style.list').requests.length, 1);
  assert.equal(be.stats.fetchWhileLocked, false);
  assert.ok(!be.stats.lastFetch.u.includes('secret'));
}

console.log('BACKEND CHECKS PASSED (Code.gs against in-memory Sheets and Drive)');
