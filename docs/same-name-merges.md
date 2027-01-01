# Same-name merges

Two items that arrive at the same key are one item. This doc is the rule the server applies when that
happens, why, and how it ships.

## The problem

Library rows are unique on `(user_id, key)` among active rows, and the key is the item's path. When a
client uploads an item to a key another item already holds (`PUT /`), `putObject` answers 200 with the row
that is already there and drops the client's uuid. Neither app reads the uuid in that reply, so the app
keeps an id the server has never stored, and its next request by that id (`/move` by uuid, most often)
gets `item_not_found`. Both apps hold the sync queue behind it: older versions retry it every 5 seconds,
6.0.x pauses the lane until the next launch or Retry.

It happens when the same book, or a same-named folder, is added on two devices before either has synced:
one customer made a series' first part into a bound book on one device, and into a folder with the same
name on their phone 5 minutes later.
In the 30 days to 2026-11-25, about 10 customers were stuck on exactly this (`sync_operations`: an
applied `upload` whose uuid never got a row, while another uuid holds the key).

Moves and renames clash too, with the opposite outcome: `rewriteKeyPrefix` lets the moving item win and
switches the occupant off with its uuid erased (`collisionWinner: 'mover'`), which can strand whichever
device still holds the erased uuid the same way.

## The rule

Decided with the maintainer from 2026-11-25 to 2026-11-29.

- **The item already at the key survives and keeps its uuid.** Other devices already know it, so only the
  device that caused the clash has to change, and it is online and getting the reply.
- **The arriving item's uuid becomes a pointer to the survivor**, kept permanently in
  `library_item_merges`. Anything still naming it (tasks queued before the merge, another device, an app
  version that ignores the merge, bookmarks) lands on the merged item.
- **Containers merge their contents.** The arriving folder's or bound book's children move into the
  survivor; a child that clashes goes through the same rule one level down.
- **Files:** the survivor keeps its file; if it has none yet, it takes the arriving item's. When both have
  one, the arriving copy's S3 object is deleted. A wrong merge (two different books with a generic name
  such as `Audiobook/Track 01.mp3`) therefore can't be undone; accepted on 2026-11-26. "Has one" is
  checked in storage, not taken from `synced`, which can be true with no object behind it (phantom rows):
  the arriving copy is deleted only once the survivor's object is confirmed; if the survivor has none (not
  yet uploaded, or missing), it takes the arriving copy only once that one is confirmed; if storage can't
  tell, nothing changes.
- **Progress:** the most recently played position wins, the rule `withoutStaleProgress` already applies
  between devices.
- **Bookmarks:** both items' bookmarks are kept on the survivor; where both have one at the same time, the
  survivor's stays.
- **External links** (Jellyfin, Audiobookshelf, Hardcover): the arriving item's active links move to the
  survivor, except one the survivor already has for the same provider item (decided 2026-11-29). Dropping
  them would stop progress reaching the media server until the customer re-links.
- **Replies list the merges** (`your uuid X is now Y`, in the `POST /uuids` conflict shape). The apps
  don't read them (decided 2026-11-29): each switches to the survivor's uuid on its own, and until then
  the server resolves the old uuid through its pointer (step 4 below).
- **A book and a container never merge.** They can't be one item, and this design adds nothing for that
  clash: no new error, no rename, no wrap. They clash only because the path is the key, so the clash goes
  away with uuid-based placement (items pointing at their parent's uuid instead of being keyed by path),
  and anything added here would be removed then. Until then, a customer stuck on one is fixed by hand
  (below). The one case seen (October 2026) came from a single device making a folder named exactly like
  a file and moving the file into it.

## Pointers

`library_item_merges (user_id, merged_uuid, into_item_id, created_at)`, primary key
`(user_id, merged_uuid)`.

- `into_item_id` is the survivor's row id, never its uuid: a row id doesn't change, a uuid can.
- One hop: when a survivor is later merged into another item, the pointers into it move to the new
  survivor in the same transaction (indexed by `library_item_merges_into`).
- No foreign keys: adding one locks `library_items` or `users` while the deploy's migration runs. Items are
  only hard-deleted along with their whole account (`docs/account-deletion.md`), pointers included, and a
  pointer to a missing row resolves to nothing.

A pointer is only ever recorded for a uuid with no active row of its own, so a lookup finds the uuid's own
row when it has one and the survivor otherwise:

| Lookup | With a pointer |
|---|---|
| `LibraryDB.getLibraryByUuid` | Returns the survivor. Covers every caller: `GET /` for an item or a container's contents, move origin and destination, rename, `folder_in_out`, the `synced` guard and the late-progress check on `POST /`, upload-as-move, the multipart upload target, setting a bookmark, `thumbnail_set`, and linking and unlinking external resources |
| `LibraryDB.updateLibraryItem` (`POST /` by uuid) | When no row has the uuid, the update applies to the survivor, so a merged device's progress isn't dropped (looked up only on that miss: progress updates keep one statement) |
| `LibraryDB.deleteLibraryByUuid` (`DELETE /` by uuid) | Deletes the survivor, instead of answering success with nothing deleted and the item coming back on the device's next download |
| `LibraryDB.hasDeletedItem` (by uuid) | A merged uuid counts as deleted when its survivor was deleted, so the request gets the usual "already deleted, nothing to do" answer instead of `item_not_found` |
| `LibraryDB.getBookmarks` (by uuid) | Returns the survivor's bookmarks |
| `LibraryDB.getItemsByUuids` (`/status`) | **Not followed, on purpose.** A merged uuid stays `unknown`, and both apps' missing-items pass reacts by matching the item by path and taking the survivor's uuid, so apps that never read a merge reply still switch over |

### Fixing a stuck customer by hand

When the clash was between two items of the same kind (two books, or two containers: folders and bound
books), one insert unsticks the customer without changing any row another device relies on:

```sql
INSERT INTO library_item_merges (user_id, merged_uuid, into_item_id)
VALUES (<user_id>, '<the uuid the app is stuck on, lowercase>', <id_library_item of the row at that key>);
```

**Same-kind clashes only.** A pointer from a folder's uuid to a book's row turns the app's next request
into moving the book into itself, which the server rejects as an invalid destination, so the app stays
stuck. A book-vs-container clash is fixed by hand instead: move the book's row inside the folder (its key
becomes `<key>/<name>`), then insert the folder row the app asked for, at the original key with the app's
uuid. The app's stuck move then finds the book already in place and succeeds.

