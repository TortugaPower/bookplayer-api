import { ConfigDB } from './db/ConfigDB';

/** The `configs` rows this API reads (values of the `param_config_type` enum). */
export enum ConfigKey {
  CloudFrontDownloads = 'cloudfront_downloads',
}

/**
 * Global settings from the `configs` table. Each process remembers a value for
 * a minute: a change to the row takes effect within that time without a deploy,
 * and a request doesn't cost a query.
 */
export class ConfigService {
  private static readonly REMEMBER_MS = 60 * 1000;
  private _remembered = new Map<ConfigKey, { value: string; until: number }>();

  constructor(private _configDB: ConfigDB = new ConfigDB()) {}

  /**
   * Whether this account downloads through CloudFront instead of straight from
   * S3. The setting is `all`, a comma-separated list of user ids, or empty for
   * nobody. A missing row or a failed read counts as nobody: S3 links always work.
   */
  async usesCloudFrontDownloads(userId: number): Promise<boolean> {
    const value = await this.getValue(ConfigKey.CloudFrontDownloads);
    return (
      value === 'all' ||
      value.split(',').some((id) => id.trim() === `${userId}`)
    );
  }

  private async getValue(key: ConfigKey): Promise<string> {
    const remembered = this._remembered.get(key);
    if (remembered && remembered.until > Date.now()) return remembered.value;
    const value = ((await this._configDB.getValue(key)) ?? '').trim();
    this._remembered.set(key, {
      value,
      until: Date.now() + ConfigService.REMEMBER_MS,
    });
    return value;
  }
}
