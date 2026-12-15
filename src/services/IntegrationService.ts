/**
 * IntegrationService
 *
 * The integration servers a user has connected (Audiobookshelf, Jellyfin,
 * Hardcover, …), kept so another device can reconnect by asking only for the
 * password. Bodies arrive validated by `src/validation/integration.ts`,
 * which keeps only the names of custom headers.
 */
import { logger } from './LoggerService';
import { IntegrationDB, IntegrationRow } from './db/IntegrationDB';
import { PutIntegrationBody } from '../validation/integration';
import { ApiError, ApiErrorCode } from '../types/apiError';

export type Integration = {
  uuid: string;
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
    return rows === null ? null : rows.map(toIntegration);
  }

  // The uuid the app sends is only used when the hostId has never been saved;
  // otherwise the stored one is kept and returned, and the app adopts it.
  // Throws ApiError(uuid_conflict) when the sent uuid already names another
  // of the user's servers.
  async saveIntegration(
    user_id: number,
    body: PutIntegrationBody,
  ): Promise<Integration | null> {
    let uuid: string | undefined;
    if (body.uuid) {
      const existing = await this._integrationDB.getByHostId(user_id, body.hostId);
      if (existing === null) return null;
      if (!existing) {
        const owner = await this._integrationDB.getByUuid(user_id, body.uuid);
        if (owner === null) return null;
        if (owner) {
          throw new ApiError(
            ApiErrorCode.UUID_CONFLICT,
            409,
            'The uuid already belongs to another integration',
          );
        }
        uuid = body.uuid;
      }
    }

    const row = await this._integrationDB.upsert(user_id, {
      ...(uuid ? { uuid } : {}),
      host_id: body.hostId,
      provider_name: body.providerName,
      url: body.url,
      port: body.port,
      username: body.username,
      headers: body.headers,
    });
    if (!row) {
      this._logger.log({
        origin: 'IntegrationService.saveIntegration',
        message: 'upsert failed',
        data: { user_id, hostId: body.hostId },
      });
      return null;
    }
    return toIntegration(row);
  }

  // Removing a server that isn't there succeeds: the intent already holds.
  async deleteIntegration(
    user_id: number,
    hostId: string,
  ): Promise<boolean | null> {
    return this._integrationDB.softDelete(user_id, hostId);
  }
}

function toIntegration(row: IntegrationRow): Integration {
  return {
    uuid: row.uuid,
    hostId: row.host_id,
    providerName: row.provider_name,
    url: row.url,
    port: row.port,
    username: row.username,
    headers: row.headers ?? {},
    updatedAt: row.updated_at,
  };
}
