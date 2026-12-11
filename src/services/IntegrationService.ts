/**
 * IntegrationService
 *
 * The integration servers a user has connected (Audiobookshelf, Jellyfin,
 * Hardcover, …), kept so another device can reconnect by asking only for the
 * password. Bodies arrive validated by `src/validation/integration.ts`.
 *
 * Custom headers are encrypted at rest (utils/integrationCrypto.ts). A row
 * that can't be decrypted fails the whole read (500, the apps retry) rather
 * than coming back with empty headers the app could save over the real ones.
 */
import { logger } from './LoggerService';
import { IntegrationDB, IntegrationRow } from './db/IntegrationDB';
import { PutIntegrationBody } from '../validation/integration';
import { decryptHeaders, encryptHeaders } from '../utils/integrationCrypto';

export type Integration = {
  hostId: string;
  providerName: string;
  url: string;
  port: number | null;
  username: string | null;
  headers: Record<string, string>;
  updatedAt: Date;
};

export class IntegrationService {
  private readonly _logger = logger;

  constructor(private _integrationDB: IntegrationDB = new IntegrationDB()) {}

  async getIntegrations(user_id: number): Promise<Integration[] | null> {
    const rows = await this._integrationDB.getAllByUserId(user_id);
    if (rows === null) return null;
    try {
      return rows.map((row) => toIntegration(row, user_id));
    } catch (err) {
      this._logger.log(
        {
          origin: 'IntegrationService.getIntegrations',
          message: err.message,
          data: { user_id },
        },
        'error',
      );
      return null;
    }
  }

  async saveIntegration(
    user_id: number,
    body: PutIntegrationBody,
  ): Promise<Integration | null> {
    try {
      const hasHeaders = Object.keys(body.headers).length > 0;
      const row = await this._integrationDB.upsert(user_id, {
        host_id: body.hostId,
        provider_name: body.providerName,
        url: body.url,
        port: body.port,
        username: body.username,
        encrypted_headers: hasHeaders
          ? encryptHeaders(body.headers, user_id, body.hostId)
          : null,
      });
      if (!row) return null;
      return toIntegration(row, user_id);
    } catch (err) {
      this._logger.log(
        {
          origin: 'IntegrationService.saveIntegration',
          message: err.message,
          data: { user_id, hostId: body.hostId },
        },
        'error',
      );
      return null;
    }
  }

  // Removing a server that isn't there succeeds: the intent already holds.
  async deleteIntegration(
    user_id: number,
    hostId: string,
  ): Promise<boolean | null> {
    return this._integrationDB.softDelete(user_id, hostId);
  }
}

function toIntegration(row: IntegrationRow, user_id: number): Integration {
  return {
    hostId: row.host_id,
    providerName: row.provider_name,
    url: row.url,
    port: row.port,
    username: row.username,
    headers: row.encrypted_headers
      ? decryptHeaders(row.encrypted_headers, user_id, row.host_id)
      : {},
    updatedAt: row.updated_at,
  };
}