## How it ships

1. **Pointers and lookups** (shipped): the table, and the lookups, update and delete above following
   pointers.
2. **Upload records merges** (shipped): when `PUT /` lands on a key another item holds
   (`LibraryService.mergeUploadIntoOccupant`):
   - same kind (book and book, or two containers) under a uuid with no active row of its own: the upload
     merges in. The pointer is recorded (a retry re-records it), the upload's listening state replaces
     the survivor's only when it was played later, and the reply lists the merge as
     `conflicts: [{ key: <uuid as sent>, uuid: <the survivor's uuid> }]`, the shape `POST /uuids` already
     answers with. Every other `PUT /` answers `conflicts: []`;
   - a row from before uuids has none to keep, so an upload of the same kind gives it its uuid, as
     `POST /uuids` does;
   - an uploaded uuid that has an active row of its own elsewhere is a move onto a taken key: since
     step 3, that row merges in with its contents (`LibraryDB.mergeItemInto`);
   - a book against a container keeps today's behavior.

   A merged device is still given an upload link when the survivor's file isn't stored yet. If the other
   device is uploading the same book at that moment, each `/upload/start` cancels the other's upload (one
   open upload per book, `docs/multipart-uploads.md`) until a 3-restart budget runs out; then one upload
   completes and the other device finds the file on its next start. Accepted on 2026-11-29: no such overlap
   showed up in a month of clashes, and nothing is lost.

   `POST /uuids` records no pointer (decided 2026-11-27): both apps already move their library and
   queued tasks to the uuid its conflicts name, so nothing would ever use one, and it is sent paths
   without item kinds, so it could record a book-vs-container pointer.
3. **One rule for key rewrites** (shipped): every key rewrite goes through
   `LibraryDB.rewriteKeyPrefix`. A row landing on a key the same kind of item holds merges into it
   (`mergeRowInto`): pointers into it and its own uuid point at the survivor, bookmarks and links move,
   the later play wins, its file is taken when the survivor has none, and otherwise deleted after commit
   (`LibraryService.settleMerges`). Its children are rewritten in the same pass, so a container's contents
   merge one level down. A book meeting a container keeps each caller's previous winner: the arriving item
   for move, rename and `folder_in_out`, the occupant for upload-as-move. `/move`, `/rename` and
   `/folder_in_out` answer `conflicts` like `PUT /`.

   Renaming onto an existing folder used to have its own path: an empty-looking destination copied the
   renamed folder's totals, and the renamed folder's children replaced same-named ones. It now follows
   the rule; the one part kept is that a container that looks empty (`duration` `'0'` or `'0 Files'`, a
   placeholder made on another device) takes the merged container's totals.
4. **Apps: not needed** (decided 2026-11-29). iOS, Android and the web app ignore `conflicts` and still
   end up on the survivor's uuid:
   - a listing finds each item it returns at the same path on the device (Android after first looking
     for its uuid) and takes the server's uuid (iOS `LibraryService.updateInfo`, Android
     `LibraryContentsSync.upsertItem`, web `fetchContents`), so a device switches the next time it lists
     that folder;
   - the weekly missing-items pass catches folders it never opens: a merged uuid reads `unknown` in
     `/status`, so the item is matched by path through `POST /uuids` and takes the survivor's uuid.

   Checked end to end on two iOS simulators against this server (#68): after a move merged one
   device's folder into the other's, both showed one folder with the later progress, and listings gave
   the moving device the survivor's uuids. Until a device switches, everything it sends under the old
   uuid resolves through the pointer, so pointers must keep resolving for good, uuid-based placement
   included. The replies keep `conflicts`, so an app can start reading them without a server change: a
   uuid the request named comes back in the spelling the app sent, the contents of a merged folder as
   stored (lowercase), so compare uuids without case.

There is no backfill: clashes from before step 2 are fixed by hand with the insert above (decided
2026-11-27). With uuid-based placement, the check that finds a clash changes from "same key" to "same name
under the same parent"; the merge itself carries over unchanged.

## Open questions

None.
