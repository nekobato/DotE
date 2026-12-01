import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NodeSavedSession } from "@atproto/oauth-client-node";
import clientMetadata from "../../public/bluesky-client-metadata.json";
import { BLUESKY_RECONNECT_REQUIRED } from "../../shared/bluesky-oauth";
import { notifyOAuthRedirect } from "../oauth/callback-router";
import { resetCachedBlueskyClient } from "../oauth/client";
import { blueskyCheckSession, blueskyGetTimeline } from "./bluesky";
import { blueskyReconnect } from "./bluesky-oauth";

const { getAccountDid, saveReconnection, getSession, deleteSession, openExternal } = vi.hoisted(() => ({
  getAccountDid: vi.fn(),
  saveReconnection: vi.fn(),
  getSession: vi.fn(),
  deleteSession: vi.fn(),
  openExternal: vi.fn(),
}));

vi.mock("electron", () => ({ shell: { openExternal } }));
vi.mock("electron-log", () => ({ default: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("../db", () => ({
  getBlueskyOAuthConfig: () => ({
    clientId: clientMetadata.client_id,
    redirectUri: clientMetadata.redirect_uris[0],
    scope: clientMetadata.scope,
  }),
  getBlueskyLoopbackRedirectUri: () => clientMetadata.redirect_uris[1],
  getBlueskyAccountDid: getAccountDid,
  saveBlueskyReconnection: saveReconnection,
  getBlueskyOAuthSession: getSession,
  hasBlueskyOAuthSession: (sub: string) => Boolean(getSession(sub)),
  setBlueskyOAuthSession: vi.fn(),
  deleteBlueskyOAuthSession: deleteSession,
}));

const issuer = "https://pds.example";
const did = "did:web:alice.example";
const otherDid = "did:web:bob.example";
const redirectUri = clientMetadata.redirect_uris[0];
const scope = clientMetadata.scope;
const authorizationServer = {
  issuer,
  authorization_endpoint: `${issuer}/oauth/authorize`,
  token_endpoint: `${issuer}/oauth/token`,
  revocation_endpoint: `${issuer}/oauth/revoke`,
  pushed_authorization_request_endpoint: `${issuer}/oauth/par`,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  scopes_supported: scope.split(" "),
  token_endpoint_auth_methods_supported: ["none"],
  dpop_signing_alg_values_supported: ["ES256"],
  require_pushed_authorization_requests: true,
  client_id_metadata_document_supported: true,
  authorization_response_iss_parameter_supported: true,
};

let returnedDid: string;
let par: URLSearchParams;
let refreshResponse: () => Response;
let timelineResponse: () => Response;

const oauthResponse = () =>
  Response.json({
    sub: returnedDid,
    scope,
    token_type: "DPoP",
    access_token: "fixture-access",
    refresh_token: "fixture-refresh",
    expires_in: 3600,
  });

const fetchFixture: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (request.url === clientMetadata.client_id) return Response.json(clientMetadata);
  if (url.pathname === "/.well-known/did.json") {
    return Response.json({
      id: `did:web:${url.hostname}`,
      service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: issuer }],
    });
  }
  if (url.pathname === "/.well-known/oauth-protected-resource") {
    return Response.json({ resource: issuer, authorization_servers: [issuer] });
  }
  if (url.pathname === "/.well-known/oauth-authorization-server") return Response.json(authorizationServer);
  if (url.pathname === "/oauth/par") {
    par = new URLSearchParams(await request.text());
    return Response.json(
      { request_uri: "urn:ietf:params:oauth:request_uri:fixture", expires_in: 120 },
      { status: 201 },
    );
  }
  if (url.pathname === "/oauth/token") {
    const form = new URLSearchParams(await request.text());
    return form.get("grant_type") === "refresh_token" ? refreshResponse() : oauthResponse();
  }
  if (url.pathname === "/oauth/revoke") return new Response();
  if (url.pathname === "/xrpc/app.bsky.feed.getTimeline") return timelineResponse();
  throw new Error(`Unexpected fixture request: ${request.url}`);
};

