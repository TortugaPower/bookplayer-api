import { describe, it, expect, beforeEach } from '@jest/globals';
import { LibraryDB } from '../../services/db/LibraryDB';
import { LibraryService } from '../../services/LibraryService';
import {
  getTestTransaction,
  mockLoggerService,
  createTestUser,
  createTestLibraryItem,
} from '../setup';

describe('LibraryDB — clashes on bulk key updates', () => {
  let db: LibraryDB;

  beforeEach(() => {
    db = new LibraryDB();
    (db as any).db = getTestTransaction();
    (db as any)._logger = mockLoggerService;
    mockLoggerService.log.mockClear();
  });

  // Same kind of item at the destination key: the two are one item
  // (docs/same-name-merges.md). The row already there survives with its uuid;
  // the mover merges into it, deactivated with its uuid nulled and recorded as
  // a pointer.
  async function expectMerged(
    trx: any,
    mover: { id_library_item: number; uuid: string | null },
    occupant: { id_library_item: number; key: string; uuid: string | null },
    result: any,
  ) {
    const moverAfter = await trx('library_items').where({ id_library_item: mover.id_library_item }).first();
    const occupantAfter = await trx('library_items').where({ id_library_item: occupant.id_library_item }).first();
    expect(occupantAfter.active).toBe(true);
    expect(occupantAfter.key).toBe(occupant.key);
    expect(occupantAfter.uuid).toBe(occupant.uuid);
    expect(moverAfter.active).toBe(false);
    expect(moverAfter.uuid).toBeNull();
    expect(result.merges).toEqual([
      expect.objectContaining({
        fromId: mover.id_library_item,
        fromUuid: mover.uuid,
        intoId: occupant.id_library_item,
        pointer: true,
      }),
    ]);
    const pointer = await trx('library_item_merges').where({ merged_uuid: mover.uuid }).first();
    expect(pointer.into_item_id).toBe(occupant.id_library_item);
  }

  describe('moveFiles', () => {
    it('merges a mover into the same kind of item already at its destination key', async () => {
      // moveFiles(origin='Foo', destination='Bar') nests Foo inside Bar, so
      // `Foo/book.m4b` heads to `Bar/Foo/book.m4b`, which another book holds.
      const trx = getTestTransaction();
      const user = await createTestUser(trx);
      const mover = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Foo/book.m4b' });
      const occupant = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Bar/Foo/book.m4b' });

      const result = await db.moveFiles(user.id_user, 'Foo', 'Bar', trx);

      await expectMerged(trx, mover, occupant, result);
    });

    it('keeps the mover and deactivates the occupant when a book meets a folder', async () => {
      // A book and a container are never one item: moves keep their
      // pre-merge rule, the mover wins
      const trx = getTestTransaction();
      const user = await createTestUser(trx);
      const mover = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Foo/X' });
      const occupant = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Bar/Foo/X', type: 0 });

      const result = await db.moveFiles(user.id_user, 'Foo', 'Bar', trx);

      const moverAfter = await trx('library_items').where({ id_library_item: mover.id_library_item }).first();
      const occupantAfter = await trx('library_items').where({ id_library_item: occupant.id_library_item }).first();
      expect(moverAfter.key).toBe('Bar/Foo/X');
      expect(moverAfter.active).toBe(true);
      expect(occupantAfter.active).toBe(false);
      expect(occupantAfter.uuid).toBeNull();
      expect(result.merges).toEqual([]);
    });

    it('leaves non-colliding destination rows untouched', async () => {
      const trx = getTestTransaction();
      const user = await createTestUser(trx);

      const mover = await createTestLibraryItem(trx, {
        user_id: user.id_user,
        key: 'Foo/book.m4b',
      });
      const sibling = await createTestLibraryItem(trx, {
        user_id: user.id_user,
        key: 'Bar/other.m4b',
      });

      await db.moveFiles(user.id_user, 'Foo', 'Bar', trx);

      const moverAfter = await trx('library_items')
        .where({ id_library_item: mover.id_library_item })
        .first();
      const siblingAfter = await trx('library_items')
        .where({ id_library_item: sibling.id_library_item })
        .first();

      expect(moverAfter.key).toBe('Bar/Foo/book.m4b');
      expect(siblingAfter.active).toBe(true);
      expect(siblingAfter.key).toBe('Bar/other.m4b');
    });
  });

  describe('renameFiles', () => {
    it('merges a renamed child into the same kind of item at its new key', async () => {
      // renameFiles(origin='Foo', destination='Bar') REPLACES the prefix:
      // `Foo/book.m4b` → `Bar/book.m4b`, which another book holds
      const trx = getTestTransaction();
      const user = await createTestUser(trx);
      const mover = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Foo/book.m4b' });
      const occupant = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Bar/book.m4b' });

      const result = await db.renameFiles(user.id_user, 'Foo', 'Bar', trx);

      await expectMerged(trx, mover, occupant, result);
    });
  });

  describe('moveFilesUp', () => {
    it('merges a promoted child into the same kind of item in the parent', async () => {
      // moveFilesUp removes one path segment: `Foo/book.m4b` → `book.m4b`
      const trx = getTestTransaction();
      const user = await createTestUser(trx);
      const mover = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Foo/book.m4b' });
      const occupant = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'book.m4b' });

      const result = await db.moveFilesUp(user.id_user, 'Foo', trx);

      await expectMerged(trx, mover, occupant, result);
    });
  });
});

describe('LibraryService.moveLibraryObject — destination-folder insert guard', () => {
  let service: LibraryService;

  beforeEach(() => {
    service = new LibraryService();
    // Route the service's own this.db.transaction() through the test trx so
    // the service's nested commit/rollback only releases a savepoint and the
    // outer test transaction still rolls everything back in afterEach.
    (service as any).db = getTestTransaction();
    (service as any)._libraryDB.db = getTestTransaction();
    (service as any)._libraryDB._logger = mockLoggerService;
    mockLoggerService.log.mockClear();
  });

  it('does not create an additional destination folder row when one already exists', async () => {
    // The original bug: when an existing duplicate set of destination folders
    // existed at the same key, the `length !== 1` guard treated >1 as "no
    // folder, create one" — adding a third row, then a fourth, etc. The fix
    // is `length === 0` so we only insert when truly absent.
    //
    // The pre-fix data shape (multiple active rows at the same key) is now
    // structurally impossible thanks to the partial unique index added in
    // 20260517055535_library_items_key_unique. So this test exercises the
    // remaining reachable scenario: exactly one folder already exists, and
    // the service must NOT add a second one.
    const trx = getTestTransaction();
    const user = await createTestUser(trx);

    await createTestLibraryItem(trx, {
      user_id: user.id_user,
      key: 'Foo',
      type: 0,
    });
    await createTestLibraryItem(trx, {
      user_id: user.id_user,
      key: 'book.m4b',
      type: 2,
    });

    await service.moveLibraryObject(
      { id_user: user.id_user, email: user.email } as any,
      { origin: 'book.m4b', destination: 'Foo' },
    );

    const destinationFolderCount = await trx('library_items')
      .where({ user_id: user.id_user, key: 'Foo', active: true })
      .count<{ count: string }[]>('* as count');

    expect(parseInt(destinationFolderCount[0].count)).toBe(1);

    const movedItem = await trx('library_items')
      .where({ user_id: user.id_user, key: 'Foo/book.m4b', active: true })
      .first();
    expect(movedItem).toBeDefined();
  });
});
