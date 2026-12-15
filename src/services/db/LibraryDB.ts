import { Knex } from 'knex';
import database from '../../database';
import { logger } from '../LoggerService';
import {
  Bookmark,
  ExternalResource,
  ExternalResourceDb,
  ItemMatchPayload,
  KeyRewriteMerge,
  KeyRewriteResult,
  LibraryItemDB,
  LibraryItemMovedDB,
  LibraryItemType,
  MEDIA_SERVER_PROVIDERS,
} from '../../types/user';
import { isValidUUID } from '../../utils';

// Map a snake_case external_resources row to the camelCase wire contract.
export function externalResourceRowToApi(row: ExternalResourceDb): ExternalResource {
  return {
    providerName: row.provider_name,
    providerId: row.provider_id,
    syncStatus: row.sync_status,
    lastSyncedAt: row.last_synced_at,
    processedFile: row.processed_file,
    hostId: row.host_id ?? null,
  };
}

// Map the camelCase wire contract to a snake_case row for insert.
function externalResourceToRow(
  resource: ExternalResource,
  libraryItemId: number,
): Omit<ExternalResourceDb, 'id' | 'active' | 'created_at' | 'updated_at'> {
  return {
    library_item_id: libraryItemId,
    provider_name: resource.providerName,
    provider_id: resource.providerId,
    sync_status: resource.syncStatus,
    last_synced_at: resource.lastSyncedAt,
    processed_file: resource.processedFile,
    host_id: resource.hostId ?? null,
  };
}

export class LibraryDB {
  private readonly _logger = logger;
  private db = database;

