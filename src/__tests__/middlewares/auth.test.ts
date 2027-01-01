import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import JWT from 'jsonwebtoken';

const mockIsDeleted = jest.fn<(userId: number) => Promise<boolean | null>>();

jest.mock('../../services/db/UserDB', () => ({
  UserDB: jest.fn().mockImplementation(() => ({ isDeleted: mockIsDeleted })),
}));

// eslint-disable-next-line import/first
import loggedUser from '../../api/middlewares/auth';

describe('auth middleware', () => {
  const user = { id_user: 7, email: 'jane@example.com', external_id: 'ext-7' };
  const signedIn = () => ({ headers: { authorization: `Bearer ${JWT.sign(user, process.env.APP_SECRET)}` } } as any);
  let next: jest.Mock;

  beforeEach(() => {
    mockIsDeleted.mockReset();
    next = jest.fn();
  });

  it('reads the user of an account that exists', async () => {
    mockIsDeleted.mockResolvedValue(false);
    const req = signedIn();

    await loggedUser(req, {}, next);

    expect(mockIsDeleted).toHaveBeenCalledWith(7);
    expect(req.user).toMatchObject(user);
    expect(req.accountDeleted).toBeUndefined();
    expect(next).toHaveBeenCalledWith();
  });

  it("takes a deleted account's token for no token, and says why", async () => {
    mockIsDeleted.mockResolvedValue(true);
    const req = signedIn();

    await loggedUser(req, {}, next);

    expect(req.user).toBeUndefined();
    expect(req.accountDeleted).toBe(true);
    expect(next).toHaveBeenCalledWith();
  });

  it('answers a failed read with an error the apps retry, never as if the account existed', async () => {
    mockIsDeleted.mockResolvedValue(null);
    const req = signedIn();

    await loggedUser(req, {}, next);

    expect(req.user).toBeUndefined();
    expect(req.accountDeleted).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });

  it.each([
    ['no token', {}],
    ['a token that was not signed here', { authorization: `Bearer ${JWT.sign(user, 'another secret')}` }],
  ])('lets %s through without a user, and without a read', async (_name, headers) => {
    const req = { headers } as any;

    await loggedUser(req, {}, next);

    expect(req.user).toBeUndefined();
    expect(mockIsDeleted).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith();
  });
});
