import { AppModule } from '../types';
import { createListeningRouter } from './ListeningRouter';
import { ListeningService } from './ListeningService';

// Listening statistics (README.md). The only file outside this folder that
// knows about it is src/modules/index.ts.
export const listeningModule: AppModule = {
  name: 'listening',
  basePath: '/stats',
  createRouter: () => createListeningRouter(),
  deleteUserData: (user_id, trx) =>
    new ListeningService().deleteUserData(user_id, trx),
};