  async getAllKeys(user_id: number, trx?: Knex.Transaction): Promise<string[]> {
    try {
      const db = trx || this.db;
      const objects = await db('library_items as li')
        .where({ user_id, active: true, synced: true })
        .orderBy('key', 'asc');
      return objects.map((item) => item.key);
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.getAllKeys',
        message: err.message,
        data: { user_id },
      });
      return null;
    }
  }

  /**
   * Every row of the user's, active or deleted, holding one of these uuids.
   * Anything that isn't a uuid is skipped: the list becomes a Postgres array
   * literal, cast to uuid[]. `null` means the query failed.
   *
   * The list is the client's whole library and has no size cap, so it goes in
   * as ONE array parameter: `whereIn` binds a parameter per uuid, and Postgres
   * refuses a query with more than 65,535. The active and deleted halves are
   * separate branches so each is served by its partial index
   * (`library_items_uuid_user_unique`, `library_items_uuid_user_inactive`), in
   * one UNION ALL statement so both read the same snapshot: a row changing state
   * between two statements would show up in neither.
   *
   * A merged uuid (docs/same-name-merges.md) has no row of its own, so it stays
   * unknown to `/status` on purpose, unlike the item lookups: both apps' missing-
   * items pass then matches the item by path and takes the survivor's uuid.
   */
  async getItemsByUuids(
    user_id: number,
    uuids: string[],
    trx?: Knex.Transaction,
  ): Promise<Pick<LibraryItemDB, 'uuid' | 'active' | 'type' | 'synced'>[] | null> {
    const valid = uuids.filter((uuid) => isValidUUID(uuid));
    if (valid.length === 0) return [];
    try {
      const db = trx || this.db;
      const uuidArray = `{${valid.join(',')}}`;
      const half = (query: Knex.QueryBuilder, active: boolean) =>
        query
          .select('uuid', 'active', 'type', 'synced')
          .from('library_items')
          .where({ user_id, active })
          .whereRaw('uuid = ANY(?::uuid[])', [uuidArray]);
      return await half(db.queryBuilder(), true).unionAll(function (this: Knex.QueryBuilder) {
        half(this, false);
      }, true);
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.getItemsByUuids',
        message: err.message,
        data: { user_id, count: uuids.length },
      });
      return null;
    }
  }

  /** `null` means the query failed; `[]` means nothing matched. Callers that
   *  answer clients must not collapse the two (see LibraryService.requireLookup). */
  async getLibrary(
    user_id: number,
    path: string,
    filter?: { rawFilter?: string; exactly?: boolean },
    trx?: Knex.Transaction,
  ): Promise<LibraryItemDB[] | null> {
    try {
      const db = trx || this.db;
      // An exact match is a key, and keys never end in '/': a client may still
      // send a folder as `Folder/`. Without `exactly` the trailing slash is
      // meaningful (it selects the children), so leave it alone there.
      const target = filter?.exactly ? path.replace(/\/+$/, '') : path;
      const pathNumber = target.split('/').length;
      const query = db('library_items as li')
        .where({ user_id, active: true })
        .whereRaw("array_length(string_to_array(key, '/'), 1) = ?", [pathNumber]);
      // Three shapes reach here:
      //   ''         the library root: every depth-1 row
      //   'Folder/'  a container's children: every depth-2 row under it
      //   'Dune'     one item: exactly that key
      // The last one used to be `like 'Dune%'`, which also returned `Dune-1`
      // and `Dune.m4b`; a single-item lookup is an equality (and lets the
      // planner use the (user_id, key) partial unique index).
      const isRoot = target === '';
      if (filter?.exactly || (!isRoot && !target.endsWith('/'))) {
        query.where('key', target);
      } else {
        // The prefix is a literal key, not a pattern: a folder named `A_B` or
        // `100%` must not also match `AxB/…` or `100 percent/…` at the same
        // depth. Backslash is PostgreSQL's default LIKE escape character, so no
        // ESCAPE clause (and no dependency on standard_conforming_strings).
        query.whereRaw('key like ?', [`${LibraryDB.escapeLikePrefix(target)}%`]);
      }
      const objects = await query
        .andWhere((builder) => {
          if (!!filter?.rawFilter) {
            builder.whereRaw(filter?.rawFilter);
          } else {
            builder.where(true);
          }
        })
        .orderBy('order_rank', 'asc');
      return objects;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.getLibrary',
        message: err.message,
        data: { user_id, path, filter },
      });
      return null;
    }
  }

  /**
   * `null` means the query failed; `[]` means no such uuid for this user.
   *
   * A uuid with no active row of its own may have been merged into another
   * item (docs/same-name-merges.md): it then resolves to the item it merged
   * into, so every request naming the old uuid lands on the merged item.
   */
  async getLibraryByUuid(
    user_id: number,
    uuid: string,
    filter?: { rawFilter?: string; exactly?: boolean },
    trx?: Knex.Transaction,
  ): Promise<LibraryItemDB[] | null> {
    try {
      const db = trx || this.db;
      const withFilter = (builder: Knex.QueryBuilder) => {
        if (!!filter?.rawFilter) {
          builder.whereRaw(filter?.rawFilter);
        } else {
          builder.where(true);
        }
      };
      const objects = await db('library_items as li')
        .where({ user_id, active: true, uuid })
        .andWhere(withFilter)
        .orderBy('order_rank', 'asc');
      if (objects.length > 0) return objects;

      const survivorId = await this.mergedInto(user_id, uuid, db);
      if (survivorId === undefined) return objects;
      return await db('library_items as li')
        .where({ user_id, active: true, id_library_item: survivorId })
        .andWhere(withFilter)
        .orderBy('order_rank', 'asc');
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.getLibraryByUuid',
        message: err.message,
        data: { user_id, uuid, filter },
      });
      return null;
    }
  }

  /**
   * The row id a merged uuid now names (docs/same-name-merges.md), or
   * `undefined` when the uuid was never merged. Throws on a failed read, for
   * the caller's own catch.
   */
  private async mergedInto(
    user_id: number,
    uuid: string,
    db: Knex | Knex.Transaction,
  ): Promise<number | undefined> {
    const pointer = await db('library_item_merges')
      .where({ user_id, merged_uuid: uuid })
      .first('into_item_id');
    return pointer?.into_item_id;
  }

  /**
   * Whether the user once had this item and deleted it: a soft-deleted row
   * with that uuid (or, without one, that key). `null` means the query failed.
   * The uuid lookup is served by `library_items_uuid_user_inactive`, the key
   * lookup by `library_items_key_index` (both declared in migration
   * 20260924120000).
   *
   * A merged uuid has no row of its own: it counts as deleted when the item it
   * merged into was deleted (docs/same-name-merges.md).
   */
  async hasDeletedItem(
    user_id: number,
    ref: { uuid?: string; key?: string },
    trx?: Knex.Transaction,
  ): Promise<boolean | null> {
    try {
      const db = trx || this.db;
      const byUuid = isValidUUID(ref.uuid);
      const query = db('library_items').where({ user_id, active: false });
      if (byUuid) {
        query.where('uuid', ref.uuid);
      } else {
        query.where('key', (ref.key ?? '').replace(/\/+$/, ''));
      }
      const row = await query.first('id_library_item');
      if (row || !byUuid) return !!row;

      const deletedSurvivor = await db('library_item_merges as m')
        .join('library_items as li', 'li.id_library_item', 'm.into_item_id')
        .where({
          'm.user_id': user_id,
          'm.merged_uuid': ref.uuid,
          'li.user_id': user_id,
          'li.active': false,
        })
        .first('li.id_library_item');
      return !!deletedSurvivor;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.hasDeletedItem',
        message: err.message,
        data: { user_id, ref },
      });
      return null;
    }
  }

  async getItemByThumbnail(
    user_id: number,
    thumbnail: string,
    trx?: Knex.Transaction,
  ): Promise<LibraryItemDB> {
    try {
      const db = trx || this.db;
      const item = await db('library_items as li')
        .where({ user_id, active: true, thumbnail })
        .first();
      return item;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.getItemByThumbnail',
        message: err.message,
        data: { user_id, thumbnail },
      });
      return null;
    }
  }

  async deleteLibrary(
    params: {
      user_id: number;
      path: string;
      exactly?: boolean;
      active?: boolean;
    },
    trx?: Knex.Transaction,
  ): Promise<LibraryItemDB[]> {
    try {
      const { user_id, path, exactly, active } = params;
      const db = trx || this.db;
      const objectsDeleted = await db('library_items as li')
        .update({ active: false })
        .where({ user_id, active: active === false ? active : true })
        .whereRaw(...LibraryDB.selfAndChildrenMatch(path, exactly))
        .returning('*');
      return objectsDeleted;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.deleteLibrary',
        message: err.message,
        data: params,
      });
      return null;
    }
  }

  async deleteLibraryByUuid(
    params: {
      user_id: number;
      uuid: string;
      exactly?: boolean;
      active?: boolean;
    },
    trx?: Knex.Transaction,
  ): Promise<LibraryItemDB[]> {
    try {
      const { user_id, uuid, active, exactly } = params;
      if (!isValidUUID(uuid)) throw Error(`Invalid UUID ${uuid}. Wrong format`);
      const db = trx || this.db;
      // Through getLibraryByUuid so a merged uuid deletes the item it merged into
      const found = await this.getLibraryByUuid(user_id, uuid, undefined, trx);
      if (found === null) throw Error('Could not look up the item to delete');
      const targetItem = found[0];

      if (!targetItem) return [];

      const objectsDeleted = await db('library_items as li')
        .update({ active: false })
        .where({ user_id, active: active === false ? active : true })
        .whereRaw(...LibraryDB.selfAndChildrenMatch(targetItem.key, exactly))
        .returning('*');
      return objectsDeleted;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.deleteLibraryByUuid',
        message: err.message,
        data: params,
      });
      return null;
    }
  }

  async getNestedObjects(
    user_id: number,
    folderPath: string,
    trx?: Knex.Transaction,
  ): Promise<LibraryItemDB[]> {
    try {
      const db = trx || this.db;
      const nestedObjects = await db
        .raw(
          `
          select id_library_item, key, type
          from library_items
          where user_id=? and active=true and key like ?
      `,
          [user_id, `${LibraryDB.escapeLikePrefix(folderPath)}/%`],
        )
        .then((result) => result.rows);
      return nestedObjects;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.getNestedObjects',
        message: err.message,
        data: { user_id, folderPath },
      });
      return null;
    }
  }

  /// Source-wins merge helper: deactivate any active row whose key matches a key
  /// the movers (rows whose current key matches `originLikePattern`) are about to
  /// rewrite to, excluding the movers themselves. Without this, the partial unique
  /// index on (user_id, key) WHERE active=true would make any subsequent bulk-key
  /// UPDATE fail when the destination subtree overlaps existing rows.
  ///
  /// `newKeySql` is the SQL expression that computes the destination key from the
  /// `removing` array and `removeIndex` scalar (both defined in the inner SELECT).
  /// `newKeyParams` carries any `?` placeholders the expression uses, in order.
  private static escapeLikePrefix(prefix: string): string {
    // Keys routinely contain `_` (a LIKE wildcard); escape so a folder named
    // "My_Books" can't match a sibling "MyXBooks" subtree. Every `key like`
    // in this class builds its pattern through here — a key is a literal, never
    // a pattern. Backslash is PostgreSQL's default LIKE escape character.
    return prefix.replace(/[\\%_]/g, (m) => `\\${m}`);
  }

  /**
   * SQL + bindings matching the row whose key IS `prefix` and, unless
   * `exactly`, its true descendants (`prefix/...`). Both halves are literal:
   * a `/`-less prefix must not take a sibling (`Dune` vs `Dune-1/…`, the
   * app's own de-duplication suffix; `The Life` vs `The Life with….mp3`) and
   * wildcards must not widen it (`A_B` vs `AxB/…`). The destructive queries
   * key on this — an over-match here soft-deletes rows AND removes their S3
   * objects.
   */
  private static selfAndChildrenMatch(
    prefix: string,
    exactly?: boolean,
  ): [string, string[]] {
    // Callers pass client paths as-is; a folder may arrive as `Folder/`. Keys
    // never end in `/`, so without this the pattern would match nothing and a
    // delete would be reported as done while the rows stayed active.
    const key = prefix.replace(/\/+$/, '');
    if (exactly) return ['key = ?', [key]];
    return [
      '(key = ? or key like ?)',
      [key, `${LibraryDB.escapeLikePrefix(key)}/%`],
    ];
  }

  /**
   * The single subtree key-rewrite primitive: relocate every active row under
   * `oldPrefix/` (and, with `includeSelf`, the row whose key IS `oldPrefix`)
   * to the same position under `newPrefix`. All move/rename/promote flows are
   * prefix replacements, so they all funnel through here — this is the only
   * place that builds the match set (wildcard-escaped, '/'-boundary-correct:
   * same-prefix siblings like "Series 2" are never captured by "Series").
   *
   * When a row's new key is already held by an active row (the occupant):
   * - the same kind of item (two books, or two containers: folders and bound
   *   books) are one item (docs/same-name-merges.md): the occupant survives and
   *   the mover merges into it (`mergeRowInto`). The mover's children are
   *   movers too, so a container's contents merge one level down in the same
   *   pass;
   * - a book and a container can't be one item, so `crossKindWinner` keeps
   *   what each caller did before merges: 'mover' (moves, renames,
   *   folder_in_out) deactivates the occupant, 'occupant' (upload-as-move)
   *   deactivates the mover. Deactivation nulls the uuid to free both partial
   *   unique indexes, matching the dedupe migration.
   *
   * Returns the rewritten rows including `old_key`, and the merges. Throws on
   * error — run it inside a transaction that rolls back as a unit; public
   * wrappers keep their catch/log/null contracts.
   */
  private async rewriteKeyPrefix(
    user_id: number,
    oldPrefix: string,
    newPrefix: string,
    opts: { includeSelf: boolean; crossKindWinner: 'mover' | 'occupant' },
    db: Knex | Knex.Transaction,
  ): Promise<KeyRewriteResult> {
    if (opts.includeSelf && newPrefix === '') {
      throw new Error('rewriteKeyPrefix: includeSelf requires a non-empty newPrefix');
    }

    const escapedChildPattern = `${LibraryDB.escapeLikePrefix(oldPrefix)}/%`;

    // Children keep everything after the old prefix; an empty newPrefix also
    // swallows the separator so promote-to-root never yields a leading '/'.
    const childKeySql =
      newPrefix === ''
        ? `substr(key, length(cast(? as text)) + 2)`
        : `concat(cast(? as text), substr(key, length(cast(? as text)) + 1))`;
    const childKeyParams =
      newPrefix === '' ? [oldPrefix] : [newPrefix, oldPrefix];

    const matchSql = opts.includeSelf
      ? `(key = cast(? as text) or key like ? escape '\\')`
      : `key like ? escape '\\'`;
    const matchParams = opts.includeSelf
      ? [oldPrefix, escapedChildPattern]
      : [escapedChildPattern];

    const moversSql = `
      select id_library_item, key as old_key,
             case when key = cast(? as text) then cast(? as text)
                  else ${childKeySql} end as new_key
      from library_items
      where user_id = ? and active = true and ${matchSql}
    `;
    const moversParams = [
      oldPrefix,
      newPrefix,
      ...childKeyParams,
      user_id,
      ...matchParams,
    ];

    const clashes = await db.raw(
      `
      with movers as (${moversSql})
      select m.id_library_item as mover_id, o.id_library_item as occupant_id
      from movers m
      join library_items o
        on o.user_id = ? and o.active = true and o.key = m.new_key
      where o.id_library_item not in (select id_library_item from movers);
      `,
      [...moversParams, user_id],
    );
    const pairs: { mover_id: number; occupant_id: number }[] = clashes.rows;

    const merges: KeyRewriteMerge[] = [];
    if (pairs.length > 0) {
      const rows: LibraryItemDB[] = await db('library_items')
        .where({ user_id })
        .whereIn(
          'id_library_item',
          pairs.flatMap((pair) => [pair.mover_id, pair.occupant_id]),
        );
      const byId = new Map(rows.map((row) => [row.id_library_item, row]));
      const crossKindLosers: number[] = [];
      for (const { mover_id, occupant_id } of pairs) {
        const mover = byId.get(mover_id);
        const occupant = byId.get(occupant_id);
        if (LibraryDB.isBook(mover.type) === LibraryDB.isBook(occupant.type)) {
          merges.push(await this.mergeRowInto(user_id, mover, occupant, db));
        } else {
          crossKindLosers.push(opts.crossKindWinner === 'mover' ? occupant_id : mover_id);
        }
      }
      if (crossKindLosers.length > 0) {
        await db('library_items')
          .where({ user_id, active: true })
          .whereIn('id_library_item', crossKindLosers)
          .update({ active: false, uuid: null, updated_at: db.fn.now() });
      }
    }

    // Merged and deactivated movers are inactive now, so they keep their old key
    const moved = await db.raw(
      `
      with movers as (${moversSql})
      update library_items li
      set key = m.new_key, updated_at = now()
      from movers m
      where li.id_library_item = m.id_library_item and li.active = true
      returning li.id_library_item, li.key, m.old_key, li.type, li.original_filename, li.source_path;
      `,
      moversParams,
    );
    return { moved: moved.rows, merges };
  }

  private static isBook(type: unknown): boolean {
    return parseInt(`${type}`) === parseInt(LibraryItemType.BOOK);
  }

  /** A container's totals as a placeholder folder has them: no duration, no files */
  private static looksEmpty(row: LibraryItemDB): boolean {
    return row.duration === '0' || row.details === '0 Files';
  }

  /**
   * Merges `mover` into `occupant`, the same kind of item at the key the mover
   * was headed to (docs/same-name-merges.md). The occupant survives with its
   * uuid, title and file; from the mover it takes:
   * - every pointer into the mover, and the mover's uuid as a new pointer (or
   *   as its own uuid, when the occupant is a row from before uuids);
   * - its bookmarks and active external links, except where the occupant
   *   already has one at that time / for that provider item;
   * - its listening state, when the mover was played later;
   * - its file, when the occupant has none yet; when both have one, the
   *   mover's is deleted. Neither happens here: the mover's file comes back
   *   as `moverFile` for the caller to settle against storage once the
   *   transaction commits;
   * - for a container that looks empty (a placeholder made on another device),
   *   the mover's totals, as rename onto an existing folder always did.
   * The mover is deactivated with its uuid nulled. Throws on error, for the
   * caller's transaction.
   */
  private async mergeRowInto(
    user_id: number,
    mover: LibraryItemDB,
    occupant: LibraryItemDB,
    db: Knex | Knex.Transaction,
  ): Promise<KeyRewriteMerge> {
    const fromId = mover.id_library_item;
    const intoId = occupant.id_library_item;

    // One hop: whatever pointed at the mover now points at the survivor
    await db('library_item_merges')
      .where({ user_id, into_item_id: fromId })
      .update({ into_item_id: intoId });
    await db.raw(
      `update bookmarks b set library_item_id = ?
       where b.library_item_id = ?
         and not exists (select 1 from bookmarks s where s.library_item_id = ? and s.time = b.time)`,
      [intoId, fromId, intoId],
    );
    await db.raw(
      `update external_resources e set library_item_id = ?, updated_at = now()
       where e.library_item_id = ? and e.active = true
         and not exists (
           select 1 from external_resources s
           where s.library_item_id = ? and s.active = true
             and s.provider_name = e.provider_name and s.provider_id = e.provider_id
         )`,
      [intoId, fromId, intoId],
    );
    // Before the survivor can take the mover's uuid: library_items_uuid_user_unique
    await db('library_items')
      .where({ user_id, id_library_item: fromId })
      .update({ active: false, uuid: null, updated_at: db.fn.now() });

    const survivor: Record<string, unknown> = {};
    const playedAt = Number(mover.last_play_date);
    if (playedAt > 0 && !(Number(occupant.last_play_date) > playedAt)) {
      Object.assign(survivor, {
        actual_time: mover.actual_time,
        percent_completed: mover.percent_completed,
        is_finish: mover.is_finish,
        last_play_date: mover.last_play_date,
      });
    }

    let moverFile: string | null = null;
    let survivorFile: string | null = null;
    if (LibraryDB.isBook(mover.type)) {
      // A row from before source_path reads its object at its key
      const moverObject = mover.source_path || mover.key;
      const occupantObject = occupant.source_path || occupant.key;
      if (mover.synced === true && (occupant.synced !== true || moverObject !== occupantObject)) {
        moverFile = moverObject;
        survivorFile = occupant.synced === true ? occupantObject : null;
      }
    } else if (LibraryDB.looksEmpty(occupant) && !LibraryDB.looksEmpty(mover)) {
      Object.assign(survivor, { duration: mover.duration, details: mover.details });
    }

    let intoUuid = occupant.uuid ?? null;
    let pointer = false;
    if (mover.uuid && !occupant.uuid) {
      survivor.uuid = mover.uuid;
      intoUuid = mover.uuid;
    } else if (mover.uuid) {
      await this.recordMerge({ user_id, merged_uuid: mover.uuid, into_item_id: intoId }, db);
      pointer = true;
    }

    if (Object.keys(survivor).length > 0) {
      await db('library_items')
        .where({ user_id, id_library_item: intoId })
        .update({ ...survivor, updated_at: db.fn.now() });
    }
    return { fromId, fromUuid: mover.uuid ?? null, intoId, intoUuid, pointer, moverFile, survivorFile };
  }

  /**
   * Points a book at another stored object: for a merge whose survivor turned
   * out to have no object behind its `synced` flag while the merged-away copy
   * had one. `false` when the write failed.
   */
  async setItemFile(
    params: { user_id: number; id_library_item: number; source_path: string },
    trx?: Knex.Transaction,
  ): Promise<boolean> {
    try {
      const db = trx || this.db;
      const updated = await db('library_items')
        .where({ user_id: params.user_id, id_library_item: params.id_library_item, active: true })
        .update({ source_path: params.source_path, synced: true, updated_at: db.fn.now() });
      return updated === 1;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.setItemFile',
        message: err.message,
        data: params,
      });
      return false;
    }
  }

  async moveFiles(
    user_id: number,
    origin: string,
    destination: string,
    trx?: Knex.Transaction,
  ): Promise<KeyRewriteResult | null> {
    try {
      const db = trx || this.db;
      // Nest origin INSIDE destination: its last segment becomes the new key
      const lastSegment = origin.split('/').pop();
      const newKey =
        destination !== '' ? `${destination}/${lastSegment}` : lastSegment;
      return await this.rewriteKeyPrefix(
        user_id,
        origin,
        newKey,
        { includeSelf: true, crossKindWinner: 'mover' },
        db,
      );
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.moveFiles',
        message: err.message,
        data: { origin, destination },
      });
      return null;
    }
  }

  async renameFiles(
    user_id: number,
    origin: string,
    destination: string,
    trx?: Knex.Transaction,
  ): Promise<KeyRewriteResult | null> {
    try {
      const db = trx || this.db;
      // destination is the item's full new key: origin prefix is REPLACED.
      // Renaming onto an existing folder merges into it (rewriteKeyPrefix).
      return await this.rewriteKeyPrefix(
        user_id,
        origin,
        destination,
        { includeSelf: true, crossKindWinner: 'mover' },
        db,
      );
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.renameFiles',
        message: err.message,
        data: { user_id, origin, destination },
      });
      return null;
    }
  }

  async moveFilesUp(
    user_id: number,
    folderPath: string,
    trx?: Knex.Transaction,
  ): Promise<KeyRewriteResult | null> {
    try {
      const db = trx || this.db;
      // Children only (the folder row is soft-deleted by the caller):
      // promote them into the folder's parent, or the root
      const parentSegments = folderPath.split('/');
      parentSegments.pop();
      const parentPrefix = parentSegments.join('/');
      return await this.rewriteKeyPrefix(
        user_id,
        folderPath,
        parentPrefix,
        { includeSelf: false, crossKindWinner: 'mover' },
        db,
      );
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.moveFilesUp',
        message: err.message,
        data: { user_id, folderPath },
      });
      return null;
    }
  }

  /**
   * Relocate a single item — and, for container types, its subtree — to an
   * exact new key. Used by the upload uuid-fallback in putObject: the client
   * moved the item locally and is re-uploading it at the new path, and the
   * new key is free.
   *
   * A child landing on a key the same kind of item holds merges into it; a
   * book meeting a container keeps the occupant and deactivates the stale
   * old-path child (uuid nulled to free the partial unique indexes):
   * destination rows are the client's re-created state and may own newer
   * uploads.
   *
   * Throws on error instead of returning null: this runs inside the caller's
   * transaction, which must roll back as a unit.
   */
  async moveItemToKey(
    user_id: number,
    id_library_item: number,
    oldKey: string,
    newKey: string,
    moveChildren: boolean,
    trx: Knex.Transaction,
  ): Promise<{ item: LibraryItemDB | null; merges: KeyRewriteMerge[] }> {
    const children = moveChildren
      ? await this.rewriteKeyPrefix(
        user_id,
        oldKey,
        newKey,
        { includeSelf: false, crossKindWinner: 'occupant' },
        trx,
      )
      : null;

    // The caller resolved the row by uuid and needs it back in full, so the
    // self update stays by id with returning('*')
    const moved = await trx('library_items')
      .update({ key: newKey, updated_at: trx.fn.now() })
      .where({ id_library_item, user_id, active: true })
      .returning('*');
    return { item: moved[0] || null, merges: children?.merges ?? [] };
  }

  /**
   * Moves the item at `fromKey`, with its subtree, onto `intoKey`, which the
   * same kind of item already holds, so the item merges into it and its
   * contents merge one level down (docs/same-name-merges.md). For an upload
   * whose uuid has a row of its own elsewhere: a move onto a taken key. Throws
   * on error, for the caller's transaction.
   */
  async mergeItemInto(
    user_id: number,
    fromKey: string,
    intoKey: string,
    trx: Knex.Transaction,
  ): Promise<KeyRewriteResult> {
    return this.rewriteKeyPrefix(
      user_id,
      fromKey,
      intoKey,
      { includeSelf: true, crossKindWinner: 'occupant' },
      trx,
    );
  }

  async insertLibraryItem(
    user_id: number,
    item: LibraryItemDB,
    trx?: Knex.Transaction,
  ): Promise<LibraryItemDB | null> {
    try {
      const db = trx || this.db;
      // Partial unique index on (user_id, key) WHERE active = true means a race
      // between two concurrent inserts for the same key will silently no-op the
      // loser; refetch picks up the winning row so the caller always gets the
      // canonical record.
      const objects = await db('library_items as li')
        .insert({
          user_id,
          key: item.key,
          title: item.title.substring(0, 255),
          original_filename: item.original_filename,
          speed: item.speed,
          actual_time: item.actual_time || '0',
          details: item.details.substring(0, 255),
          duration: item.duration,
          percent_completed: item.percent_completed,
          order_rank: item.order_rank || 0,
          last_play_date: !!item.last_play_date
            ? parseInt(`${item.last_play_date}`)
            : null,
          type: item.type,
          is_finish: item.is_finish,
          thumbnail: item.thumbnail || null,
          source_path: item.source_path,
          uuid: item.uuid,
          // Spread so an absent value falls back to the column default —
          // callers like moveLibraryObject's folder auto-create pass
          // synced: true and it must not be silently dropped
          ...(item.synced !== undefined ? { synced: item.synced } : {}),
        })
        .onConflict()
        .ignore()
        .returning('*');
      if (objects[0]) return objects[0];

      const existing = await db('library_items as li')
        .where({ user_id, key: item.key, active: true })
        .first();
      if (!existing) {
        // onConflict().ignore() maps to ON CONFLICT DO NOTHING with no target,
        // so it swallows ANY unique violation — including
        // library_items_uuid_user_unique (the same uuid active at a DIFFERENT
        // key), which the (user_id, key) refetch can't see. putObject resolves
        // that case as a move before inserting, so landing here means a race
        // or corrupted state; the uuid in the breadcrumb is the first suspect.
        this._logger.log(
          {
            origin: 'LibraryDB.insertLibraryItem',
            message:
              'Insert conflict resolved but refetch found no winner (possible library_items_uuid_user_unique conflict)',
            data: { user_id, key: item.key, uuid: item.uuid },
          },
          'warn',
        );
      }
      return existing || null;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.insertLibraryItem',
        message: err.message,
        data: { user_id, item },
      });
      return null;
    }
  }

  async updateLibraryItem(
    user_id: number,
    key: string,
    item: LibraryItemDB,
    uuid?: string,
    trx?: Knex.Transaction,
  ): Promise<boolean> {
    try {
      const db = trx || this.db;
      const updateObject = Object.keys(item).reduce(
        (cleanItem: { [k: string]: unknown }, column: string) => {
          const itemUnknow = item as unknown as { [k: string]: unknown };
          if (itemUnknow[column] !== undefined) {
            cleanItem[column] = itemUnknow[column];
          }
          return cleanItem;
        },
        {},
      );
      // Nothing left to write: a late update whose progress was held back, or
      // a `synced` the guard dropped. Done, as the update answers anyway
      if (Object.keys(updateObject).length === 0) return true;
      const byUuid = isValidUUID(uuid);
      const whereClause = byUuid
        ? { user_id, uuid: uuid as string, active: true }
        : { user_id, key, active: true };
      let updatedCount = await db('library_items')
        .update(updateObject)
        .where(whereClause);
      if (updatedCount === 0 && byUuid) {
        // A merged uuid has no row of its own: the update belongs to the item
        // it merged into (docs/same-name-merges.md). Only looked up on a miss,
        // so the hot path (progress updates) keeps its single statement.
        const survivorId = await this.mergedInto(user_id, uuid as string, db);
        if (survivorId !== undefined) {
          updatedCount = await db('library_items')
            .update(updateObject)
            .where({ user_id, id_library_item: survivorId, active: true });
        }
      }

      if (updatedCount !== 1)
        throw new Error(
          `Multiple rows (${updatedCount}) matched the update criteria.`,
        );
      return true;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.updateLibraryItem',
        message: err.message,
        data: { user_id, key, item },
      });
      return false;
    }
  }

  /**
   * The most recently played book, `undefined` when nothing has been played
   * yet (knex `.first()`), and `null` when the query failed. The service keys
   * on that difference — `null` becomes a LibraryLookupError, `undefined`
   * becomes "no resume item" — so keep the three outcomes distinct.
   */
  async getLastItemPlayed(
    user_id: number,
    trx?: Knex.Transaction,
  ): Promise<LibraryItemDB | null | undefined> {
    try {
      const db = trx || this.db;
      const itemDb = await db('library_items as li')
        .where({ user_id, active: true })
        .andWhereNot('type', 0)
        .andWhereRaw('last_play_date is not null')
        .orderBy('last_play_date', 'desc')
        .first();
      return itemDb;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.getLastItemPlayed',
        message: err.message,
        data: { user_id },
      });
      return null;
    }
  }

  async getBookmarks(
    params: { key?: string; uuid?: string; user_id: number },
    trx?: Knex.Transaction,
  ): Promise<Bookmark[]> {
    try {
      const { key, user_id, uuid } = params;
      const db = trx || this.db;
      const filter: (number | string)[] = [user_id];
      let whereFilter = '';
      if (uuid && isValidUUID(uuid)) {
        // A merged uuid names the item it merged into (docs/same-name-merges.md)
        filter.push(uuid, user_id, uuid);
        whereFilter += ` and (li.uuid=? or li.id_library_item = (
          select m.into_item_id from library_item_merges m
          where m.user_id=? and m.merged_uuid=?
        )) `;
      } else if (key) {
        filter.push(key);
        whereFilter += ' and li.key=? ';
      }
      const bookmarks = await db
        .raw(
          `
        select li.title, li.key, b.note, b.time, b.active from library_items li
        join bookmarks b on li.id_library_item = b.library_item_id and b.active=true
        where li.user_id=? and li.active=true ${whereFilter}
      `,
          filter,
        )
        .then((result) => result.rows);
      return bookmarks;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.getBookmarks',
        message: err.message,
        data: { params },
      });
      return null;
    }
  }

  async upsertBookmark(
    bookmark: Bookmark,
    trx?: Knex.Transaction,
  ): Promise<Bookmark> {
    try {
      const db = trx || this.db;
      const selectColumns = ['note', 'time', 'active'];
      const updated = await db('bookmarks')
        .insert({
          note: bookmark.note,
          time: bookmark.time,
          library_item_id: bookmark.library_item_id,
        })
        .onConflict(['library_item_id', 'time'])
        .merge({ note: bookmark.note, active: bookmark.active })
        .returning(selectColumns);
      return updated[0];
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.upsertBookmark',
        message: err.message,
        data: { bookmark },
      });
      return null;
    }
  }

  /**
   * Deletes a bookmark by deactivating its row. Unlike `upsertBookmark`, it
   * never inserts: a delete for a bookmark the server never had leaves nothing
   * behind (`undefined`), where the upsert's insert would create it active.
   * `null` means the query failed.
   */
  async deactivateBookmark(
    bookmark: Pick<Bookmark, 'library_item_id' | 'time'>,
    trx?: Knex.Transaction,
  ): Promise<Bookmark | undefined | null> {
    try {
      const db = trx || this.db;
      const [row] = await db('bookmarks')
        .where({ library_item_id: bookmark.library_item_id, time: bookmark.time })
        .update({ active: false })
        .returning(['note', 'time', 'active']);
      return row;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.deactivateBookmark',
        message: err.message,
        data: { bookmark },
      });
      return null;
    }
  }

  // Queries for orchestrated (transactional) service methods

  async updateBySourcePath(
    params: { user_id: number; key: string; source_path: string },
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx('library_items')
      .update({ source_path: params.source_path })
      .where({ user_id: params.user_id, key: params.key, active: true });
  }

  async renameItemTitle(
    params: { user_id: number; id_library_item: number; title: string },
    trx: Knex.Transaction,
  ): Promise<LibraryItemDB[]> {
    return trx('library_items')
      .update({ title: params.title })
      .where({
        user_id: params.user_id,
        id_library_item: params.id_library_item,
      })
      .returning('*');
  }

  async updateThumbnail(
    params: { id_library_item: number; thumbnail: string },
    trx?: Knex.Transaction,
  ): Promise<number | null> {
    try {
      const db = trx || this.db;
      const idUpdated = await db('library_items')
        .update({ thumbnail: params.thumbnail })
        .where({ id_library_item: params.id_library_item })
        .returning('id_library_item');
      return idUpdated[0]?.id_library_item ?? null;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.updateThumbnail',
        message: err.message,
        data: params,
      });
      return null;
    }
  }

  async selectForUpdateByKeys(
    params: { user_id: number; keys: string[] },
    trx: Knex.Transaction,
  ): Promise<Array<{ key: string; uuid: string | null }>> {
    return trx('library_items')
      .select('key', 'uuid')
      .where({ user_id: params.user_id, active: true })
      .whereIn('key', params.keys)
      .forUpdate();
  }

  async setItemUuid(
    params: { user_id: number; key: string; uuid: string },
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx('library_items')
      .where({ user_id: params.user_id, key: params.key, active: true })
      .update({ uuid: params.uuid });
  }

  /**
   * Gives a row from before uuids the uuid an app uploaded it with; a row that
   * already has a uuid keeps it. Returns whether the row took it. Throws on a
   * failed write, for the caller's own catch.
   */
  async adoptUuidIfMissing(
    params: { user_id: number; id_library_item: number; uuid: string },
    trx?: Knex.Transaction,
  ): Promise<boolean> {
    const db = trx || this.db;
    const updated = await db('library_items')
      .where({ user_id: params.user_id, id_library_item: params.id_library_item, active: true })
      .whereNull('uuid')
      .update({ uuid: params.uuid, updated_at: db.fn.now() });
    return updated === 1;
  }

  /**
   * Records a same-name merge (docs/same-name-merges.md): `merged_uuid` now
   * names the row `into_item_id`. Recording it again re-points it, so a retry
   * is harmless. Throws on a failed write: it runs inside the caller's
   * transaction, which must roll back as a unit.
   */
  async recordMerge(
    params: { user_id: number; merged_uuid: string; into_item_id: number },
    trx: Knex | Knex.Transaction,
  ): Promise<void> {
    await trx('library_item_merges')
      .insert(params)
      .onConflict(['user_id', 'merged_uuid'])
      .merge({ into_item_id: params.into_item_id });
  }

  /**
   * Overwrites a row's listening state (position, progress, finished flag, play
   * time). The caller decides it is the newer play. Throws on a failed write,
   * for the caller's transaction.
   */
  async setItemProgress(
    params: {
      user_id: number;
      id_library_item: number;
      progress: Partial<
        Pick<LibraryItemDB, 'actual_time' | 'percent_completed' | 'is_finish' | 'last_play_date'>
      >;
    },
    trx: Knex.Transaction,
  ): Promise<LibraryItemDB> {
    const [row] = await trx('library_items')
      .where({ user_id: params.user_id, id_library_item: params.id_library_item, active: true })
      .update({ ...params.progress, updated_at: trx.fn.now() })
      .returning('*');
    return row;
  }

  /**
   * Confirms a finished multipart upload: the item is synced and, for a book
   * streamed in from a media server, its media-server resources are
   * 'downloaded'. A normal upload has none, so the second update touches
   * nothing. Only media-server rows: a book can also be linked to Hardcover,
   * which has no file and whose sync_status is its own marker — on Android,
   * its reading state. If a book were ever linked to two media servers, the
   * upload would have to name its provider and this update scope to it;
   * importing from a second server creates a separate book today.
   *
   * Scoped by row id and `active`: the caller resolved the row by uuid and
   * derived the S3 key from it. `false` when the row is no longer active (or
   * the write failed) — the caller tells those apart.
   */
  async markItemSynced(
    libraryItemId: number,
    trx?: Knex.Transaction,
  ): Promise<boolean> {
    const runner = async (tx: Knex.Transaction): Promise<boolean> => {
      const updated = await tx('library_items')
        .update({ synced: true })
        .where({ id_library_item: libraryItemId, active: true });
      if (updated !== 1) return false;
      await tx('external_resources')
        .update({ sync_status: 'downloaded' })
        .where({ library_item_id: libraryItemId, active: true })
        .whereIn('provider_name', MEDIA_SERVER_PROVIDERS);
      return true;
    };
    try {
      if (trx) {
        return await runner(trx);
      }
      return await this.db.transaction(runner);
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.markItemSynced',
        message: err.message,
        data: { libraryItemId },
      });
      return false;
    }
  }

  async getExternalResource(
    libraryItemId: number,
    providerId: string,
    providerName: string,
    trx?: Knex.Transaction,
  ): Promise<ExternalResourceDb | null> {
    try {
      const db = trx || this.db;
      const [object] = await db('external_resources')
        .where({
          library_item_id: libraryItemId,
          provider_id: providerId,
          provider_name: providerName,
          active: true,
        });
      return object;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.getExternalResource',
        message: err.message,
        data: { libraryItemId, providerId, providerName },
      });
      return null;
    }
  }

  async getExternalResources(
    libraryItemIds: number[],
    trx?: Knex.Transaction,
  ): Promise<ExternalResourceDb[] | null> {
    try {
      const db = trx || this.db;
      const objects = await db('external_resources')
        .whereIn('library_item_id', libraryItemIds)
        .where({ active: true });
      return objects as ExternalResourceDb[];
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.getExternalResources',
        message: err.message,
        data: { libraryItemIds },
      });
      return null;
    }
  }

  async insertExternalResource(
    libraryItemId: number,
    externalResource: ExternalResource,
    trx?: Knex.Transaction,
  ): Promise<ExternalResourceDb | null> {
    try {
      const db = trx || this.db;
      const rowToInsert = externalResourceToRow(externalResource, libraryItemId);
      const [newRow] = await db('external_resources')
        .insert(rowToInsert)
        .returning('*');
      return (newRow as ExternalResourceDb) || null;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.insertExternalResource',
        message: err.message,
        data: { libraryItemId, externalResource },
      });
      return null;
    }
  }

  /** `undefined` when no active link matched; `null` means the query failed. */
  async softDeleteExternalResource(
    libraryItemId: number,
    providerId: string,
    providerName: string,
    trx?: Knex.Transaction,
  ): Promise<ExternalResourceDb | undefined | null> {
    try {
      const db = trx || this.db;
      const [updatedRow] = await db('external_resources')
        .where({
          library_item_id: libraryItemId,
          provider_id: providerId,
          provider_name: providerName,
          active: true,
        })
        .update({ active: false, updated_at: new Date() })
        .returning('*');
      return updatedRow as ExternalResourceDb | undefined;
    } catch (err) {
      this._logger.log({
        origin: 'LibraryDB.softDeleteExternalResource',
        message: err.message,
        data: { libraryItemId, providerId, providerName },
      });
      return null;
    }
  }
}
