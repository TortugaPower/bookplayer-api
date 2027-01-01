import { IRequest, IResponse, INext } from '../../types/http';

const APP_VERSION = /^[a-z]+\/\d+\.\d+\.\d+$/;

/**
 * Reads which app sent the request, and its version, from `x-app-version` into
 * `req.app_version`: `ios/6.2.0`, `watchos/…`, `android/…`, `wearos/…`, `web/…` or
 * `desktop/…`. Versions released before the header send nothing. Anything else
 * that isn't `name/X.Y.Z` counts as nothing too, so no request is refused here.
 */
export const appVersion = (
  req: IRequest,
  _res: IResponse,
  next: INext,
): void => {
  const value = req.headers['x-app-version'];
  if (APP_VERSION.test(value)) req.app_version = value;
  next();
};
