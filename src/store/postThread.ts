import type { AppBskyFeedGetPostThread } from "@atproto/api";
import { AppBskyFeedDefs } from "@atproto/api";
import type { ApiErrorPayload, ApiInvokeResult } from "@shared/types/ipc";
import type { MisskeyNote } from "@shared/types/misskey";
import { defineStore } from "pinia";
import type { MastodonToot } from "@/types/mastodon";
import type {
  ThreadConversation,
  ThreadItem,
  ThreadRenotePage,
  ThreadReplyPage,
  ThreadResult,
  ThreadTarget,
} from "@/types/post-thread";
import { extractPrimaryRecord } from "@/utils/bluesky";
import { ipcInvoke } from "@/utils/ipc";
import {
  blueskyThreadItem,
  blueskyThreadParents,
  blueskyThreadReplies,
  mastodonThreadReplies,
  misskeyThreadItem,
} from "@/utils/postThread";
import { useTimelineStore } from "./timeline";

const parentLimit = 24;
const replyLimit = 16;
const renoteLimit = 16;
const blueskyDepth = 2;

const unavailable = { status: "unavailable" } as const;
const failed = { status: "error" } as const;

type InstanceAccess = { instanceUrl: string; token: string };
type MastodonContext = { ancestors: MastodonToot[]; descendants: MastodonToot[] };

const isUnavailable = (error: ApiErrorPayload): boolean => {
  if (error.status === 403 || error.status === 404 || error.status === 410) return true;
  if (error.status !== 400 || !error.bodyPreview) return false;
  try {
    return JSON.parse(error.bodyPreview)?.error?.code === "NO_SUCH_NOTE";
  } catch {
    return false;
  }
};

const request = async <T>(payload: { method: string } & Record<string, unknown>): Promise<ThreadResult<T>> => {
  try {
    const result: ApiInvokeResult<T> = await ipcInvoke("api", payload);
    if (!result.ok) return isUnavailable(result.error) ? unavailable : failed;
    return result.data == null ? failed : { status: "ready", data: result.data };
  } catch {
    return failed;
  }
};

const mapResult = <T, U>(result: ThreadResult<T>, map: (data: T) => U): ThreadResult<U> => {
  if (result.status !== "ready") return result;
  try {
    return { status: "ready", data: map(result.data) };
  } catch {
    return failed;
  }
};

const sameFailure = (result: { status: "error" | "unavailable" }): ThreadConversation => ({
  post: result,
  parents: result,
  replies: result,
});

const addMissingParent = (parents: ThreadItem[], parentId?: string | null): ThreadItem[] =>
  parentId && !parents.some((item) => item.id === parentId) ? [...parents, { id: parentId }] : parents;

