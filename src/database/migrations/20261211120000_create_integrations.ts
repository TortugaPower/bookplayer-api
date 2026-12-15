import { Knex } from 'knex';

// Integration servers (Audiobookshelf, Jellyfin, Hardcover, …) a user has
// connected, so another device can reconnect to the server a streamed item
// lives on by asking only for the password. The password is never stored.
//
// `host_id` is the id the apps already give a server and store on its
// `external_resources` rows; it is not a foreign key on purpose: a server can
// be saved before any item on it is linked, and resources keep their host_id
// when the server is removed.
//
// No foreign key to `users`, as in `library_item_merges`: adding one locks
// `users` while the deploy's migration runs, and users are never hard-deleted.
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('integrations', function (table) {
    table.increments('id');
    // The server's own identifier. The apps generate it, as for library
    // items, so they can reference a server before its PUT syncs; the
    // default covers a PUT without one. Set on the first save and never
    // changed: saving the server again, or re-adding it, keeps it.
    table
      .uuid('uuid')
      .notNullable()
      .defaultTo(knex.raw('gen_random_uuid()'));
    table.integer('user_id').unsigned().notNullable();
    table.string('host_id', 255).notNullable();
    table.string('provider_name', 64).notNullable();
    table.text('url').notNullable();
    table.integer('port').nullable();
    table.string('username', 255).nullable();
    // Custom header names, each with an empty value: the values are often
    // proxy secrets, so the API blanks them and the user enters them again.
    table.jsonb('headers').notNullable().defaultTo('{}');
    table.boolean('active').notNullable().defaultTo(true);
    table.timestamps(true, true);

    // One row per server per user: saving a removed server again revives it.
    table.unique(['user_id', 'host_id']);
    table.unique(['user_id', 'uuid']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('integrations');
}
