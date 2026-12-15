/**
 * IntegrationController
 *
 * HTTP handlers for `/v1/user/integrations` (GET / PUT / DELETE). Routes are
 * gated by auth + `checkSubscription` + cloud-data tiers and validate bodies
 * with zod at the router.
 *
 *   200 — success
 *   403 — `req.user` missing
 *   409 — PUT: the uuid already belongs to another of the user's servers
 *         (`uuid_conflict`)
 *   422 — body failed validation (`invalid_request`, from `validateBody`)
 *   500 — failed DB read or write (the apps retry)
 */
import { logger } from '../services/LoggerService';
import { IntegrationService } from '../services/IntegrationService';
import { IRequest, IResponse } from '../types/http';
import { ApiError } from '../types/apiError';
import {
  DeleteIntegrationBody,
  PutIntegrationBody,
} from '../validation/integration';

export class IntegrationController {
  private readonly _logger = logger;

  constructor(
    private _integrationService: IntegrationService = new IntegrationService(),
  ) {}

  public async getIntegrations(
    req: IRequest,
    res: IResponse,
  ): Promise<IResponse> {
    try {
      const user = req.user;
      if (!user) {
        return res.status(403).json({ message: 'The user is invalid' });
      }

      const integrations = await this._integrationService.getIntegrations(
        user.id_user,
      );
      if (integrations === null) {
        return res.status(500).json({ message: 'Internal error' });
      }

      return res.json({ integrations });
    } catch (err) {
      this._logger.log(
        {
          origin: 'IntegrationController.getIntegrations',
          message: err.message,
          data: { user: req.user?.id_user },
        },
        'error',
      );
      return res.status(500).json({ message: 'Internal error' });
    }
  }

  public async putIntegration(
    req: IRequest,
    res: IResponse,
  ): Promise<IResponse> {
    try {
      const user = req.user;
      if (!user) {
        return res.status(403).json({ message: 'The user is invalid' });
      }

      const integration = await this._integrationService.saveIntegration(
        user.id_user,
        req.body as PutIntegrationBody,
      );
      if (!integration) {
        return res.status(500).json({ message: 'Internal error' });
      }

      return res.json({ integration });
    } catch (err) {
      if (err instanceof ApiError) {
        return res
          .status(err.statusCode)
          .json({ message: err.message, error: err.code });
      }
      this._logger.log(
        {
          origin: 'IntegrationController.putIntegration',
          message: err.message,
          data: { user: req.user?.id_user },
        },
        'error',
      );
      return res.status(500).json({ message: 'Internal error' });
    }
  }

  public async deleteIntegration(
    req: IRequest,
    res: IResponse,
  ): Promise<IResponse> {
    try {
      const user = req.user;
      if (!user) {
        return res.status(403).json({ message: 'The user is invalid' });
      }

      const { hostId } = req.body as DeleteIntegrationBody;
      const result = await this._integrationService.deleteIntegration(
        user.id_user,
        hostId,
      );
      if (result === null) {
        return res.status(500).json({ message: 'Internal error' });
      }

      return res.json({ success: true });
    } catch (err) {
      this._logger.log(
        {
          origin: 'IntegrationController.deleteIntegration',
          message: err.message,
          data: { user: req.user?.id_user },
        },
        'error',
      );
      return res.status(500).json({ message: 'Internal error' });
    }
  }
}