const distinctParents = (items: ThreadItem[], focusedId: string) => {
  const seen = new Set([focusedId]);
  return items.filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

const fetchMisskeyReplies = async (access: InstanceAccess, noteId: string, untilId?: string) => {
  const result = await request<MisskeyNote[]>({
    method: "misskey:getNoteReplies",
    ...access,
    noteId,
    limit: replyLimit,
    untilId,
  });
  return mapResult(result, (notes): ThreadReplyPage => {
    const lastId = notes[notes.length - 1]?.id;
    return {
      items: notes
        .filter((note) => note.replyId === noteId)
        .map((note) => {
          const item = misskeyThreadItem(note);
          return { ...item, hasMoreReplies: Boolean(item.post && note.repliesCount) };
        }),
      cursor: notes.length === replyLimit && lastId !== untilId ? lastId : undefined,
    };
  });
};

const fetchMisskeyThread = async (access: InstanceAccess, target: ThreadTarget): Promise<ThreadConversation> => {
  const noteId = target.id;
  const [note, parents, replies] = await Promise.all([
    request<MisskeyNote>({ method: "misskey:getNote", ...access, noteId }),
    request<MisskeyNote[]>({ method: "misskey:getNoteConversation", ...access, noteId, limit: parentLimit }),
    fetchMisskeyReplies(access, noteId),
  ]);
  const focus = mapResult(note, (data) => misskeyThreadItem(data).post);
  const parentId = note.status === "ready" ? note.data.replyId : undefined;
  return {
    post: focus.status === "ready" ? (focus.data ? { status: "ready", data: focus.data } : unavailable) : focus,
    parents: mapResult(parents, (notes) =>
      addMissingParent(distinctParents(notes.map(misskeyThreadItem).reverse(), noteId), parentId),
    ),
    replies,
  };
};

const fetchMastodonThread = async (access: InstanceAccess, id: string): Promise<ThreadConversation> => {
  const [status, context] = await Promise.all([
    request<MastodonToot>({ method: "mastodon:getStatus", ...access, id }),
    request<MastodonContext>({ method: "mastodon:getStatusContext", ...access, id }),
  ]);
  const parentId = status.status === "ready" ? status.data.in_reply_to_id : undefined;
  return {
    post: mapResult(status, (data) => ({ platform: "mastodon", data })),
    parents: mapResult(context, ({ ancestors }) =>
      addMissingParent(
        distinctParents(
          ancestors.map((data) => ({ id: data.id, post: { platform: "mastodon", data } })),
          id,
        ),
        typeof parentId === "string" ? parentId : undefined,
      ),
    ),
    replies: mapResult(context, ({ descendants }) => ({ items: mastodonThreadReplies(id, descendants) })),
  };
};

const fetchBluesky = async (did: string, uri: string, parentHeight: number) => {
  const result = await request<AppBskyFeedGetPostThread.OutputSchema>({
    method: "bluesky:getPostThread",
    did,
    uri,
    parentHeight,
    depth: blueskyDepth,
  });
  if (result.status !== "ready") return result;
  const { thread } = result.data;
  if (AppBskyFeedDefs.isThreadViewPost(thread) && thread.post?.uri) return { status: "ready", data: thread } as const;
  return blueskyThreadItem(thread) ? unavailable : failed;
};

export const usePostThreadStore = defineStore("postThread", () => {
  const timeline = useTimelineStore();

  const getAccess = (platform: ThreadTarget["platform"]) => {
    const { currentUser, currentInstance } = timeline;
    if (!currentUser || currentInstance?.type !== platform) return;
    return {
      instanceUrl: currentInstance.url,
      token: currentUser.token,
      did: currentUser.blueskySession?.did,
    };
  };

  const fetchConversation = async (target: ThreadTarget): Promise<ThreadConversation> => {
    const access = getAccess(target.platform);
    if (!access) return sameFailure(unavailable);
    const { did, ...instance } = access;
    if (target.platform === "misskey") return fetchMisskeyThread(instance, target);
    if (target.platform === "mastodon") return fetchMastodonThread(instance, target.id);
    if (!did) return sameFailure(unavailable);

    const result = await fetchBluesky(did, target.id, parentLimit);
    if (result.status !== "ready") return sameFailure(result);
    const { post } = result.data;
    const parentId = extractPrimaryRecord({ post })?.reply?.parent.uri;
    return {
      post: { status: "ready", data: { platform: "bluesky", data: post } },
      parents: mapResult(result, (thread) => addMissingParent(blueskyThreadParents(thread), parentId)),
      replies: mapResult(result, (thread) => ({ items: blueskyThreadReplies(thread, blueskyDepth) })),
    };
  };

  const fetchReplies = async (platform: ThreadTarget["platform"], id: string, cursor?: string) => {
    const access = getAccess(platform);
    if (!access) return unavailable;
    const { did, ...instance } = access;
    if (platform === "misskey") return fetchMisskeyReplies(instance, id, cursor);
    if (platform === "bluesky" && did) {
      const result = await fetchBluesky(did, id, 0);
      return mapResult(result, (thread): ThreadReplyPage => ({ items: blueskyThreadReplies(thread, blueskyDepth) }));
    }
    return unavailable;
  };

  const fetchRenotes = async (noteId: string, untilId?: string): Promise<ThreadResult<ThreadRenotePage>> => {
    const access = getAccess("misskey");
    if (!access) return unavailable;
    const { instanceUrl, token } = access;
    const result = await request<MisskeyNote[]>({
      method: "misskey:getNoteRenotes",
      instanceUrl,
      token,
      noteId,
      limit: renoteLimit,
      untilId,
    });
    return mapResult(result, (notes) => {
      const lastId = notes[notes.length - 1]?.id;
      return {
        items: notes.filter((note) => note.renoteId === noteId && !note.isHidden && !note.deletedAt),
        cursor: notes.length === renoteLimit && lastId !== untilId ? lastId : undefined,
      };
    });
  };

  return { fetchConversation, fetchReplies, fetchRenotes };
});
