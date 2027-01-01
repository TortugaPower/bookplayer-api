import { IRequest, IResponse, INext } from '../../types/http';
import { SubscriptionService } from '../../services/SubscriptionService';
import { UserDB } from '../../services/db/UserDB';
import { SubscriptionTier } from '../../types/user';
import { ApiErrorCode } from '../../types/apiError';

const subscriptionService = new SubscriptionService();
const userDB = new UserDB();

export const checkSubscription = async (
  req: IRequest,
  res: IResponse,
  next: INext,
): Promise<void> => {
  try {
    if (req.accountDeleted) {
      return res.status(400).json({
        // Shown to the person by the apps, and true for a merged account too:
        // signing in again opens the one that was kept.
        message:
          'This BookPlayer account no longer exists. Sign out, then sign in again to keep syncing.',
        // The released apps know this code, and hold everything after the first
        // one. They would take a new code for a problem with a single task, and
        // pile up one for every save while a book plays.
        error: ApiErrorCode.NOT_SUBSCRIBED,
        // For the apps to come, which can tell the two apart.
        reason: 'account_deleted',
      });
    }
    const user = req.user;
    if (!user?.id_user) {
      return res.status(400).json({ message: 'the user is invalid' });
    }
    // Older Apple-login JWTs don't carry external_id; fall back to a DB lookup
    // for those. New Apple + passkey logins include it directly on the token.
    const externalId = user.external_id || (await userDB.getExternalIdByUserId(user.id_user));
    const subState = await subscriptionService.isActive(externalId);
    if (!subState?.active) {
      // The code tells the apps to stop, so it goes only on a negative RC
      // confirmed. When RC couldn't be reached the answer is the same 400
      // without it, which the apps keep retrying.
      return res.status(400).json({
        message: 'You are not subscribed',
        ...(subState?.verified === 'rc' ? { error: ApiErrorCode.NOT_SUBSCRIBED } : {}),
      });
    }
    req.user.subscriptions = subState.subscriptions
    next();
  } catch (error) {
    next(error);
  }
};

export const requireSubscription = (allowedTypes: SubscriptionTier[]) => {
  return async (req: IRequest, res: IResponse, next: INext): Promise<void> => {
    if (!req.user) {
      res.status(400).json({ message: 'User data missing.' });
      return;
    }
    const hasTier = (subs?: SubscriptionTier[]) =>
      subs?.some((t: SubscriptionTier) => allowedTypes.includes(t));

    if (hasTier(req.user.subscriptions)) {
      next();
      return;
    }

    // Local/cached tiers don't satisfy the requirement, but they can lag a
    // recent upgrade (e.g. lite → pro before the pro webhook is processed).
    // Before denying a paid action, confirm the live entitlements with RC.
    const externalId =
      req.user.external_id ||
      (await userDB.getExternalIdByUserId(req.user.id_user));
    const live = await subscriptionService.fetchLiveEntitlements(externalId);
    if (live?.active && hasTier(live.subscriptions as SubscriptionTier[])) {
      req.user.subscriptions = live.subscriptions;
      next();
      return;
    }

    // `live` is null when RC couldn't be reached: same 403, but without the
    // code that tells the apps to stop.
    res.status(403).json({
      message: `Requires one of: ${allowedTypes.join(', ')}`,
      ...(live ? { error: ApiErrorCode.TIER_REQUIRED } : {}),
    });
  };
};
