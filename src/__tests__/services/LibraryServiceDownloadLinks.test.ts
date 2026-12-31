import { describe, it, expect, jest } from '@jest/globals';
import { LibraryService } from '../../services/LibraryService';
import { SubscriptionTierEnum } from '../../types/user';
import { mockLoggerService } from '../setup';

const USER = { id_user: 29, email: 'someone@example.com', subscriptions: [SubscriptionTierEnum.PRO] };
const OPTIONS = { appVersion: 'ios/6.2.0', withPresign: true };
const ROWS = [
  { id_library_item: 1, key: 'A.m4b', source_path: 'root/1_A.m4b', type: '2', thumbnail: 'a.jpg' },
  { id_library_item: 2, key: 'B.m4b', source_path: null, type: '2', thumbnail: null },
];

/** A service whose rows, S3 links and CloudFront links are all in memory. */
function build(sign: (key: string) => string | null = (key) => `https://cdn/${key}`) {
  const getSignedUrl = jest.fn((key: string) => {
    const url = sign(key);
    return url ? { url, expires_in: 2 } : null;
  });
  const service = new LibraryService(
    { getPresignedUrl: async ({ key }: { key: string }) => ({ url: `https://s3/${key}`, expires_in: 1 }) } as any,
    {
      getLibrary: async () => ROWS,
      getLastItemPlayed: async () => ROWS[0],
      getExternalResources: async (): Promise<unknown[]> => [],
    } as any,
    { getPrefix: async () => 'owner' } as any,
    { getSignedUrl } as any,
  );
  (service as any)._logger = mockLoggerService;
  return { service, getSignedUrl };
}

const links = (items: { url?: string; thumbnail?: string }[]) =>
  items.flatMap(({ url, thumbnail }) => (thumbnail ? [url, thumbnail] : [url]));

describe('LibraryService download links', () => {
  it.each([
    ['CloudFront for an app that says its version', 'ios/6.2.0', 'https://cdn', 2],
    ['S3 for one that does not', undefined, 'https://s3', 1],
  ])('%s: books, covers and the resume item', async (_, appVersion, host, expires_in) => {
    const { service } = build();
    const options = { ...OPTIONS, appVersion };

    const listed = await service.getLibrary(USER as any, `${USER.email}/`, options);
    expect(links(listed)).toEqual([`${host}/owner/root/1_A.m4b`, `${host}/owner_thumbnail/a.jpg`, `${host}/owner/B.m4b`]);

    const last = await service.getLastItemPlayed(USER as any, options);
    expect(links([last])).toEqual([`${host}/owner/root/1_A.m4b`, `${host}/owner_thumbnail/a.jpg`]);
    expect(last.expires_in).toBe(expires_in);
  });

  it('gives the rest of the request S3 links once a CloudFront signature fails', async () => {
    const { service, getSignedUrl } = build(() => null);

    const listed = await service.getLibrary(USER as any, `${USER.email}/`, OPTIONS);

    expect(links(listed)).toEqual(['https://s3/owner/root/1_A.m4b', 'https://s3/owner_thumbnail/a.jpg', 'https://s3/owner/B.m4b']);
    expect(getSignedUrl).toHaveBeenCalledTimes(1);
  });

  it('signs nothing for a listing that did not ask for links', async () => {
    const { service, getSignedUrl } = build();

    const listed = await service.getLibrary(USER as any, `${USER.email}/`, { ...OPTIONS, withPresign: false });

    expect(links(listed)).toEqual([null, null]);
    expect(getSignedUrl).not.toHaveBeenCalled();
  });
});