beforeEach(() => {
  resetCachedBlueskyClient();
  returnedDid = did;
  refreshResponse = oauthResponse;
  timelineResponse = () => Response.json({ feed: [] });
  getAccountDid.mockReset().mockReturnValue(did);
  saveReconnection.mockReset().mockReturnValue({ did });
  getSession.mockReset();
  deleteSession.mockReset();
  openExternal.mockReset().mockImplementation(async () => {
    // A callback left by an earlier attempt cannot complete this authorization.
    notifyOAuthRedirect(`${redirectUri}?state=old&error=access_denied`);
    const callback = new URLSearchParams({ state: par.get("state")!, code: "fixture-code", iss: issuer });
    notifyOAuthRedirect(`${redirectUri}?${callback}`);
  });
  vi.stubGlobal("fetch", fetchFixture);
});

afterEach(() => vi.unstubAllGlobals());

describe("Bluesky browser reconnection", () => {
  it("starts with the saved DID and commits a fresh SDK session for the existing account", async () => {
    expect(await blueskyReconnect({ userId: "existing" })).toEqual({ did });

    expect(getAccountDid).toHaveBeenCalledExactlyOnceWith("existing");
    expect(par.get("login_hint")).toBe(did);
    expect(openExternal).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/pds\.example\/oauth\/authorize\?/));
    expect(saveReconnection).toHaveBeenCalledExactlyOnceWith(
      "existing",
      expect.objectContaining({ tokenSet: expect.objectContaining({ sub: did, iss: issuer }) }),
    );
  });

  it("rejects another account without touching either persisted session", async () => {
    returnedDid = otherDid;

    await expect(blueskyReconnect({ userId: "existing" })).rejects.toThrow();
    expect(saveReconnection).not.toHaveBeenCalled();
    expect(getSession).not.toHaveBeenCalled();
    expect(deleteSession).not.toHaveBeenCalled();
  });

  it("allows another attempt after the browser cannot be opened", async () => {
    openExternal.mockRejectedValueOnce(new Error("Browser unavailable"));

    await expect(blueskyReconnect({ userId: "existing" })).rejects.toThrow("Browser unavailable");
    expect(saveReconnection).not.toHaveBeenCalled();
    await expect(blueskyReconnect({ userId: "existing" })).resolves.toEqual({ did });
  });

  it("distinguishes a transient refresh failure from an invalid grant or a missing session", async () => {
    await expect(blueskyCheckSession({ did })).rejects.toMatchObject({ details: { code: BLUESKY_RECONNECT_REQUIRED } });
    await blueskyReconnect({ userId: "existing" });

    const session: NodeSavedSession = saveReconnection.mock.calls[0][1];
    getSession.mockReturnValue({ ...session, tokenSet: { ...session.tokenSet, expires_at: "2000-01-01T00:00:00Z" } });
    await expect(blueskyCheckSession({ did })).resolves.toBeUndefined();
    refreshResponse = () => Response.json({ error: "server_error" }, { status: 503 });
    await expect(blueskyCheckSession({ did })).rejects.not.toHaveProperty("details.code");
    expect(deleteSession).not.toHaveBeenCalled();

    refreshResponse = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    await expect(blueskyCheckSession({ did })).rejects.toMatchObject({ details: { code: BLUESKY_RECONNECT_REQUIRED } });
    expect(deleteSession).toHaveBeenCalledExactlyOnceWith(did);
  });

  it("requires reconnection on a timeline token rejection only after the SDK discards the session", async () => {
    await blueskyReconnect({ userId: "existing" });
    getSession.mockReturnValue(saveReconnection.mock.calls[0][1]);
    deleteSession.mockImplementation(() => getSession.mockReturnValue(undefined));
    timelineResponse = () =>
      Response.json(
        { error: "InvalidToken" },
        { status: 401, headers: { "www-authenticate": 'DPoP error="invalid_token"' } },
      );

    refreshResponse = () => Response.json({ error: "server_error" }, { status: 503 });
    await expect(blueskyGetTimeline({ did })).rejects.not.toHaveProperty("details.code");
    expect(deleteSession).not.toHaveBeenCalled();

    refreshResponse = oauthResponse;
    await expect(blueskyGetTimeline({ did })).rejects.toMatchObject({ details: { code: BLUESKY_RECONNECT_REQUIRED } });
    expect(deleteSession).toHaveBeenCalledExactlyOnceWith(did);
  });
});
