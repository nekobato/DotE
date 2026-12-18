import { baseHeader } from "./request";
import fetch from "electron-fetch";
import {
  ApiError,
  buildMultipartFormData,
  requestFormData,
  requestJson,
  requestJsonWithHeaders,
  resolveUploadFileData,
} from "./helpers";
import { getInstanceMetaCache, setInstanceMetaCache } from "../db";
import {
  MASTODON_SEARCH_PAGE_SIZE,
  mastodonRelationshipActions,
  type MastodonRelationshipAction,
  type MastodonSearchType,
} from "../../shared/types/mastodon";

const INSTANCE_META_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

type MastodonAccess = { instanceUrl: string; token: string };

const authorization = (token: string) => ({ ...baseHeader, Authorization: `Bearer ${token}` });

const resourceId = (id: string) => {
  if (!id || id === "." || id === "..") throw new Error("Invalid Mastodon resource ID");
  return encodeURIComponent(id);
};

const nextPageCursor = (link: string | null, endpoint: URL) => {
  const target = link?.match(/<([^>]+)>\s*;\s*rel=(?:"next"|next)(?=\s*(?:[,;]|$))/i)?.[1];
  if (!target) return undefined;
  try {
    // Only use the cursor; never send the account token to a URL from a Link header.
    return new URL(target, endpoint).searchParams.get("max_id") || undefined;
  } catch {
    return undefined;
  }
};

/** Fetch a page and extract its older-page cursor. */
const requestStatusPage = async (url: URL, token: string, limit: number, cursor?: string, timeout?: number) => {
  url.searchParams.set("limit", String(limit));
  if (cursor) url.searchParams.set("max_id", cursor);
  const { data: posts, headers } = await requestJsonWithHeaders<unknown[]>(url.href, {
    headers: authorization(token),
    timeout,
  });
  return { posts, nextCursor: nextPageCursor(headers.get("link"), url) };
};

type MastodonGetMediaResult =
  | {
      state: "processed";
      media: unknown;
    }
  | {
      state: "processing";
      media?: unknown;
    };

/**
 * Check whether cached instance metadata is fresh enough to skip a network request.
 */
const isFreshInstanceMetaCache = (cachedAt: number, now = Date.now()): boolean => {
  return now - cachedAt < INSTANCE_META_CACHE_TTL_MS;
};

export const mastodonRegisterApp = async ({ instanceUrl, clientName }: { instanceUrl: string; clientName: string }) => {
  const url = new URL(`/api/v1/apps`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: "urn:ietf:wg:oauth:2.0:oob",
      scopes: "read write follow",
    }),
  });
};

export const mastodonGetAccessToken = async ({
  instanceUrl,
  clientId,
  clientSecret,
  code,
}: {
  instanceUrl: string;
  clientId: string;
  clientSecret: string;
  code: string;
}) => {
  const url = new URL(`/oauth/token`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: "urn:ietf:wg:oauth:2.0:oob",
    }),
  });
};

