import { IRequest, IResponse, INext } from '../../types/http';
import JWT, { JwtPayload } from 'jsonwebtoken';
import { UserDB } from '../../services/db/UserDB';

const userDB = new UserDB();

/**
 * Reads the signed-in user from the request's token, and never refuses a
 * request by itself: without a valid token, `req.user` stays empty.
 *
 * Tokens never expire, so a deleted account's is still valid. It counts as no
 * token, and `req.accountDeleted` says why: `checkSubscription` answers that the
 * account is gone, while signing in, passkey sign-up and events work as they do
 * signed out (iOS sends the token of an app that was removed along with the next
 * sign-in).
 */
const loggedUser = async (
  req: IRequest,
  _res: IResponse,
  next: INext,
): Promise<void> => {
  const authorization = req.headers?.authorization;
  if (!authorization) return next();

  const token = authorization.replace('Bearer', '').trim();
  let decoded: JwtPayload;
  try {
    decoded = JWT.verify(token, process.env.APP_SECRET) as JwtPayload;
  } catch (err) {
    return next();
  }

  const isDeleted = await userDB.isDeleted(decoded.id_user);
  // A failed read must not pass for "not deleted": once the account's rows are
  // erased, its listing is an empty library, and Android removes the books an
  // empty listing leaves out. The apps retry a 500.
  if (isDeleted === null) {
    return next(new Error('The account could not be checked'));
  }

  if (isDeleted) {
    req.accountDeleted = true;
  } else {
    req.user = decoded;
  }
  return next();
};

export default loggedUser;
