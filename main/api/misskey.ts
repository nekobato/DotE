import { baseHeader } from "./request";
import type { MisskeyNote } from "@shared/types/misskey";
import { normalizeMisskeyPoll, type MisskeyPollInput } from "../../shared/misskey-poll";
import {
  buildMultipartFormData,
  requestFormData,
  requestJson,
  requestJsonAllowEmpty,
  resolveUploadFileData,
} from "./helpers";

export const misskeyCheckMiAuth = async ({ instanceUrl, sessionId }: { instanceUrl: string; sessionId: string }) => {
  const url = new URL(`/api/miauth/${sessionId}/check`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({ sessionId }),
  });
};

/** Fetch the authenticated Misskey account. */
export const missekyGetI = async <T = unknown>(
  { instanceUrl, token }: { instanceUrl: string; token: string },
  timeout?: number,
) => {
  const url = new URL(`/api/i`, instanceUrl).toString();
  return requestJson<T>(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({ i: token }),
    timeout,
  });
};

/** Read Misskey's account-wide notification count without fetching or marking notifications. */
export const misskeyGetNotificationUnreadCount = async (account: { instanceUrl: string; token: string }) => {
  const { unreadNotificationsCount, hasUnreadNotification } = await missekyGetI<{
    unreadNotificationsCount?: number;
    hasUnreadNotification?: boolean;
  }>(account, 10_000);
  return unreadNotificationsCount ?? (hasUnreadNotification === false ? 0 : undefined);
};

export const misskeyGetEmojis = async ({ instanceUrl }: { instanceUrl: string }) => {
  const url = new URL("/api/emojis", instanceUrl).toString();
  console.info("[api][misskey:getEmojis] request:start", { url });
  const startedAt = Date.now();
  try {
    const response = await requestJson(url, {
      headers: baseHeader,
    });
    console.info("[api][misskey:getEmojis] request:done", {
      url,
      emojiCount: Array.isArray((response as any)?.emojis) ? (response as any).emojis.length : undefined,
      durationMs: Date.now() - startedAt,
    });
    return response;
  } catch (error) {
    console.error("[api][misskey:getEmojis] request:failed", {
      url,
      durationMs: Date.now() - startedAt,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
};

export const misskeyUploadFile = async ({
  instanceUrl,
  token,
  filePath,
  fileDataBase64,
  fileName,
  fileType,
  isSensitive,
  comment,
}: {
  instanceUrl: string;
  token: string;
  filePath?: string;
  fileDataBase64?: string;
  fileName?: string;
  fileType?: string;
  isSensitive?: boolean;
  comment?: string;
}) => {
  const url = new URL(`/api/drive/files/create`, instanceUrl).toString();
  const { data, filename } = await resolveUploadFileData({
    filePath,
    fileDataBase64,
    fileName,
    fallbackFileName: "upload",
  });
  const fields = [{ name: "i", value: token }] as { name: string; value: string | number | boolean }[];
  if (typeof isSensitive === "boolean") {
    fields.push({ name: "isSensitive", value: isSensitive });
  }
  if (comment) {
    fields.push({ name: "comment", value: comment });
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
  });
};

export const misskeyGetTimelineHome = async ({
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
  const url = new URL(`/api/notes/timeline`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      sinceId,
      untilId,
      limit,
    }),
  });
};

/** Fetch a local or social timeline, including older pages and changes since a note. */
const getMisskeyPublicTimeline =
  (path: "local-timeline" | "hybrid-timeline") =>
  async ({
    instanceUrl,
    token,
    sinceId,
    untilId,
    limit,
  }: {
    instanceUrl: string;
    token: string;
    sinceId?: string;
    untilId?: string;
    limit: number;
  }) => {
    const url = new URL(`/api/notes/${path}`, instanceUrl).toString();
    return requestJson(url, {
      method: "POST",
      headers: baseHeader,
      body: JSON.stringify({
        i: token,
        sinceId,
        untilId,
        limit,
      }),
    });
  };

export const misskeyGetTimelineLocal = getMisskeyPublicTimeline("local-timeline");
export const misskeyGetTimelineSocial = getMisskeyPublicTimeline("hybrid-timeline");

