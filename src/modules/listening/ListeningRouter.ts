import express from 'express';
import { IRequest, IResponse, INext } from '../../types/http';
import { ListeningController } from './ListeningController';
import { validateBody } from '../../validation/validate';
import {
  postListeningSessionsSchema,
  putListeningStatsPreferenceSchema,
} from './validation';

// Listening statistics, for every signed-in user: no subscription check.
export function createListeningRouter(
  controller: ListeningController = new ListeningController(),
): express.Router {
  const router = express.Router();

  // Signed-in users only, checked before the body is validated so a request
  // without a token is a 403, not a 422.
  router.use((req: IRequest, res: IResponse, next: INext) => {
    if (!req.user) {
      return res.status(403).json({ message: 'The user is invalid' });
    }
    next();
  });

  router.post(
    '/sessions',
    validateBody(postListeningSessionsSchema),
    (req, res, next) => controller.postSessions(req, res).catch(next),
  );
  router.get('/preference', (req, res, next) =>
    controller.getPreference(req, res).catch(next),
  );
  router.put(
    '/preference',
    validateBody(putListeningStatsPreferenceSchema),
    (req, res, next) => controller.putPreference(req, res).catch(next),
  );

  return router;
}
