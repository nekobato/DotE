/**
 * Public Bluesky OAuth client metadata URL.
 * This value is not secret and is intended to be embedded in the app.
 */
export const BLUESKY_CLIENT_ID = "https://nekobato.github.io/DotE/bluesky-client-metadata.json";

/**
 * Spec-compliant custom scheme redirect URI for the native desktop app.
 */
export const BLUESKY_REDIRECT_URI = "io.github.nekobato:/oauth/bluesky/callback";

/**
 * Minimal Bluesky OAuth scope used by this application.
 */
export const BLUESKY_SCOPE = "atproto transition:generic";

export const BLUESKY_RECONNECT_REQUIRED = "bluesky_reconnect_required";
