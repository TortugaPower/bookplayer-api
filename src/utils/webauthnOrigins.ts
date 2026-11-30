/**
 * The web origins allowed to complete passkey ceremonies on top of
 * `https://<WEBAUTHN_RP_ID>`: `WEBAUTHN_WEB_ORIGINS`, comma-separated (e.g.
 * `https://web.bookplayer.app`, which may use the parent domain as its RP ID).
 *
 * WebAuthn compares the origin the browser reports byte for byte, and browsers
 * report a bare serialized origin, so each entry must already be one: `https`,
 * no path, query or trailing slash, no default port. `http://localhost` (any
 * port) is allowed only outside production, for a local web client. Entries are
 * trimmed and empty ones dropped; anything else throws, so a typo fails the boot
 * (config/envs.ts) instead of silently rejecting every web sign-in.
 */
export function parseWebAuthnWebOrigins(
  value: string | undefined,
  isProduction: boolean,
): string[] {
  return (value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      let url: URL;
      try {
        url = new URL(entry);
      } catch {
        throw new Error(`WEBAUTHN_WEB_ORIGINS: "${entry}" is not a URL`);
      }
      if (url.origin !== entry) {
        throw new Error(
          `WEBAUTHN_WEB_ORIGINS: "${entry}" must be a bare origin like "${url.origin}" (no path, query or trailing slash)`,
        );
      }
      const isLocalhost = url.protocol === 'http:' && url.hostname === 'localhost';
      if (url.protocol !== 'https:' && !(isLocalhost && !isProduction)) {
        throw new Error(
          `WEBAUTHN_WEB_ORIGINS: "${entry}" must use https${isProduction ? '' : ' (http is allowed only for localhost)'}`,
        );
      }
      return entry;
    });
}
