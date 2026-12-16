export type ApiErrorType = "http" | "network" | "parse" | "unknown";

export type ApiErrorPayload = {
  type: ApiErrorType;
  message: string;
  code?: string;
  status?: number;
  url?: string;
  bodyPreview?: string;
  headers?: Record<string, string>;
};

export type ApiInvokeSuccess<T> = {
  ok: true;
  data: T;
};

export type ApiInvokeFailure = {
  ok: false;
  error: ApiErrorPayload;
};

export type ApiInvokeResult<T> = ApiInvokeSuccess<T> | ApiInvokeFailure;

/** The local account and server that own a Misskey note ID. */
export type MisskeyStreamAccount = { userId: string; instanceUrl: string };

/** A single mounted view of a note, retained across socket reconnects. */
export type MisskeyNoteSubscription = MisskeyStreamAccount & { postId: string; subscriptionId: string };

/** A fresh identity for each physical WebSocket, including automatic retries. */
export type MisskeyStreamConnection = MisskeyStreamAccount & { connectionId: string };

/** Renderer requests to the main process. Credentials stay with the transport. */
export interface IpcSendEventMaps {
  "stream:sub-note": MisskeyNoteSubscription;
  "stream:unsub-note": MisskeyNoteSubscription;
  "stream:opened": MisskeyStreamConnection;
  "stream:closed": Pick<MisskeyStreamConnection, "connectionId">;
}

/** A subscription change for exactly one socket in the timeline window. */
export type MisskeyNoteCommand = {
  connectionId: string;
  type: "subNote" | "unsubNote";
  postId: string;
};
