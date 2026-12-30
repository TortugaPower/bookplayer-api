import { Router } from 'express';
import { Knex } from 'knex';

/**
 * A feature that lives entirely in its own folder under src/modules and plugs
 * into the app only through this contract, so it can be dropped or swapped
 * by editing the list in src/modules/index.ts (plus a migration for its
 * tables). Core code never imports a module's internals.
 */
export interface AppModule {
  /** For logs. */
  name: string;
  /** Mounted under /v1, e.g. '/stats'. */
  basePath: string;
  /** Built on first use, so importing the registry instantiates nothing. */
  createRouter(): Router;
  /**
   * Erases the module's data for an account being deleted, inside the
   * deletion's transaction. Return false (or throw) to fail the deletion.
   */
  deleteUserData?(user_id: number, trx: Knex.Transaction): Promise<boolean>;
}