export const mastodonGetAccount = async ({ instanceUrl, token }: { instanceUrl: string; token: string }) => {
  const url = new URL(`/api/v1/accounts/verify_credentials`, instanceUrl).toString();
  return requestJson(url, {
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonSearch = ({
  instanceUrl,
  token,
  query,
  type,
  offset = 0,
}: MastodonAccess & { query: string; type: MastodonSearchType; offset?: number }) => {
  const url = new URL("/api/v2/search", instanceUrl);
  const term = query.trim();
  url.searchParams.set("q", term);
  url.searchParams.set("type", type);
  url.searchParams.set("limit", String(MASTODON_SEARCH_PAGE_SIZE));
  if (offset > 0) url.searchParams.set("offset", String(offset));

  const remoteAccount = type === "accounts" && /^@?[^@\s/]+@[^@\s/]+$/.test(term);
  if (remoteAccount || /^https:\/\/\S+$/i.test(term)) url.searchParams.set("resolve", "true");

  return requestJson(url.href, { headers: authorization(token) });
};

export const mastodonGetProfile = ({ instanceUrl, token, id }: MastodonAccess & { id: string }) => {
  const url = new URL(`/api/v1/accounts/${resourceId(id)}`, instanceUrl);
  return requestJson(url.href, { headers: authorization(token) });
};

export const mastodonGetAccountStatuses = ({
  instanceUrl,
  token,
  id,
  cursor,
}: MastodonAccess & { id: string; cursor?: string }) =>
  requestStatusPage(new URL(`/api/v1/accounts/${resourceId(id)}/statuses`, instanceUrl), token, 20, cursor);

export const mastodonGetRelationship = async ({ instanceUrl, token, id }: MastodonAccess & { id: string }) => {
  const url = new URL("/api/v1/accounts/relationships", instanceUrl);
  url.searchParams.append("id[]", id);
  const relationships = await requestJson<unknown[]>(url.href, { headers: authorization(token) });
  return relationships[0] ?? null;
};

export const mastodonSetRelationship = ({
  instanceUrl,
  token,
  id,
  action,
}: MastodonAccess & { id: string; action: MastodonRelationshipAction }) => {
  if (!mastodonRelationshipActions.includes(action)) throw new Error("Invalid Mastodon relationship action");
  const url = new URL(`/api/v1/accounts/${resourceId(id)}/${action}`, instanceUrl);
  return requestJson(url.href, { method: "POST", headers: authorization(token) });
};

export const mastodonReport = ({
  instanceUrl,
  token,
  accountId,
  statusId,
  comment,
}: MastodonAccess & { accountId: string; statusId?: string; comment?: string }) => {
  const url = new URL("/api/v1/reports", instanceUrl);
  return requestJson(url.href, {
    method: "POST",
    headers: authorization(token),
    body: JSON.stringify({ account_id: accountId, status_ids: statusId ? [statusId] : undefined, comment }),
  });
};

export const mastodonGetBookmarks = ({
  instanceUrl,
  token,
  cursor,
  limit = 40,
}: MastodonAccess & { cursor?: string; limit?: number }) =>
  requestStatusPage(new URL("/api/v1/bookmarks", instanceUrl), token, limit, cursor);

export const mastodonSetBookmark = ({
  instanceUrl,
  token,
  id,
  bookmarked,
}: MastodonAccess & { id: string; bookmarked: boolean }) => {
  const action = bookmarked ? "bookmark" : "unbookmark";
  const url = new URL(`/api/v1/statuses/${resourceId(id)}/${action}`, instanceUrl);
  return requestJson(url.href, { method: "POST", headers: authorization(token) });
};

export const mastodonGetInstance = async ({ instanceUrl }: { instanceUrl: string }) => {
  const url = new URL(`/api/v2/instance`, instanceUrl).toString();
  const cached = getInstanceMetaCache("mastodon", instanceUrl);
  if (cached && isFreshInstanceMetaCache(cached.cachedAt)) {
    return cached.data;
  }

  try {
    const meta = await requestJson(url);
    setInstanceMetaCache("mastodon", instanceUrl, meta);
    return meta;
  } catch (error) {
    if (cached) {
      console.warn("[mastodon] getInstance:using-stale-cache", {
        instanceUrl,
        cachedAt: new Date(cached.cachedAt).toISOString(),
      });
      return cached.data;
    }
    throw error;
  }
};

export const mastodonGetTimelinePublic = async ({
  instanceUrl,
  token,
  limit,
  sinceId,
  untilId,
}: {
  instanceUrl: string;
  token: string;
  limit: number;
  sinceId?: string;
  untilId?: string;
}) => {
  const url = new URL(`/api/v1/timelines/public`, instanceUrl);
  url.searchParams.append("limit", limit.toString());
  if (sinceId) {
    url.searchParams.append("since_id", sinceId);
  }
  if (untilId) {
    url.searchParams.append("max_id", untilId);
  }
  return requestJson(url.toString(), {
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonGetTimelineHome = async ({
  instanceUrl,
  token,
  limit,
  sinceId,
  untilId,
}: {
  instanceUrl: string;
  token: string;
  limit: number;
  sinceId?: string;
  untilId?: string;
}) => {
  const url = new URL(`/api/v1/timelines/home`, instanceUrl);
  url.searchParams.append("limit", limit.toString());
  if (sinceId) {
    url.searchParams.append("since_id", sinceId);
  }
  if (untilId) {
    url.searchParams.append("max_id", untilId);
  }
  return requestJson(url.toString(), {
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonGetTimelineLocal = async ({
  instanceUrl,
  token,
  limit,
  sinceId,
  untilId,
}: {
  instanceUrl: string;
  token: string;
  limit: number;
  sinceId?: string;
  untilId?: string;
}) => {
  const url = new URL(`/api/v1/timelines/public`, instanceUrl);
  url.searchParams.append("limit", limit.toString());
  url.searchParams.set("local", "true");
  if (sinceId) {
    url.searchParams.append("since_id", sinceId);
  }
  if (untilId) {
    url.searchParams.append("max_id", untilId);
  }
  return requestJson(url.toString(), {
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonGetTimelineHashtag = async ({
  instanceUrl,
  token,
  limit,
  tag,
  sinceId,
  untilId,
}: {
  instanceUrl: string;
  token: string;
  limit: number;
  tag: string;
  sinceId?: string;
  untilId?: string;
}) => {
  const url = new URL(`/api/v1/timelines/tag/${encodeURIComponent(tag)}`, instanceUrl);
  url.searchParams.append("limit", limit.toString());
  if (sinceId) {
    url.searchParams.append("since_id", sinceId);
  }
  if (untilId) {
    url.searchParams.append("max_id", untilId);
  }
  return requestJson(url.toString(), {
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonGetTimelineList = async ({
  instanceUrl,
  token,
  limit,
  listId,
  sinceId,
  untilId,
}: {
  instanceUrl: string;
  token: string;
  limit: number;
  listId: string;
  sinceId?: string;
  untilId?: string;
}) => {
  const url = new URL(`/api/v1/timelines/list/${listId}`, instanceUrl);
  url.searchParams.append("limit", limit.toString());
  if (sinceId) {
    url.searchParams.append("since_id", sinceId);
  }
  if (untilId) {
    url.searchParams.append("max_id", untilId);
  }
  return requestJson(url.toString(), {
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonGetNotifications = async ({
  instanceUrl,
  token,
  limit,
  sinceId,
  untilId,
}: {
  instanceUrl: string;
  token: string;
  limit: number;
  sinceId?: string;
  untilId?: string;
}) => {
  const url = new URL(`/api/v1/notifications`, instanceUrl);
  url.searchParams.append("limit", limit.toString());
  if (sinceId) {
    url.searchParams.append("since_id", sinceId);
  }
  if (untilId) {
    url.searchParams.append("max_id", untilId);
  }
  return requestJson(url.toString(), {
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

/**
 * Fetch Mastodon's notification read marker for the authenticated user.
 */
export const mastodonGetNotificationMarker = async ({ instanceUrl, token }: MastodonAccess, timeout?: number) => {
  const url = new URL(`/api/v1/markers`, instanceUrl);
  url.searchParams.append("timeline[]", "notifications");
  return requestJson<{ notifications?: { last_read_id: string } }>(url.toString(), {
    headers: authorization(token),
    timeout,
  });
};

const notificationCountLimit = 100;
const notificationRequestTimeout = 10_000;

/** Count notifications newer than the server marker on Mastodon versions before 4.3. */
const countNotificationsAfterMarker = async (account: MastodonAccess) => {
  const { notifications } = await mastodonGetNotificationMarker(account, notificationRequestTimeout);
  const url = new URL("/api/v1/notifications", account.instanceUrl);
  if (notifications?.last_read_id) url.searchParams.set("since_id", notifications.last_read_id);

  let count = 0;
  let cursor: string | undefined;
  do {
    const page = await requestStatusPage(url, account.token, 40, cursor, notificationRequestTimeout);
    count += page.posts.length;
    if (page.posts.length === 0 || count >= notificationCountLimit) break;
    if (page.nextCursor && page.nextCursor === cursor) {
      throw new Error("Mastodon notification pagination did not advance");
    }
    cursor = page.nextCursor;
  } while (cursor);

  return Math.min(count, notificationCountLimit);
};

/** Get the server-side unread count up to the badge's 99+ display threshold. */
export const mastodonGetNotificationUnreadCount = async (account: MastodonAccess) => {
  const url = new URL("/api/v1/notifications/unread_count", account.instanceUrl);
  url.searchParams.set("limit", String(notificationCountLimit));
  try {
    const { count } = await requestJson<{ count: number }>(url.href, {
      headers: authorization(account.token),
      timeout: notificationRequestTimeout,
    });
    return count;
  } catch (error) {
    if (error instanceof ApiError && error.details.status === 404) return countNotificationsAfterMarker(account);
    throw error;
  }
};

/**
 * Save Mastodon's notification read marker for the authenticated user.
 */
export const mastodonUpdateNotificationMarker = async ({
  instanceUrl,
  token,
  notificationId,
}: {
  instanceUrl: string;
  token: string;
  notificationId: string;
}) => {
  const url = new URL(`/api/v1/markers`, instanceUrl).toString();
  const body = new URLSearchParams();
  body.set("notifications[last_read_id]", notificationId);

  return requestJson(url, {
    method: "POST",
    headers: {
      ...baseHeader,
      "content-type": "application/x-www-form-urlencoded",
      Authorization: `Bearer ${token}`,
    },
    body: body.toString(),
  });
};

export const mastodonUploadMedia = async ({
  instanceUrl,
  token,
  filePath,
  fileDataBase64,
  fileName,
  fileType,
  description,
}: {
  instanceUrl: string;
  token: string;
  filePath?: string;
  fileDataBase64?: string;
  fileName?: string;
  fileType?: string;
  description?: string;
}) => {
  const url = new URL(`/api/v2/media`, instanceUrl).toString();
  const { data, filename } = await resolveUploadFileData({
    filePath,
    fileDataBase64,
    fileName,
    fallbackFileName: "upload",
  });
  const fields = [] as { name: string; value: string | number | boolean }[];
  if (description) {
    fields.push({ name: "description", value: description });
  }
  const { body, contentType } = buildMultipartFormData({
    fields,
    file: {
      name: "file",
      filename,
      data,
      contentType: fileType || "application/octet-stream",
    },
  });
  return requestFormData(url, {
    body,
    contentType,
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
};

/**
 * Read a response body for diagnostics without letting body read failures hide the original request state.
 */
const readResponseBody = async (response: Awaited<ReturnType<typeof fetch>>): Promise<string> => {
  try {
    return await response.text();
  } catch (error) {
    return error instanceof Error ? `Failed to read body: ${error.message}` : "Failed to read body";
  }
};

/**
 * Convert fetch response headers into serializable metadata for IPC error payloads.
 */
const sanitizeResponseHeaders = (response: Awaited<ReturnType<typeof fetch>>): Record<string, string> => {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return headers;
};

/**
 * Parse a Mastodon JSON response body and report invalid responses as API errors.
 */
const parseMastodonJsonBody = <T>({
  body,
  status,
  url,
  headers,
}: {
  body: string;
  status: number;
  url: string;
  headers: Record<string, string>;
}): T => {
  try {
    return JSON.parse(body) as T;
  } catch (error) {
    throw new ApiError("Failed to parse JSON response", {
      type: "parse",
      status,
      url,
      bodyPreview: body,
      headers,
      message: error instanceof Error ? error.message : "JSON parse error",
    });
  }
};

/**
 * Get a Mastodon media attachment processing state before attaching it to a status.
 */
export const mastodonGetMedia = async ({
  instanceUrl,
  token,
  id,
}: {
  instanceUrl: string;
  token: string;
  id: string;
}): Promise<MastodonGetMediaResult> => {
  const url = new URL(`/api/v1/media/${id}`, instanceUrl).toString();
  let response: Awaited<ReturnType<typeof fetch>>;
  try {
    response = await fetch(url, {
      headers: {
        ...baseHeader,
        Authorization: `Bearer ${token}`,
      },
    });
  } catch (error) {
    throw new ApiError("Network request failed", {
      type: "network",
      url,
      message: error instanceof Error ? error.message : "Unknown network error",
    });
  }

  const status = response.status;
  const responseUrl = response.url || url;
  const headers = sanitizeResponseHeaders(response);
  const body = await readResponseBody(response);

  if (status === 206) {
    const contentType = response.headers.get("content-type") ?? "";
    return contentType.includes("application/json") && body
      ? { state: "processing", media: parseMastodonJsonBody({ body, status, url: responseUrl, headers }) }
      : { state: "processing" };
  }

  if (!response.ok) {
    throw new ApiError(`HTTP ${status} ${response.statusText}`, {
      type: "http",
      status,
      url: responseUrl,
      bodyPreview: body,
      headers,
      message: response.statusText,
    });
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new ApiError("Response is not JSON", {
      type: "parse",
      status,
      url: responseUrl,
      bodyPreview: body,
      headers,
      message: `Expected JSON but received ${contentType || "unknown"}`,
    });
  }

  return {
    state: "processed",
    media: parseMastodonJsonBody({ body, status, url: responseUrl, headers }),
  };
};

export const mastodonPostStatus = async ({
  instanceUrl,
  token,
  status,
  inReplyToId,
  mediaIds,
  sensitive,
  spoilerText,
  visibility,
  language,
  idempotencyKey,
}: {
  instanceUrl: string;
  token: string;
  status: string;
  inReplyToId?: string;
  mediaIds?: string[];
  sensitive?: boolean;
  spoilerText?: string;
  visibility?: "public" | "unlisted" | "private" | "direct";
  language?: string;
  idempotencyKey?: string;
}) => {
  const url = new URL(`/api/v1/statuses`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    ...(idempotencyKey ? { timeout: 30_000 } : {}),
    headers: {
      ...baseHeader,
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      status,
      in_reply_to_id: inReplyToId,
      media_ids: mediaIds,
      sensitive,
      spoiler_text: spoilerText,
      visibility,
      language,
    }),
  });
};

/** Update an uploaded attachment's description before publishing it. */
export const mastodonUpdateMedia = async ({
  instanceUrl,
  token,
  id,
  description,
}: {
  instanceUrl: string;
  token: string;
  id: string;
  description: string;
}) => {
  const url = new URL(`/api/v1/media/${encodeURIComponent(id)}`, instanceUrl).toString();
  return requestJson(url, {
    method: "PUT",
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ description }),
  });
};

export const mastodonDeleteStatus = async ({
  instanceUrl,
  token,
  id,
}: {
  instanceUrl: string;
  token: string;
  id: string;
}) => {
  const url = new URL(`/api/v1/statuses/${id}`, instanceUrl).toString();
  return requestJson(url, {
    method: "DELETE",
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonFavourite = async ({
  instanceUrl,
  token,
  id,
}: {
  instanceUrl: string;
  token: string;
  id: string;
}) => {
  const url = new URL(`/api/v1/statuses/${id}/favourite`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonUnFavourite = async ({
  instanceUrl,
  token,
  id,
}: {
  instanceUrl: string;
  token: string;
  id: string;
}) => {
  const url = new URL(`/api/v1/statuses/${id}/unfavourite`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonReblog = async ({
  instanceUrl,
  token,
  id,
}: {
  instanceUrl: string;
  token: string;
  id: string;
}) => {
  const url = new URL(`/api/v1/statuses/${id}/reblog`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonUnReblog = async ({
  instanceUrl,
  token,
  id,
}: {
  instanceUrl: string;
  token: string;
  id: string;
}) => {
  const url = new URL(`/api/v1/statuses/${id}/unreblog`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonGetStatus = async ({
  instanceUrl,
  token,
  id,
}: {
  instanceUrl: string;
  token: string;
  id: string;
}) => {
  return requestStatus(instanceUrl, token, id);
};

const requestStatus = (instanceUrl: string, token: string, id: string, suffix = "") => {
  if (!id || id === "." || id === "..") throw new Error("Invalid Mastodon status ID");
  const url = new URL(`/api/v1/statuses/${encodeURIComponent(id)}${suffix}`, instanceUrl).toString();
  return requestJson(url, {
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};

export const mastodonGetStatusContext = ({
  instanceUrl,
  token,
  id,
}: {
  instanceUrl: string;
  token: string;
  id: string;
}) => requestStatus(instanceUrl, token, id, "/context");

export const mastodonGetList = async ({ instanceUrl, token }: { instanceUrl: string; token: string }) => {
  const url = new URL(`/api/v1/lists`, instanceUrl).toString();
  return requestJson(url, {
    headers: {
      ...baseHeader,
      Authorization: `Bearer ${token}`,
    },
  });
};
