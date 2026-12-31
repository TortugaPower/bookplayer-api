import { describe, it, expect, afterEach, jest } from '@jest/globals';
import { ConfigKey, ConfigService } from '../../services/ConfigService';
import { ConfigDB } from '../../services/db/ConfigDB';
import { getTestTransaction, mockLoggerService } from '../setup';

function serviceReading(value: string | null) {
  const getValue = jest.fn(async () => value);
  return { service: new ConfigService({ getValue } as unknown as ConfigDB), getValue };
}

describe('ConfigService.usesCloudFrontDownloads', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['', false],
    [null, false],
    ['all', true],
    ['29', true],
    ['10, 29 ,42', true],
    ['10,42', false],
    ['129,290', false],
  ])('setting %p answers %p for account 29', async (value, expected) => {
    expect(await serviceReading(value).service.usesCloudFrontDownloads(29)).toBe(expected);
  });

  it('remembers the setting for a minute, then picks up a change', async () => {
    const { service, getValue } = serviceReading('');
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);

    await service.usesCloudFrontDownloads(29);
    getValue.mockResolvedValue('all');
    now.mockReturnValue(1_000_000 + 59_000);
    expect(await service.usesCloudFrontDownloads(29)).toBe(false);
    expect(getValue).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1_000_000 + 61_000);
    expect(await service.usesCloudFrontDownloads(29)).toBe(true);
    expect(getValue).toHaveBeenCalledTimes(2);
  });

  it('starts as nobody after the migration, and follows the row', async () => {
    const trx = getTestTransaction();
    const configDB = new ConfigDB();
    (configDB as any).db = trx;
    (configDB as any)._logger = mockLoggerService;
    mockLoggerService.log.mockClear();

    expect(await configDB.getValue(ConfigKey.CloudFrontDownloads)).toBe('');

    await trx('configs').where({ config: ConfigKey.CloudFrontDownloads }).update({ value: 'all' });
    expect(await new ConfigService(configDB).usesCloudFrontDownloads(29)).toBe(true);
    expect(mockLoggerService.log).not.toHaveBeenCalled();
  });
});