export const misskeyGetTimelineGlobal = async ({
  instanceUrl,
  token,
  sinceId,
  untilId,
  limit,
}: {
  instanceUrl: string;
  token: string;
  sinceId?: string;
  untilId?: string;
  limit: number;
}) => {
  const url = new URL(`/api/notes/global-timeline`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      sinceId,
      untilId,
      limit,
    }),
  });
};

export const misskeyGetTimelineChannel = async ({
  instanceUrl,
  token,
  channelId,
  sinceId,
  untilId,
  limit,
}: {
  instanceUrl: string;
  token: string;
  channelId: string;
  limit: number;
  sinceId?: string;
  untilId?: string;
}) => {
  const url = new URL(`/api/channels/timeline`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      channelId,
      sinceId,
      untilId,
      limit,
    }),
  });
};

export const misskeyGetTimelineUserList = async ({
  instanceUrl,
  token,
  listId,
  sinceId,
  untilId,
  limit,
}: {
  instanceUrl: string;
  token: string;
  listId: string;
  limit: number;
  sinceId?: string;
  untilId?: string;
}) => {
  const url = new URL(`/api/notes/user-list-timeline`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      listId,
      sinceId,
      untilId,
      limit,
    }),
  });
};

export const misskeyGetTimelineHashtag = async ({
  instanceUrl,
  token,
  tag,
  sinceId,
  untilId,
  limit,
}: {
  instanceUrl: string;
  token: string;
  tag: string;
  limit: number;
  sinceId?: string;
  untilId?: string;
}) => {
  const url = new URL(`/api/notes/search-by-tag`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      tag,
      sinceId,
      untilId,
      limit,
    }),
  });
};

export const misskeyGetTimelineAntenna = async ({
  instanceUrl,
  token,
  antennaId,
  sinceId,
  untilId,
  limit,
}: {
  instanceUrl: string;
  token: string;
  antennaId: string;
  limit: number;
  sinceId?: string;
  untilId?: string;
}) => {
  const url = new URL(`/api/antennas/notes`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      antennaId,
      sinceId,
      untilId,
      limit,
    }),
  });
};

export const misskeyGetTimelineSearch = async ({
  instanceUrl,
  token,
  query,
  sinceId,
  untilId,
  limit,
}: {
  instanceUrl: string;
  token: string;
  query: string;
  limit: number;
  sinceId?: string;
  untilId?: string;
}) => {
  const url = new URL(`/api/notes/search`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      query,
      sinceId,
      untilId,
      limit,
    }),
  });
};

export const misskeyGetNotifications = async ({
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
  const url = new URL(`/api/i/notifications`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      limit,
      sinceId,
      untilId,
      markAsRead: false,
    }),
  });
};

/**
 * Mark all Misskey notifications as read for the authenticated user.
 */
export const misskeyMarkAllNotificationsAsRead = async ({
  instanceUrl,
  token,
}: {
  instanceUrl: string;
  token: string;
}) => {
  const url = new URL(`/api/notifications/mark-all-as-read`, instanceUrl).toString();
  return requestJsonAllowEmpty(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
    }),
  });
};

export const misskeyCreateReaction = async ({
  instanceUrl,
  token,
  noteId,
  reaction,
}: {
  instanceUrl: string;
  token: string;
  noteId: string;
  reaction: string;
}) => {
  const url = new URL(`/api/notes/reactions/create`, instanceUrl).toString();
  return requestJsonAllowEmpty(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      noteId,
      reaction,
    }),
  });
};

export const misskeyDeleteReaction = async ({
  instanceUrl,
  token,
  noteId,
}: {
  instanceUrl: string;
  token: string;
  noteId: string;
}) => {
  const url = new URL(`/api/notes/reactions/delete`, instanceUrl).toString();
  return requestJsonAllowEmpty(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      noteId,
    }),
  });
};

/** Cast a single choice; Misskey returns an empty 204 response. */
export const misskeyVoteInPoll = async ({
  instanceUrl,
  token,
  noteId,
  choice,
}: {
  instanceUrl: string;
  token: string;
  noteId: string;
  choice: number;
}) => {
  if (!Number.isInteger(choice) || choice < 0) throw new Error("投票の選択肢が正しくありません");
  const url = new URL("/api/notes/polls/vote", instanceUrl).toString();
  return requestJsonAllowEmpty(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({ i: token, noteId, choice }),
  });
};

/**
 * Delete a Misskey note owned by the authenticated account.
 */
