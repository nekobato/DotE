import { EventEmitter } from "node:events";
import { URL } from "node:url";
import { waitForOAuthCallback as waitForLoopbackCallback } from "./loopback-server";

const CALLBACK_EVENT = "callback";

const emitter = new EventEmitter();

const isHttpScheme = (protocol: string) => protocol === "http:" || protocol === "https:";

const matchesTarget = (candidate: URL, target: URL): boolean => {
  return (
    candidate.protocol === target.protocol &&
    candidate.hostname === target.hostname &&
    candidate.port === target.port &&
    candidate.pathname === target.pathname
  );
};

export const notifyOAuthRedirect = (callbackUrl: string) => {
  try {
    emitter.emit(CALLBACK_EVENT, new URL(callbackUrl));
  } catch {
    console.error("[oauth] Failed to parse redirect URI");
  }
};

export const waitForOAuthCallback = async (
  redirectUri: string,
  state: string,
  signal: AbortSignal,
): Promise<URLSearchParams> => {
  signal.throwIfAborted();
  const target = new URL(redirectUri);

  if (isHttpScheme(target.protocol)) {
    return waitForLoopbackCallback(redirectUri, state, signal);
  }

  return new Promise((resolve, reject) => {
    const onCallback = (url: URL) => {
      if (!matchesTarget(url, target) || url.searchParams.get("state") !== state) return;
      cleanup();
      resolve(url.searchParams);
    };

    const onAbort = () => {
      cleanup();
      reject(signal.reason);
    };

    const cleanup = () => {
      emitter.removeListener(CALLBACK_EVENT, onCallback);
      signal.removeEventListener("abort", onAbort);
    };

    emitter.on(CALLBACK_EVENT, onCallback);
    signal.addEventListener("abort", onAbort, { once: true });
  });
};
