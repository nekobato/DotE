import { captureTimelineRequest } from "./timelineRequest";
import { defineStore } from "pinia";
import { reactive } from "vue";
import { DotEPost, methodOfChannel, useStore } from ".";
import { useTimelineStore } from "./timeline";
import { ipcInvoke } from "@/utils/ipc";
import type { MastodonSearchResult, MastodonStatusPage, MastodonToot } from "@/types/mastodon";
import type { ApiInvokeFailure, ApiInvokeResult } from "@shared/types/ipc";
import { updatePostAcrossTimelines } from "@/utils/updatePostAcrossTimelines";
import { removePostAcrossTimelines } from "@/utils/removePostAcrossTimelines";

type MastodonAccess = { instanceUrl: string; token: string };
type MastodonRequest = { method: `mastodon:${string}` } & Record<string, unknown>;
type BookmarkChange = { version: number; observedAt: number; post: MastodonToot };
type BookmarkSession = MastodonAccess & { pending: Set<string>; changes: Map<string, BookmarkChange> };

const accountRequired: ApiInvokeFailure = {
  ok: false,
  error: { type: "unknown", code: "MASTODON_ACCOUNT_REQUIRED", message: "Mastodonの認証が必要です" },
};

export const useMastodonStore = defineStore("mastodon", () => {
  const store = useStore();
  const bookmarkSessions = reactive(new Map<string, BookmarkSession>());
  const postRefreshes = new Map<string, Promise<MastodonToot | undefined>>();
  let bookmarkVersion = 0;
  let timelineStore: ReturnType<typeof useTimelineStore>;

  // 初期化時に循環参照を避けるため、遅延初期化
  const getTimelineStore = () => {
    if (!timelineStore) {
      timelineStore = useTimelineStore();
    }
    return timelineStore;
  };

  const accessForAccount = (userId: string): MastodonAccess | undefined => {
    const user = store.users.find((candidate) => candidate.id === userId);
    const instance = store.instances.find((candidate) => candidate.id === user?.instanceId);
    if (user?.token && instance?.type === "mastodon") return { token: user.token, instanceUrl: instance.url };
  };

  const sameAccess = (access?: MastodonAccess, other?: MastodonAccess) =>
    !!access && !!other && access.instanceUrl === other.instanceUrl && access.token === other.token;

  const bookmarkSession = (userId: string) => {
    const session = bookmarkSessions.get(userId);
    return sameAccess(session, accessForAccount(userId)) ? session : undefined;
  };

  // Preserve local writes against older responses while accepting later reads from Mastodon.
  const observeBookmarks = (userId: string, posts: MastodonToot[], version: number) => {
    const changes = bookmarkSession(userId)?.changes;
    if (!changes?.size || !posts?.length) return;
    for (const status of posts) {
      const post = status.reblog ?? status;
      const change = changes.get(post.id);
      if (!change || change.observedAt > version || typeof post.bookmarked !== "boolean") continue;
      changes.set(post.id, { ...change, observedAt: version, post });
    }
  };

  const requestForAccount = async <T>(userId: string, params: MastodonRequest): Promise<ApiInvokeResult<T>> => {
    const access = accessForAccount(userId);
    if (!access) return accountRequired;
    const version = ++bookmarkVersion;
    try {
      const result: ApiInvokeResult<T> = await ipcInvoke("api", { ...params, ...access });
      if (result.ok && sameAccess(access, accessForAccount(userId))) {
        if (params.method === "mastodon:search") {
          observeBookmarks(userId, (result.data as MastodonSearchResult).statuses, version);
        } else if (params.method === "mastodon:getAccountStatuses") {
          observeBookmarks(userId, (result.data as MastodonStatusPage).posts, version);
        }
      }
      return result;
    } catch {
      return { ok: false, error: { type: "network", message: "Mastodonへ接続できませんでした" } };
    }
  };

  const isBookmarkPending = (userId: string, postId: string) => bookmarkSession(userId)?.pending.has(postId) ?? false;

  const isBookmarked = (userId: string, post: MastodonToot) =>
    bookmarkSession(userId)?.changes.get(post.id)?.post.bookmarked ?? Boolean(post.bookmarked);

  const toggleBookmark = async (userId: string, post: MastodonToot) => {
    const access = accessForAccount(userId);
    if (!access) return accountRequired;
    if (!bookmarkSession(userId)) {
      bookmarkSessions.set(userId, { ...access, pending: new Set(), changes: new Map() });
    }
    const session = bookmarkSessions.get(userId)!;
    if (session.pending.has(post.id)) return;
    const bookmarked = !isBookmarked(userId, post);
    session.pending.add(post.id);
    try {
      const result = await requestForAccount<MastodonToot>(userId, {
        method: "mastodon:setBookmark",
        id: post.id,
        bookmarked,
      });
      if (session !== bookmarkSession(userId)) return;
      if (result.ok) {
        const updated = { ...post, ...result.data, bookmarked };
        const version = ++bookmarkVersion;
        session.changes.set(post.id, { version, observedAt: version, post: updated });
        updatePostAcrossTimelines(store.timelines, updated, userId);
        for (const timeline of store.timelines) {
          if (timeline.userId !== userId || timeline.channel !== "mastodon:bookmarks") continue;
          const remaining = timeline.posts.filter(({ id }) => id !== post.id);
          timeline.posts = bookmarked ? [updated, ...remaining] : remaining;
        }
      }
      return result;
    } finally {
      session.pending.delete(post.id);
    }
  };

  const fetchBookmarks = async (older = false) => {
    const timeline = getTimelineStore();
    const target = timeline.current;
    if (target?.channel !== "mastodon:bookmarks") return;
    if (older && (!target.mastodonBookmarks?.nextCursor || target.mastodonBookmarks.loading)) return;
    if (!older) target.mastodonBookmarks = { loaded: false, loading: false };

    const state = target.mastodonBookmarks!;
    const cursor = older ? state.nextCursor : undefined;
    const request = captureTimelineRequest(store, timeline);
    const version = ++bookmarkVersion;
    state.loading = true;
    state.error = undefined;
    try {
      const result = await requestForAccount<MastodonStatusPage>(target.userId, {
        method: "mastodon:getBookmarks",
        cursor,
        limit: Math.max(1, Math.min(40, store.settings.maxPostCount)),
      });
      if (!request.isCurrent() || target.mastodonBookmarks !== state) return;
      state.loaded = true;
      if (!result.ok) {
        state.error = result.error;
        return;
      }

      const changes = bookmarkSession(target.userId)?.changes;
      const posts = result.data.posts
        .filter((post) => {
          const change = changes?.get(post.id);
          return !change || change.observedAt <= version || change.post.bookmarked;
        })
        .map((post) => ({ ...post, bookmarked: true }));
      observeBookmarks(target.userId, posts, version);

      if (older) {
        timeline.addMorePosts(posts);
      } else {
        const recent = [...(changes?.values() ?? [])]
          .filter((change) => change.version > version && change.post.bookmarked)
          .sort((a, b) => b.version - a.version)
          .map(({ post }) => post);
        const recentIds = new Set(recent.map(({ id }) => id));
        timeline.setPosts([...recent, ...posts.filter(({ id }) => !recentIds.has(id))]);
      }
      state.nextCursor = result.data.nextCursor !== cursor ? result.data.nextCursor : undefined;
    } finally {
      state.loading = false;
    }
  };

  const reportApiError = (result: ApiInvokeResult<unknown>, message: string) => {
    if (result.ok) return;
    store.$state.errors.push({
      message,
    });
    console.error(message, result.error);
  };

  const unwrapApiResult = <T>(result: ApiInvokeResult<T>, message: string): T | undefined => {
    if (!result.ok) {
      reportApiError(result, message);
      return undefined;
    }
    return result.data;
  };

  /** Load lists for the account being edited in settings. */
  const getList = async (userId: string) => {
    const access = accessForAccount(userId);
    if (!access) return [];
    const result = await ipcInvoke("api", { method: "mastodon:getList", ...access });
    return unwrapApiResult(result, "リストの取得失敗") ?? [];
  };

  const toggleFavourite = async ({ id, favourited }: { id: string; favourited: boolean }) => {
    const timeline = getTimelineStore();
    const userId = timeline.currentUser?.id;
    if (!userId) return;
    const access = accessForAccount(userId);
    const result = await requestForAccount<MastodonToot>(userId, {
      method: favourited ? "mastodon:unFavourite" : "mastodon:favourite",
      id,
    });
    if (result.ok && sameAccess(access, accessForAccount(userId))) {
      updatePostAcrossTimelines(store.timelines, result.data, userId);
    }
    return result;
  };

  /**
   * Boost or unboost a toot and update the local cache.
   */
  const toggleReblog = async ({ id, reblogged }: { id: string; reblogged: boolean }) => {
    const timeline = getTimelineStore();
    if (!timeline.currentUser) {
      throw new Error("user not found");
    }

    const result = await ipcInvoke("api", {
      method: reblogged ? "mastodon:unReblog" : "mastodon:reblog",
      instanceUrl: timeline.currentInstance?.url,
      token: timeline.currentUser.token,
      id: id,
    });
    if (!result.ok) {
      reportApiError(result, `${id}の${reblogged ? "ブースト解除" : "ブースト"}失敗`);
      return;
    }

    const toot = store.$state.timelines[timeline.currentIndex].posts.find((post: DotEPost) => post.id === id) as
      MastodonToot | undefined;
    if (!toot) return;

    if (reblogged) {
      toot.reblogged = false;
      toot.reblogs_count = Math.max(0, toot.reblogs_count - 1);
    } else {
      toot.reblogged = true;
      toot.reblogs_count += 1;
    }
  };

  /** Refresh a status and update timelines belonging to the account that requested it. */
  const updatePost = async ({
    id,
    userId = getTimelineStore().currentUser?.id,
  }: {
    id: string;
    userId?: string;
  }): Promise<MastodonToot | undefined> => {
    if (!userId) return;
    const access = accessForAccount(userId);
    if (!access) return;

    const key = JSON.stringify([userId, id, access.instanceUrl, access.token]);
    const pending = postRefreshes.get(key);
    if (pending) return pending;

    const refresh = requestForAccount<MastodonToot>(userId, { method: "mastodon:getStatus", id }).then((result) => {
      if (!sameAccess(access, accessForAccount(userId))) return;

      const status = unwrapApiResult(result, `${id}の取得失敗`);
      if (status?.id !== id) return;
      updatePostAcrossTimelines(store.timelines, status, userId);
      return status;
    });
    postRefreshes.set(key, refresh);
    try {
      return await refresh;
    } finally {
      postRefreshes.delete(key);
    }
  };

  /**
   * Delete my Mastodon status or undo my boost and remove the local timeline item.
   */
  const deleteStatus = async ({
    postId,
    targetId,
    userId,
    isReblog,
  }: {
    postId: string;
    targetId: string;
    userId: string;
    isReblog: boolean;
  }): Promise<boolean> => {
    const user = store.$state.users.find((user) => user.id === userId);
    const instance = store.$state.instances.find((instance) => instance.id === user?.instanceId);
    if (!user || instance?.type !== "mastodon") {
      store.$state.errors.push({ message: "Mastodonの削除対象アカウントが見つかりませんでした" });
      return false;
    }

    const result = await ipcInvoke("api", {
      method: isReblog ? "mastodon:unReblog" : "mastodon:deleteStatus",
      instanceUrl: instance.url,
      token: user.token,
      id: targetId,
    });
    if (!result.ok) {
      reportApiError(result, `${postId}の${isReblog ? "ブースト解除" : "投稿削除"}失敗`);
      return false;
    }

    removePostAcrossTimelines(store.timelines, userId, postId);
    return true;
  };

  const fetchPosts = async (isLatest = () => true) => {
    const timeline = getTimelineStore();
    const request = captureTimelineRequest(store, timeline);
    if (!timeline.current || !timeline.currentUser || !timeline.currentInstance) {
      throw new Error("ユーザーが見つかりませんでした");
    }
    const target = timeline.current;
    if (target.channel === "mastodon:bookmarks") return fetchBookmarks();
    const previousIds = new Set(target.posts.map(({ id }) => id));

    const version = ++bookmarkVersion;
    const instance = timeline.currentInstance;
    const user = timeline.currentUser;
    const [result, markerResult] = await Promise.all([
      ipcInvoke("api", {
        method: methodOfChannel[target.channel],
        instanceUrl: instance.url,
        channelId: target.options?.channelId, // option
        listId: target.options?.listId, // option
        tag: target.options?.tag, // option
        token: user.token,
        limit: 40,
      }),
      target.channel === "mastodon:notifications"
        ? ipcInvoke("api", {
            method: "mastodon:getNotificationMarker",
            instanceUrl: instance.url,
            token: user.token,
          })
        : undefined,
    ]);

    if (!isLatest() || !request.isValid()) return;
    const data = unwrapApiResult(result, `${instance.name}のタイムラインを取得できませんでした`);
    if (!Array.isArray(data)) return false;

    if (target.channel === "mastodon:notifications") {
      if (markerResult) {
        const marker = unwrapApiResult(markerResult, "通知の既読位置を取得できませんでした");
        timeline.setMastodonNotificationReadMarker(target.id, marker?.notifications?.last_read_id);
      }
      timeline.mergeNotificationPage(target, data);
    } else if (timeline.current?.id === target.id) {
      observeBookmarks(user.id, data, version);
      timeline.setPosts(data, previousIds);
    }
    return true;
  };

  const fetchDiffPosts = async () => {
    const timeline = getTimelineStore();
    if (timeline.current?.channel === "mastodon:bookmarks") return;
    const request = captureTimelineRequest(store, timeline);
    const version = ++bookmarkVersion;
    const sinceId = timeline.newestServerPostId();
    if (!sinceId) return timeline.fetchInitialPosts();
    if (timeline.current && timeline.currentUser && timeline.currentInstance) {
      try {
        const result = await ipcInvoke("api", {
          method: methodOfChannel[timeline.current.channel],
          instanceUrl: timeline.currentInstance.url,
          token: timeline.currentUser.token,
          channelId: timeline.current.options?.channelId, // option
          listId: timeline.current.options?.listId, // option
          tag: timeline.current.options?.tag, // option
          sinceId,
          limit: 40,
        });
        if (!request.isCurrent()) return;
        const data = unwrapApiResult(
          result,
          `${timeline.currentInstance?.name}の追加タイムラインを取得できませんでした`,
        );
        if (!Array.isArray(data) || data.length === 0) return;
        observeBookmarks(timeline.currentUser.id, data, version);
        timeline.mergeFetchedPosts(data, sinceId);
      } catch (e) {
        if (!request.isCurrent()) return;
        store.$state.errors.push({
          message: `${timeline.currentInstance?.name}の追加タイムラインを取得できませんでした`,
        });
      }
    } else {
      throw new Error("user not found");
    }
  };

  return {
    requestForAccount,
    isBookmarked,
    isBookmarkPending,
    toggleBookmark,
    fetchBookmarks,
    getList,
    toggleFavourite,
    toggleReblog,
    deleteStatus,
    updatePost,
    fetchPosts,
    fetchDiffPosts,
  };
});
