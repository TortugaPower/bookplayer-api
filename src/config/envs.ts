import path from 'path';
import envSchema from 'env-schema';
import S from 'fluent-json-schema';
import { parseWebAuthnWebOrigins } from '../utils/webauthnOrigins';
import { parseIntegrationsKey } from '../utils/integrationCrypto';

export const Envs = () => {
  const result = require('dotenv').config({
    path: path.join(
      __dirname,
      `../../${process.env.NODE_ENV ? `.${process.env.NODE_ENV}` : '.development'
      }.env`,
    ),
  });

  // In ECS/Docker, env vars are injected directly, so .env file may not exist
  // Only throw if file doesn't exist AND required env vars are missing
  if (result.error && !process.env.DB_HOST) {
    throw new Error(result.error);
  }

  const scheme = {
    // Use process.env directly (works with both .env file and injected env vars)
    data: process.env,
    schema: S.object()
      .prop(
        'NODE_ENV',
        S.string().enum(['development', 'testing', 'production']).required(),
      )
      .prop('API_PORT', S.string().required())
      .prop('DB_HOST', S.string().required())
      .prop('DB_USER', S.string().required())
      .prop('DB_PASSWORD', S.string().required())
      .prop('DB_DATABASE', S.string().required())
      .prop('S3_BUCKET', S.string().required())
      .prop('S3_REGION', S.string().required())
      .prop('APPLE_CLIENT_ID', S.string().required())
      // Comma-separated Google OAuth client ids whose ID tokens /user/login
      // accepts: the Android app's and the web app's.
      .prop('GOOGLE_CLIENT_ID', S.string().required())
      .prop('APP_SECRET', S.string().required())
      .prop('REVENUECAT_HEADER', S.string().required())
      .prop('REVENUECAT_API', S.string().required())
      .prop('REVENUECAT_KEY', S.string().required())
      .prop('REVENUECAT_API_V2', S.string().required())
      .prop('REVENUECAT_API_V2_KEY', S.string().required())
      .prop('REVENUECAT_PROJECT_ID', S.string().required())
      // RC internal entitlement object ids -> tier. Stable per project; used to
      // translate v2 active_entitlements (which return internal ids) to tiers.
      .prop('REVENUECAT_ENTITLEMENT_PRO', S.string().required())
      .prop('REVENUECAT_ENTITLEMENT_PLUS', S.string().required())
      .prop('REVENUECAT_ENTITLEMENT_LITE', S.string().required())
      .prop('PROXY_FILE_URL', S.string().required())
      .prop('APP_VERSION', S.string().required())
      .prop('WEBAUTHN_RP_ID', S.string())
      .prop('WEBAUTHN_RP_NAME', S.string())
      // Optional, comma-separated: web origins allowed to complete passkey ceremonies
      // besides https://<WEBAUTHN_RP_ID> (e.g. https://web.bookplayer.app).
      .prop('WEBAUTHN_WEB_ORIGINS', S.string())
      // 32 bytes, base64: encrypts integrations' custom headers at rest
      // (utils/integrationCrypto.ts). Required in production; elsewhere the
      // integration routes answer 500 until it's set.
      .prop('INTEGRATIONS_ENCRYPTION_KEY', S.string())
      .prop('ANDROID_RELEASE_HASH', S.string().required()),
  };
  envSchema(scheme);
  // Fail the boot on a missing (production) or malformed key rather than on
  // the first saved integration.
  const integrationsKey = parseIntegrationsKey(
    process.env.INTEGRATIONS_ENCRYPTION_KEY,
  );
  if (!integrationsKey && process.env.NODE_ENV === 'production') {
    throw new Error('INTEGRATIONS_ENCRYPTION_KEY is required in production');
  }
  // Fail the boot on a malformed entry rather than reject every web passkey ceremony.
  parseWebAuthnWebOrigins(
    process.env.WEBAUTHN_WEB_ORIGINS,
    process.env.NODE_ENV === 'production',
  );
};

export default Envs;
