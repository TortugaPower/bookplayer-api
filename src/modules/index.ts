import type { AppModule } from './types';
import { listeningModule } from './listening';

// Every self-contained feature module. Removing one from this list unmounts
// its routes and stops account deletion from calling it; its tables stay
// until a migration drops them.
export const modules: AppModule[] = [listeningModule];

export type { AppModule } from './types';
