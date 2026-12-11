import express from 'express';
import { UserController } from '../controllers/UserController';
import { SubscriptionController } from '../controllers/SubscriptionController';
import { UserPreferencesController } from '../controllers/UserPreferencesController';
import { authRateLimiter } from './middlewares/rateLimit';
import { checkSubscription, requireSubscription } from './middlewares/subscription';
import { IntegrationController } from '../controllers/IntegrationController';
import { SubscriptionTierEnum } from '../types/user';
import { validateBody } from '../validation/validate';
import {
  putIntegrationSchema,
  deleteIntegrationSchema,
} from '../validation/integration';

const UserRouter = express.Router();
const controller = new UserController();
const subscription = new SubscriptionController();
const preferences = new UserPreferencesController();
const integrations = new IntegrationController();

// Integration servers belong to streamed items, which only the cloud-data
// tiers sync (same tiers as /v1/library).
const requireCloudData = requireSubscription([
  SubscriptionTierEnum.PRO,
  SubscriptionTierEnum.LITE,
]);

UserRouter.get('/', (req, res, next) =>
  controller.getAuth(req, res).catch(next),
);
UserRouter.post('/login', authRateLimiter, (req, res, next) =>
  controller.initLogin(req, res).catch(next),
);
UserRouter.get('/logout', (req, res, next) =>
  controller.logout(req, res).catch(next),
);
UserRouter.post('/second_onboarding', (req, res, next) =>
  controller.secondOnboarding(req, res).catch(next),
);
UserRouter.post('/events', (req, res, next) =>
  controller.userEventsHandler(req, res).catch(next),
);
UserRouter.post('/revenuecat', (req, res, next) =>
  subscription.revenuecatWebhook(req, res).catch(next),
);
UserRouter.delete('/delete', (req, res, next) =>
  controller.deleteAccount(req, res).catch(next),
);
UserRouter.get('/preferences', checkSubscription, (req, res, next) =>
  preferences.getPreferences(req, res).catch(next),
);
UserRouter.patch('/preferences', checkSubscription, (req, res, next) =>
  preferences.setPreferences(req, res).catch(next),
);
UserRouter.delete('/preferences', checkSubscription, (req, res, next) =>
  preferences.deletePreferences(req, res).catch(next),
);
UserRouter.get('/integrations', checkSubscription, requireCloudData, (req, res, next) =>
  integrations.getIntegrations(req, res).catch(next),
);
UserRouter.put('/integrations', checkSubscription, validateBody(putIntegrationSchema), requireCloudData, (req, res, next) =>
  integrations.putIntegration(req, res).catch(next),
);
UserRouter.delete('/integrations', checkSubscription, validateBody(deleteIntegrationSchema), requireCloudData, (req, res, next) =>
  integrations.deleteIntegration(req, res).catch(next),
);

export default UserRouter;
