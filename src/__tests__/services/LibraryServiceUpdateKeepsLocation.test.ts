import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { LibraryService } from '../../services/LibraryService';
import {
  getTestTransaction,
  mockLoggerService,
  createTestUser,
  createTestLibraryItem,
  createTestMerge,
} from '../setup';

/**
 * `POST /` finds an item and updates its metadata; it never moves it. Every
 * update carries the path the sending device has for the item, and a device
 * that hasn't caught up with a move or rename made on another device still
 * sends the old one. Only /move, /rename and /folder_in_out change where an
 * item lives.
 */
describe('LibraryService.updateObject — the path in an update never moves the item', () => {
  let service: LibraryService;

  beforeEach(() => {
    service = new LibraryService();
    (service as any).db = getTestTransaction();
    (service as any)._libraryDB.db = getTestTransaction();
    (service as any)._libraryDB._logger = mockLoggerService;
    (service as any)._logger = mockLoggerService;
    // Rename relocates no stored file for these rows (each has a source_path),
    // but it still resolves the storage prefix first
    (service as any)._prefix = { getPrefix: jest.fn(async () => 'test-prefix') };
    (service as any)._storage = {
      moveFile: jest.fn(async () => true),
      fileExists: jest.fn(async () => true),
      deleteFile: jest.fn(async () => true),
    };
  });

  const progress = (currentTime: number, playedAt: number) => ({
    currentTime,
    percentCompleted: 50,
    isFinished: false,
    lastPlayDateTimestamp: playedAt,
  });

  const rowOf = (id: number) =>
    getTestTransaction()('library_items').where({ id_library_item: id }).first();

  it('keeps a book in its renamed folder when another device sends progress under the old folder name', async () => {
    const trx = getTestTransaction();
    const user = await createTestUser(trx);
    const folder = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'History', type: 0 });
    const book = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'History/Book.m4b' });

    await service.renameLibraryObject(user as any, {
      item: await rowOf(folder.id_library_item),
      newName: 'Books',
    });
    // The other device still has the book at its old path
    const applied = await service.updateObject(
      user as any,
      'History/Book.m4b',
      progress(1200, 1100) as any,
      book.uuid!,
    );

    expect(applied).toBe(true);
    const after = await rowOf(book.id_library_item);
    expect(after.key).toBe('Books/Book.m4b');
    expect(after.actual_time).toBe('1200');
    expect(after.last_play_date).toBe(1100);
  });

  it('keeps a book in the folder it was moved to when an update names its old folder', async () => {
    const trx = getTestTransaction();
    const user = await createTestUser(trx);
    await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Inbox', type: 0 });
    await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Done', type: 0 });
    const book = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Done/Book.m4b' });

    await service.updateObject(user as any, 'Inbox/Book.m4b', progress(60, 1100) as any, book.uuid!);

    const after = await rowOf(book.id_library_item);
    expect(after.key).toBe('Done/Book.m4b');
    expect(after.actual_time).toBe('60');
  });

  it("keeps a folder with its contents when its update names the folder's old path", async () => {
    // Folders get updates too (totals, last played). Writing the path moved
    // only the folder's own row, leaving its books behind under the new name
    const trx = getTestTransaction();
    const user = await createTestUser(trx);
    const folder = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Books', type: 0 });
    await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Books/Book.m4b' });

    await service.updateObject(
      user as any,
      'History',
      { details: '1 File', lastPlayDateTimestamp: 1100 } as any,
      folder.uuid!,
    );

    const after = await rowOf(folder.id_library_item);
    expect(after.key).toBe('Books');
    expect(after.details).toBe('1 File');
  });

  it('keeps the surviving item where it is when an update comes through a merged uuid', async () => {
    const trx = getTestTransaction();
    const user = await createTestUser(trx);
    const survivor = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Book.m4b' });
    const merged = '6f1c2b0e-1d2a-4b8e-9c3f-0a1b2c3d4e5f';
    await createTestMerge(trx, {
      user_id: user.id_user,
      merged_uuid: merged,
      into_item_id: survivor.id_library_item,
    });

    // The merged device had its copy in a folder of its own
    await service.updateObject(user as any, 'Inbox/Book.m4b', progress(300, 1100) as any, merged);

    const after = await rowOf(survivor.id_library_item);
    expect(after.key).toBe('Book.m4b');
    expect(after.actual_time).toBe('300');
  });

  it('still updates an item found by path, for clients that send no uuid', async () => {
    const trx = getTestTransaction();
    const user = await createTestUser(trx);
    const book = await createTestLibraryItem(trx, { user_id: user.id_user, key: 'Folder/Book.m4b' });

    const applied = await service.updateObject(user as any, 'Folder/Book.m4b', progress(45, 1100) as any);

    expect(applied).toBe(true);
    const after = await rowOf(book.id_library_item);
    expect(after.key).toBe('Folder/Book.m4b');
    expect(after.actual_time).toBe('45');
  });
});
