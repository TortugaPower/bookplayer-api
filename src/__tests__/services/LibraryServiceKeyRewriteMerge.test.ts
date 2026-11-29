import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { LibraryService } from '../../services/LibraryService';
import {
  getTestTransaction,
  mockLoggerService,
  createTestUser,
  createTestLibraryItem,
  createTestExternalResource,
  createTestMerge,
} from '../setup';

/**
 * Same-name merges on key rewrites (docs/same-name-merges.md, step 3). A move,
 * rename, folder_in_out or upload-as-move that lands an item on a key the same
 * kind of item already holds merges it into that item: the item already there
 * keeps its uuid and title; the arriving one leaves a pointer, and hands over
 * its bookmarks, external links, a more recent play, and its file when the
 * survivor has none. When both have a file, the arriving copy's is deleted once
 * the transaction commits.
 */
const SURVIVOR = '11111111-1111-4111-8111-111111111111';
const MOVER = '22222222-2222-4222-8222-222222222222';
const FOLDER = '33333333-3333-4333-8333-333333333333';
const EARLIER = '44444444-4444-4444-8444-444444444444';

describe('LibraryService — merging on key rewrites', () => {
  let service: LibraryService;
  let deleteFileMock: jest.Mock;

  beforeEach(() => {
    service = new LibraryService();
    (service as any).db = getTestTransaction();
    (service as any)._libraryDB.db = getTestTransaction();
    (service as any)._libraryDB._logger = mockLoggerService;
    (service as any)._logger = mockLoggerService;
    deleteFileMock = jest.fn(async () => true);
    (service as any)._storage = {
      moveFile: jest.fn(async () => true),
      fileExists: jest.fn(async () => false),
      deleteFile: deleteFileMock,
      getPresignedUrl: jest.fn(async () => ({ url: 'https://signed', expires_in: 60 })),
    };
    (service as any)._prefix = { getPrefix: jest.fn(async () => 'test-prefix') };
    mockLoggerService.log.mockClear();
  });

  // A book "Dune.m4b" at the root (the mover) and another "Dune.m4b" already in
  // "Sci-Fi" (the survivor); the app moves its copy into "Sci-Fi"
  async function seed() {
    const trx = getTestTransaction();
    const user = await createTestUser(trx);
    const folder = await createTestLibraryItem(trx, {
      user_id: user.id_user,
      key: 'Sci-Fi',
      type: 0,
      uuid: FOLDER,
    });
    const survivor = await createTestLibraryItem(trx, {
      user_id: user.id_user,
      key: 'Sci-Fi/Dune.m4b',
      uuid: SURVIVOR,
      source_path: 'root/survivor_Dune.m4b',
    });
    const mover = await createTestLibraryItem(trx, {
      user_id: user.id_user,
      key: 'Dune.m4b',
      uuid: MOVER,
      source_path: 'root/mover_Dune.m4b',
    });
    return { trx, user, folder, survivor, mover };
  }

  const row = (id: number) =>
    getTestTransaction()('library_items').where({ id_library_item: id }).first();

  it('merges a moved book into the same book already in the destination', async () => {
    const { trx, user, survivor, mover } = await seed();

    const { moved, conflicts } = await service.moveLibraryObjectByUuid(user as any, {
      // iOS sends uuids uppercase: the reply answers in that spelling
      origin: MOVER.toUpperCase(),
      destination: FOLDER,
    });

    expect(moved).toEqual([]);
    expect(conflicts).toEqual([{ key: MOVER.toUpperCase(), uuid: SURVIVOR }]);
    const survivorAfter = await row(survivor.id_library_item);
    const moverAfter = await row(mover.id_library_item);
    expect(survivorAfter).toEqual(expect.objectContaining({ active: true, key: 'Sci-Fi/Dune.m4b', uuid: SURVIVOR }));
    expect(moverAfter).toEqual(expect.objectContaining({ active: false, key: 'Dune.m4b', uuid: null }));
    const pointer = await trx('library_item_merges').where({ user_id: user.id_user, merged_uuid: MOVER }).first();
    expect(pointer.into_item_id).toBe(survivor.id_library_item);
  });

  it('takes the mover listening state only when it was played later', async () => {
    const { trx, user, survivor, mover } = await seed();
    await trx('library_items')
      .where({ id_library_item: survivor.id_library_item })
      .update({ actual_time: '100', percent_completed: 5, last_play_date: 1000 });
    await trx('library_items')
      .where({ id_library_item: mover.id_library_item })
      .update({ actual_time: '900', percent_completed: 60, last_play_date: 2000 });

    await service.moveLibraryObjectByUuid(user as any, { origin: MOVER, destination: FOLDER });

    const after = await row(survivor.id_library_item);
    expect(Number(after.actual_time)).toBe(900);
    expect(Number(after.last_play_date)).toBe(2000);
  });

  it('keeps the survivor listening state when it was played later', async () => {
    const { trx, user, survivor, mover } = await seed();
    await trx('library_items')
      .where({ id_library_item: survivor.id_library_item })
      .update({ actual_time: '100', last_play_date: 3000 });
    await trx('library_items')
      .where({ id_library_item: mover.id_library_item })
      .update({ actual_time: '900', last_play_date: 2000 });

    await service.moveLibraryObjectByUuid(user as any, { origin: MOVER, destination: FOLDER });

    const after = await row(survivor.id_library_item);
    expect(Number(after.actual_time)).toBe(100);
  });

  it('moves bookmarks over, keeping the survivor\'s at the same time', async () => {
    const { trx, user, survivor, mover } = await seed();
    await trx('bookmarks').insert([
      { library_item_id: survivor.id_library_item, time: 60, note: 'survivor at 60', active: true },
      { library_item_id: mover.id_library_item, time: 60, note: 'mover at 60', active: true },
      { library_item_id: mover.id_library_item, time: 120, note: 'mover at 120', active: true },
    ]);

    await service.moveLibraryObjectByUuid(user as any, { origin: MOVER, destination: FOLDER });

    const notes = (await trx('bookmarks').where({ library_item_id: survivor.id_library_item }).orderBy('time'))
      .map((b) => b.note);
    expect(notes).toEqual(['survivor at 60', 'mover at 120']);
  });

  it('moves active external links over, skipping one the survivor already has', async () => {
    const { trx, user, survivor, mover } = await seed();
    await createTestExternalResource(trx, {
      library_item_id: survivor.id_library_item,
      provider_name: 'jellyfin',
      provider_id: 'shared',
    });
    await createTestExternalResource(trx, {
      library_item_id: mover.id_library_item,
      provider_name: 'jellyfin',
      provider_id: 'shared',
    });
    await createTestExternalResource(trx, {
      library_item_id: mover.id_library_item,
      provider_name: 'hardcover',
      provider_id: 'only-on-mover',
    });

    await service.moveLibraryObjectByUuid(user as any, { origin: MOVER, destination: FOLDER });

    const links = (await trx('external_resources').where({ library_item_id: survivor.id_library_item, active: true }))
      .map((l) => `${l.provider_name}:${l.provider_id}`)
      .sort();
    expect(links).toEqual(['hardcover:only-on-mover', 'jellyfin:shared']);
  });

  // fileExists by object: the survivor's and the mover's
  const storageHas = (survivor: boolean | null, mover: boolean | null) => {
    (service as any)._storage.fileExists = jest.fn(async ({ key }: { key: string }) => {
      if (key === 'test-prefix/root/survivor_Dune.m4b') return survivor;
      if (key === 'test-prefix/root/mover_Dune.m4b') return mover;
      return false;
    });
  };

  it('deletes the mover file once the survivor file is confirmed in storage', async () => {
    const { user } = await seed();
    storageHas(true, true);

    await service.moveLibraryObjectByUuid(user as any, { origin: MOVER, destination: FOLDER });

    expect(deleteFileMock).toHaveBeenCalledTimes(1);
    expect(deleteFileMock).toHaveBeenCalledWith({ sourceKey: 'test-prefix/root/mover_Dune.m4b' });
  });

  it('keeps the mover file and points the survivor at it when the survivor is marked stored but has no file', async () => {
    // A phantom row: synced with no object behind it. Deleting the mover's
    // copy would lose the only stored one
    const { user, survivor } = await seed();
    storageHas(false, true);

    await service.moveLibraryObjectByUuid(user as any, { origin: MOVER, destination: FOLDER });

    expect(deleteFileMock).not.toHaveBeenCalled();
    const after = await row(survivor.id_library_item);
    expect(after.source_path).toBe('root/mover_Dune.m4b');
    expect(after.synced).toBe(true);
  });

  it('deletes nothing when storage cannot say whether the survivor file is there', async () => {
    const { user, survivor } = await seed();
    storageHas(null, true);

    await service.moveLibraryObjectByUuid(user as any, { origin: MOVER, destination: FOLDER });

    expect(deleteFileMock).not.toHaveBeenCalled();
    expect((await row(survivor.id_library_item)).source_path).toBe('root/survivor_Dune.m4b');
  });

  it('answers a rename merge with the uuid in the spelling the app sent', async () => {
    const trx = getTestTransaction();
    const user = await createTestUser(trx);
    const renamed = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Old', type: 0, uuid: MOVER });
    await createTestLibraryItem(trx, { user_id: user.id_user, key: 'New', type: 0, uuid: SURVIVOR });

    const { conflicts } = await service.renameLibraryObject(user as any, {
      item: await row(renamed.id_library_item),
      newName: 'New',
      sentUuid: MOVER.toUpperCase(),
    });

    expect(conflicts).toEqual([{ key: MOVER.toUpperCase(), uuid: SURVIVOR }]);
  });

  it('gives a survivor without a file the mover file once it is confirmed in storage, and deletes nothing', async () => {
    const { trx, user, survivor } = await seed();
    await trx('library_items').where({ id_library_item: survivor.id_library_item }).update({ synced: false });
    storageHas(false, true);

    await service.moveLibraryObjectByUuid(user as any, { origin: MOVER, destination: FOLDER });

    const after = await row(survivor.id_library_item);
    expect(after.source_path).toBe('root/mover_Dune.m4b');
    expect(after.synced).toBe(true);
    expect(deleteFileMock).not.toHaveBeenCalled();
  });

  it('leaves a survivor without a file waiting for its own upload when the mover is marked stored but has no file', async () => {
    // Marked synced, its device would never upload it again
    const { trx, user, survivor } = await seed();
    await trx('library_items').where({ id_library_item: survivor.id_library_item }).update({ synced: false });
    storageHas(false, false);

    await service.moveLibraryObjectByUuid(user as any, { origin: MOVER, destination: FOLDER });

    const after = await row(survivor.id_library_item);
    expect(after.source_path).toBe('root/survivor_Dune.m4b');
    expect(after.synced).toBe(false);
    expect(deleteFileMock).not.toHaveBeenCalled();
  });

  it('points earlier merges into the mover at the survivor', async () => {
    const { trx, user, survivor, mover } = await seed();
    await createTestMerge(trx, {
      user_id: user.id_user,
      merged_uuid: EARLIER,
      into_item_id: mover.id_library_item,
    });

    await service.moveLibraryObjectByUuid(user as any, { origin: MOVER, destination: FOLDER });

    const earlier = await trx('library_item_merges').where({ user_id: user.id_user, merged_uuid: EARLIER }).first();
    expect(earlier.into_item_id).toBe(survivor.id_library_item);
  });

  it('gives a survivor from before uuids the mover uuid, with no pointer', async () => {
    const { trx, user, survivor } = await seed();
    await trx('library_items').where({ id_library_item: survivor.id_library_item }).update({ uuid: null });

    const { conflicts } = await service.moveLibraryObjectByUuid(user as any, { origin: MOVER, destination: FOLDER });

    expect(conflicts).toEqual([]);
    expect((await row(survivor.id_library_item)).uuid).toBe(MOVER);
    expect(await trx('library_item_merges').where({ user_id: user.id_user })).toEqual([]);
  });

  it('merges a child of an upload-as-move into the same kind already at its new key', async () => {
    // The app moved folder "Old" to "New" locally and re-uploads it at the new
    // path; another device had already put a.m4b in "New"
    const trx = getTestTransaction();
    const user = await createTestUser(trx);
    const folder = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Old', type: 0, uuid: FOLDER });
    const child = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Old/a.m4b', uuid: MOVER });
    const occupant = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'New/a.m4b', uuid: SURVIVOR });

    const { content, conflicts } = await service.putObject({ ...user, subscriptions: [] } as any, {
      relativePath: 'New',
      uuid: FOLDER,
      type: 0,
      title: 'New',
    } as any);

    expect(content.uuid).toBe(FOLDER);
    expect((await row(folder.id_library_item)).key).toBe('New');
    expect(conflicts).toEqual([{ key: MOVER, uuid: SURVIVOR }]);
    expect((await row(child.id_library_item)).active).toBe(false);
    expect((await row(occupant.id_library_item)).active).toBe(true);
  });
});