export const misskeyDeleteNote = async ({
  instanceUrl,
  token,
  noteId,
}: {
  instanceUrl: string;
  token: string;
  noteId: string;
}) => {
  const url = new URL(`/api/notes/delete`, instanceUrl).toString();
  return requestJsonAllowEmpty(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      noteId,
    }),
  });
};

export const misskeyCreateNote = async ({
  instanceUrl,
  token,
  text,
  cw,
  visibility,
  visibleUserIds,
  localOnly,
  noExtractMentions,
  noExtractHashtags,
  noExtractEmojis,
  noExtractLinks,
  replyId,
  renoteId,
  poll,
  fileIds,
  timeout,
}: {
  instanceUrl: string;
  token: string;
  text: string | null;
  cw: string | null;
  visibility?: string;
  visibleUserIds?: string[];
  localOnly?: boolean;
  noExtractMentions?: boolean;
  noExtractHashtags?: boolean;
  noExtractEmojis?: boolean;
  noExtractLinks?: boolean;
  replyId?: string | null;
  renoteId?: string | null;
  poll?: MisskeyPollInput | null;
  fileIds?: string[];
  timeout?: number;
}) => {
  const url = new URL(`/api/notes/create`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    timeout,
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      text,
      cw,
      visibility,
      visibleUserIds,
      localOnly,
      noExtractMentions,
      noExtractHashtags,
      noExtractEmojis,
      noExtractLinks,
      replyId,
      renoteId,
      poll: poll ? normalizeMisskeyPoll(poll) : poll,
      ...(fileIds && fileIds.length > 0 ? { fileIds } : {}),
    }),
  });
};

export const misskeyGetNoteReactions = async ({
  instanceUrl,
  token,
  noteId,
}: {
  instanceUrl: string;
  token: string;
  noteId: string;
}) => {
  const url = new URL(`/api/notes/reactions`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      noteId,
    }),
  });
};

type NoteRequest = {
  instanceUrl: string;
  token: string;
  noteId: string;
};

const requestNote = <T>(
  endpoint: "show" | "conversation" | "replies" | "renotes",
  { instanceUrl, token, noteId, limit, untilId }: NoteRequest & { limit?: number; untilId?: string },
) => {
  const url = new URL(`/api/notes/${endpoint}`, instanceUrl).toString();
  return requestJson<T>(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({ i: token, noteId, limit, untilId }),
  });
};

export const misskeyGetNote = ({ instanceUrl, token, noteId }: NoteRequest) =>
  requestNote<MisskeyNote>("show", { instanceUrl, token, noteId });

export const misskeyGetNoteConversation = (params: NoteRequest & { limit: number }) =>
  requestNote<MisskeyNote[]>("conversation", params);

export const misskeyGetNoteReplies = (params: NoteRequest & { limit: number; untilId?: string }) =>
  requestNote<MisskeyNote[]>("replies", params);

export const misskeyGetNoteRenotes = (params: NoteRequest & { limit: number; untilId?: string }) =>
  requestNote<MisskeyNote[]>("renotes", params);

export const misskeyGetMeta = async ({ instanceUrl }: { instanceUrl: string }) => {
  const url = new URL(`/api/meta`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({}),
  });
};

export const misskeyGetFollowedChannels = async ({
  instanceUrl,
  token,
  limit,
  sinceId,
}: {
  instanceUrl: string;
  token: string;
  limit?: number;
  sinceId?: string;
}) => {
  const url = new URL(`/api/channels/followed`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
      sinceId,
      limit: limit || 100,
    }),
  });
};

export const misskeyGetMyAntennas = async ({ instanceUrl, token }: { instanceUrl: string; token: string }) => {
  const url = new URL(`/api/antennas/list`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
    }),
  });
};

export const misskeyGetUserLists = async ({
  instanceUrl,
  token,
}: {
  instanceUrl: string;
  token: string;
  userId: string;
}) => {
  const url = new URL(`/api/users/lists/list`, instanceUrl).toString();
  return requestJson(url, {
    method: "POST",
    headers: baseHeader,
    body: JSON.stringify({
      i: token,
    }),
  });
};

export const misskeyGetAnnouncements = async ({ instanceUrl }: { instanceUrl: string }) => {
  const url = new URL(`/api/announcements`, instanceUrl).toString();
  return requestJson(url, {
    headers: baseHeader,
  });
};
