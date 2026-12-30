/**
 * ListeningController
 *
 * `/v1/stats` handlers. Open to every signed-in user (no subscription check):
 * the stats cover free users too. Bodies are validated by the router
 * (validateBody), so handlers trust their shape.
 */
import { logger } from '../../services/LoggerService';
import { ListeningService } from './ListeningService';
import { IRequest, IResponse } from '../../types/http';
import {
  PostListeningSessionsBody,
  PutListeningStatsPreferenceBody,
} from './validation';

export class ListeningController {
  private readonly _logger = logger;

  constructor(
    private _service: ListeningService = new ListeningService(),
  ) {}

  public async postSessions(
    req: IRequest,
    res: IResponse,
  ): Promise<IResponse> {
    const user = req.user;
    if (!user) {
      return res.status(403).json({ message: 'The user is invalid' });
    }
    const { sessions } = req.body as PostListeningSessionsBody;
    const result = await this._service.saveSessions(
      user.id_user,
      sessions,
    );
    if (result === null) {
      return res.status(500).json({ message: 'Internal error' });
    }
    return res.json(result);
  }

  public async getPreference(
    req: IRequest,
    res: IResponse,
  ): Promise<IResponse> {
    const user = req.user;
    if (!user) {
      return res.status(403).json({ message: 'The user is invalid' });
    }
    const collect = await this._service.isCollecting(user.id_user);
    if (collect === null) {
      return res.status(500).json({ message: 'Internal error' });
    }
    return res.json({ collect });
  }

  public async putPreference(
    req: IRequest,
    res: IResponse,
  ): Promise<IResponse> {
    const user = req.user;
    if (!user) {
      return res.status(403).json({ message: 'The user is invalid' });
    }
    const { collect } = req.body as PutListeningStatsPreferenceBody;
    const saved = await this._service.setCollecting(
      user.id_user,
      collect,
    );
    if (saved === null) {
      this._logger.log({
        origin: 'ListeningController.putPreference',
        message: 'Failed to save the preference',
        data: { user: user.id_user },
      });
      return res.status(500).json({ message: 'Internal error' });
    }
    return res.json({ collect });
  }
}
