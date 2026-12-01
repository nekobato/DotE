import { shell } from "electron";
import crypto from "node:crypto";
import type { AppBskyActorGetProfile } from "@atproto/api";
import { oauthRedirectUriSchema, type OAuthClient } from "@atproto/oauth-client";
import type { NodeSavedSession } from "@atproto/oauth-client-node";
import { createBlueskyOAuthClient, getBlueskyOAuthClient, getBlueskyOAuthEnvironment } from "../oauth/client";
import { waitForOAuthCallback } from "../oauth/callback-router";
import { createBlueskyAgent } from "../oauth/agent";
import { blueskyStateStore, findBlueskyOAuthState } from "../oauth/store";
import { getBlueskyAccountDid, saveBlueskyReconnection } from "../db";

const DEFAULT_BSKY_INSTANCE_URL = "https://bsky.social";
const BLUESKY_OAUTH_TIMEOUT_MS = 5 * 60 * 1000;
let isAuthorizing = false;

const normalizeInstanceUrl = (value?: string): string | undefined => {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const candidate = /^https?:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(candidate);
    return `${url.protocol}//${url.host}`;
  } catch {
    return undefined;
  }
};

type BlueskyOAuthUser = {
  name: string;
  avatarUrl: string;
  instanceUrl: string;
  instanceType: "bluesky";
  token: string;
  blueskySession: {
    did: string;
    handle: string;
    pdsUrl: string;
    authorizationServer: string;
    scope: string;
    tokenType: "DPoP";
    expiresAt?: string;
    active: boolean;
  };
};

export type BlueskyOAuthLoginParams = {
  handle: string;
  instanceUrl?: string;
  clientId?: string;
  redirectUri?: string;
  scope?: string;
};

const authorizeInBrowser = async (client: OAuthClient, identifier: string, redirectUri: string, scope: string) => {
  const redirect = oauthRedirectUriSchema.safeParse(redirectUri);
  if (!redirect.success) throw new Error("Bluesky OAuth redirect URI is invalid");
  if (isAuthorizing) throw new Error("Blueskyのブラウザ認証が進行中です");

  isAuthorizing = true;
  const state = crypto.randomUUID();
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error("Blueskyの認証がタイムアウトしました")),
    BLUESKY_OAUTH_TIMEOUT_MS,
  );

  try {
    const authorizeUrl = await client.authorize(identifier, {
      state,
      redirect_uri: redirect.data,
      scope,
      signal: controller.signal,
    });
    const callbackState = findBlueskyOAuthState(state);
    if (!callbackState) throw new Error("Bluesky OAuth authorization state is missing");

    const [params] = await Promise.all([
      waitForOAuthCallback(redirect.data, callbackState, controller.signal),
      shell.openExternal(authorizeUrl.toString()),
    ]);
    const { session, state: returnedState } = await client.callback(params, { redirect_uri: redirect.data });
    if (returnedState !== state) throw new Error("State mismatch detected during Bluesky OAuth callback");
    return session;
  } finally {
    clearTimeout(timeout);
    controller.abort();
    const callbackState = findBlueskyOAuthState(state);
    if (callbackState) await blueskyStateStore.del(callbackState);
    isAuthorizing = false;
  }
};

export const blueskyStartOAuth = async ({
  handle,
  instanceUrl,
  clientId,
  redirectUri,
  scope,
}: BlueskyOAuthLoginParams): Promise<BlueskyOAuthUser> => {
  if (!handle) {
    throw new Error("Bluesky handle is required");
  }

  const fallbackInstanceUrl = normalizeInstanceUrl(instanceUrl);

  const env = getBlueskyOAuthEnvironment();
  const resolvedClientId = clientId ?? env.clientId;
  const resolvedScope = scope ?? env.scope;
  const client = await getBlueskyOAuthClient(resolvedClientId);
  const session = await authorizeInBrowser(client, handle, redirectUri ?? env.redirectUri, resolvedScope);
  const tokenInfo = await session.getTokenInfo();

  const agent = createBlueskyAgent(session);
  const profile = await agent.getProfile({ actor: session.did });
  const profileData = profile.data as AppBskyActorGetProfile.OutputSchema;

  const scopeValueRaw = (tokenInfo.scope ?? resolvedScope) || "";
  const scopeValue = Array.isArray(scopeValueRaw) ? scopeValueRaw.join(" ") : scopeValueRaw;

  const resolvedPdsOrigin = normalizeInstanceUrl(tokenInfo.aud) ?? fallbackInstanceUrl ?? DEFAULT_BSKY_INSTANCE_URL;

  return {
    name: profileData.handle,
    avatarUrl: profileData.avatar ?? "",
    instanceUrl: resolvedPdsOrigin,
    instanceType: "bluesky",
    token: "",
    blueskySession: {
      did: session.did,
      handle: profileData.handle,
      pdsUrl: String(tokenInfo.aud),
      authorizationServer: String(tokenInfo.iss),
      scope: scopeValue,
      tokenType: "DPoP",
      expiresAt: tokenInfo.expiresAt?.toISOString(),
      active: true,
    },
  };
};

export const blueskyReconnect = async ({ userId }: { userId: string }) => {
  const did = getBlueskyAccountDid(userId);
  const { redirectUri, scope } = getBlueskyOAuthEnvironment();
  const { clientMetadata } = await getBlueskyOAuthClient();
  let pendingSession: NodeSavedSession | undefined;

  // The SDK replaces any existing session for the authorized DID during callback.
  // Stage the result so selecting another account cannot revoke or overwrite its session.
  const client = createBlueskyOAuthClient(clientMetadata, {
    async get(sub) {
      return sub === did ? pendingSession : undefined;
    },
    async set(sub, session) {
      if (sub !== did) throw new Error("再接続するアカウントが一致しません");
      pendingSession = session;
    },
    async del(sub) {
      if (sub === did) pendingSession = undefined;
    },
  });

  try {
    const session = await authorizeInBrowser(client, did, redirectUri, scope);
    if (session.did !== did || !pendingSession) throw new Error("再接続するアカウントが一致しません");
    return saveBlueskyReconnection(userId, pendingSession);
  } catch (error) {
    if (pendingSession) await client.revoke(did).catch(() => {});
    throw error;
  }
};
