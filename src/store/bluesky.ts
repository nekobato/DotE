import { captureTimelineRequest } from "./timelineRequest";
import { defineStore } from "pinia";
import { methodOfChannel, useStore, type TimelineStore } from ".";
import { useTimelineStore } from "./timeline";
import { ipcInvoke } from "@/utils/ipc";
import type { AppBskyActorDefs, AppBskyFeedDefs, AppBskyNotificationListNotifications } from "@atproto/api";
import type { ChannelName } from "@shared/types/store";
import { reactive, ref, type Ref } from "vue";
import type { User } from "@shared/types/store";
import type { ApiInvokeResult } from "@shared/types/ipc";
import { BLUESKY_RECONNECT_REQUIRED } from "@shared/bluesky-oauth";
import { summarizeDiagnosticError } from "@shared/diagnostics";
import type { BlueskyFeedPost } from "@/types/bluesky";
import type { BlueskyPostQuery } from "@/types/bluesky-discovery";
import type { BlueskyFeedEntry, BlueskyPostPage, BlueskySearchSort } from "@shared/types/bluesky";
import {
  extractRepostReason,
  isBlueskyDiscoveryChannel,
  mergeBlueskyFeedItemsByDateDesc,
  resolveBlueskyFeedItemId,
  resolveBlueskyNotificationId,
  shouldShowBlueskyHomeTimelinePost,
  uniqueBlueskyFeedItems,
  uniqueBlueskyNotifications,
} from "@/utils/bluesky";
import { removePostAcrossTimelines } from "@/utils/removePostAcrossTimelines";

const LOCAL_BLUESKY_POST_TTL_MS = 5 * 60 * 1000;

type SavedDiscoverySource = { feed: BlueskyFeedEntry } | { query: string; sort: BlueskySearchSort };

type BlueskyTimelineTarget = {
  timelineId?: string;
  userId?: string;
};

type BlueskyRepostStateUpdate = {
  userId: string;
  postUri: string;
  repostUri?: string;
  isReposted: boolean;
  repostCount?: number;
};

type BlueskyRepostDeleteTarget = {
  userId: string;
  postUri: string;
  repostUri: string;
};

export const useBlueskyStore = defineStore("bluesky", () => {
  const store = useStore();
  let timelineStore: ReturnType<typeof useTimelineStore>;
  const locallyInsertedPostIds = new Map<string, number>();
  const pendingReposts = reactive(new Set<string>());
  const repostRecords = reactive(new Map<string, string | null>());
  const reconnectRequired = reactive(new Set<string>());
  const failedReconnects = reactive(new Set<string>());
  const reconnectingUserId = ref<string>();
  const discoveryRequests = new WeakSet<TimelineStore>();
  const discoverySaves = new Map<string, Promise<string>>();
  const openPostLists = new Map<Ref<BlueskyFeedPost[]>, string>();

  const registerPostList = (userId: string, posts: Ref<BlueskyFeedPost[]>) => {
    openPostLists.set(posts, userId);
    return () => openPostLists.delete(posts);
  };

  const repostKey = ({ userId, postUri }: { userId: string; postUri: string }) => `${userId}:${postUri}`;
  const isRepostPending = (target: { userId: string; postUri: string }) => pendingReposts.has(repostKey(target));
  const repostUriFor = (target: { userId: string; postUri: string }) => repostRecords.get(repostKey(target));
  const isSameAccount = (userId: string, did: string) =>
    store.$state.users.find((user) => user.id === userId)?.blueskySession?.did === did;

  const needsReconnect = (user: User) => !user.blueskySession?.did || reconnectRequired.has(user.id);
  const reconnectFailed = (userId: string) => failedReconnects.has(userId);

  // Ignore responses for the previous authorization once a reconnect has succeeded.
  const isCurrentSession = (userId: string, session: NonNullable<User["blueskySession"]>) =>
    store.users.find((user) => user.id === userId)?.blueskySession === session;

  const markReconnectRequired = (userId: string, result: ApiInvokeResult<unknown>) => {
    if (result.ok || result.error.code !== BLUESKY_RECONNECT_REQUIRED) return false;
    reconnectRequired.add(userId);
    return true;
  };

  const checkSession = async (user: User) => {
    const session = user.blueskySession;
    if (!session?.did || needsReconnect(user) || reconnectingUserId.value === user.id) return;
    try {
      const result = await ipcInvoke("api", { method: "bluesky:checkSession", did: session.did });
      if (isCurrentSession(user.id, session)) markReconnectRequired(user.id, result);
    } catch (error) {
      console.warn("Bluesky session check failed", summarizeDiagnosticError(error));
    }
  };

  const reconnect = async (userId: string) => {
    if (reconnectingUserId.value) return false;
    reconnectingUserId.value = userId;
    failedReconnects.delete(userId);
    try {
      const result: ApiInvokeResult<NonNullable<User["blueskySession"]>> = await ipcInvoke("api", {
        method: "bluesky:reconnect",
        userId,
      });
      if (!result.ok) throw result.error;
      const user = store.users.find((candidate) => candidate.id === userId);
      if (!user) return false;
      user.blueskySession = result.data;
      reconnectRequired.delete(userId);
      return true;
    } catch (error) {
      failedReconnects.add(userId);
      console.warn("Bluesky reconnection failed", summarizeDiagnosticError(error));
      return false;
    } finally {
      reconnectingUserId.value = undefined;
    }
  };

  /** Keep notification actions in sync with newly fetched authenticated post views. */
  const syncRepostRecords = (posts: AppBskyFeedDefs.FeedViewPost[]) => {
    const userId = getTimelineStore().currentUser?.id;
    if (!userId) return;
    posts.forEach(({ post }) => {
      const key = repostKey({ userId, postUri: post.uri });
      if (post.viewer && repostRecords.has(key) && !pendingReposts.has(key)) {
        repostRecords.set(key, post.viewer.repost ?? null);
      }
    });
  };

  // 初期化時に循環参照を避けるため、遅延初期化
  const getTimelineStore = () => {
    if (!timelineStore) {
      timelineStore = useTimelineStore();
    }
    return timelineStore;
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

  const requestForAccount = async <T>(
    userId: string,
    request: { method: string } & Record<string, unknown>,
  ): Promise<ApiInvokeResult<T> | undefined> => {
    const user = store.users.find((candidate) => candidate.id === userId);
    const session = user?.blueskySession;
    if (!user || !session?.did || needsReconnect(user) || reconnectingUserId.value === userId) return;
    try {
      const result: ApiInvokeResult<T> = await ipcInvoke("api", { ...request, did: session.did });
      if (!isCurrentSession(userId, session)) return;
      markReconnectRequired(userId, result);
      return result;
    } catch (error) {
      if (!isCurrentSession(userId, session)) return;
      console.warn("Bluesky request failed", summarizeDiagnosticError(error));
      return { ok: false, error: { type: "network", message: "Blueskyに接続できませんでした" } };
    }
  };

  /** Fetch profile details for an actor in the viewing account's session. */
  const fetchProfile = (userId: string, actor: string) =>
    requestForAccount<AppBskyActorDefs.ProfileViewDetailed>(userId, { method: "bluesky:getProfile", actor });

  const fetchPostPage = (userId: string, query: BlueskyPostQuery, cursor?: string, limit = 30) =>
    requestForAccount<BlueskyPostPage>(userId, { ...query, cursor, limit });

  const getSavedFeeds = (userId: string) =>
    requestForAccount<BlueskyFeedEntry[]>(userId, { method: "bluesky:getSavedFeeds" });

  const resolveFeed = (userId: string, input: string) =>
    requestForAccount<BlueskyFeedEntry>(userId, { method: "bluesky:resolveFeed", input });

  const saveDiscoveryTimeline = (userId: string, source: SavedDiscoverySource) => {
    const isFeed = "feed" in source;
    const channel = isFeed ? "bluesky:customFeed" : "bluesky:search";
    const existing = store.timelines.find(({ userId: owner, channel: kind, options }) => {
      if (owner !== userId || kind !== channel) return false;
      return isFeed
        ? options.feedUri === source.feed.uri
        : options.query === source.query && (options.searchSort ?? "latest") === source.sort;
    });
    if (existing) return Promise.resolve(existing.id);

    const options = isFeed
      ? { feedUri: source.feed.uri, feedName: source.feed.name }
      : { query: source.query, searchSort: source.sort };
    const key = JSON.stringify(
      isFeed ? [userId, channel, source.feed.uri] : [userId, channel, source.query, source.sort],
    );
    const saving = discoverySaves.get(key);
    if (saving) return saving;
    const task = getTimelineStore()
      .createTimeline({ userId, channel, options, available: false, updateInterval: isFeed ? 60_000 : 0 })
      .finally(() => discoverySaves.delete(key));
    discoverySaves.set(key, task);
    return task;
  };

  const pruneLocallyInsertedPostIds = () => {
    const now = Date.now();
    locallyInsertedPostIds.forEach((addedAt, id) => {
      if (now - addedAt > LOCAL_BLUESKY_POST_TTL_MS) {
        locallyInsertedPostIds.delete(id);
      }
    });
  };

  const isFreshLocallyInsertedPost = (id: string) => {
    pruneLocallyInsertedPostIds();
    return locallyInsertedPostIds.has(id);
  };

  /**
   * Apply DotE's Bluesky home timeline reply policy to hydrated feed items.
   */
  const filterVisibleHomeTimelinePosts = (posts: AppBskyFeedDefs.FeedViewPost[]) => {
    return posts.filter(shouldShowBlueskyHomeTimelinePost);
  };

  const findTargetHomeTimelineIndexes = ({ timelineId, userId }: BlueskyTimelineTarget) => {
    if (!timelineId && !userId) return [];

    const indexedTimelines = store.$state.timelines.map((timeline, index) => ({ timeline, index }));
    const targetById = indexedTimelines.filter(({ timeline }) => {
      return (
        timeline.channel === "bluesky:homeTimeline" &&
        timeline.id === timelineId &&
        (!userId || timeline.userId === userId)
      );
    });

    if (targetById.length > 0) {
      return targetById.map(({ index }) => index);
    }

    return indexedTimelines
      .filter(({ timeline }) => timeline.channel === "bluesky:homeTimeline" && (!userId || timeline.userId === userId))
      .map(({ index }) => index);
  };

  const mergePostsIntoTimeline = ({
    posts,
    timelineIndex,
    isLocalInsert,
  }: {
    posts: AppBskyFeedDefs.FeedViewPost[];
    timelineIndex: number;
    isLocalInsert: boolean;
  }) => {
    const timeline = store.$state.timelines[timelineIndex];
    if (!timeline || timeline.channel !== "bluesky:homeTimeline") return;

    const nextPosts = uniqueBlueskyFeedItems(isLocalInsert ? posts : filterVisibleHomeTimelinePosts(posts));
    if (nextPosts.length === 0) return;

    if (isLocalInsert) {
      nextPosts.forEach((post) => locallyInsertedPostIds.set(resolveBlueskyFeedItemId(post), Date.now()));
    }

    if (timeline.readmoreLocked) {
      const visibleIds = new Set(timeline.posts.map(({ id }) => id));
      timeline.pendingNewPosts = mergeBlueskyFeedItemsByDateDesc(
        timeline.pendingNewPosts as BlueskyFeedPost[],
        nextPosts.filter((post) => !visibleIds.has(resolveBlueskyFeedItemId(post))),
      );
      return;
    }

    timeline.posts = mergeBlueskyFeedItemsByDateDesc(timeline.posts as BlueskyFeedPost[], nextPosts).slice(
      0,
      store.$state.settings.maxPostCount,
    );
  };

  const setPosts = (posts: AppBskyFeedDefs.FeedViewPost[]) => {
    syncRepostRecords(posts);
    const timeline = getTimelineStore();
    if (timeline.current) {
      const receivedPostIds = new Set(posts.map((post) => resolveBlueskyFeedItemId(post)));
      const nextPosts = uniqueBlueskyFeedItems(filterVisibleHomeTimelinePosts(posts));
      receivedPostIds.forEach((id) => locallyInsertedPostIds.delete(id));

      const currentTimeline = store.$state.timelines[timeline.currentIndex];
      const unconfirmedLocalPosts =
        currentTimeline?.channel === "bluesky:homeTimeline"
          ? (currentTimeline.posts as BlueskyFeedPost[]).filter((post) => {
              const id = resolveBlueskyFeedItemId(post);
              return !receivedPostIds.has(id) && isFreshLocallyInsertedPost(id);
            })
          : [];

      store.$state.timelines[timeline.currentIndex].posts = mergeBlueskyFeedItemsByDateDesc(
        nextPosts,
        unconfirmedLocalPosts,
      ).slice(0, store.$state.settings.maxPostCount);
    }
  };

  const setNotifications = (notifications: AppBskyNotificationListNotifications.Notification[]) => {
    const timeline = getTimelineStore();
    if (timeline.current) {
      timeline.setNotifications(uniqueBlueskyNotifications(notifications));
    }
  };

  const pushPosts = (posts: AppBskyFeedDefs.FeedViewPost[]) => {
    syncRepostRecords(posts);
    const timeline = getTimelineStore();
    const filteredPosts = filterVisibleHomeTimelinePosts(posts).filter((post) => {
      const currentPosts = store.$state.timelines[timeline.currentIndex].posts as BlueskyFeedPost[];
      const nextId = resolveBlueskyFeedItemId(post);
      return !currentPosts.some((currentPost) => resolveBlueskyFeedItemId(currentPost) === nextId);
    });
    if (timeline.current) {
      store.$state.timelines[timeline.currentIndex].posts.push(...uniqueBlueskyFeedItems(filteredPosts));
    }
  };

  const unshiftPosts = (posts: AppBskyFeedDefs.FeedViewPost[]) => {
    syncRepostRecords(posts);
    const timeline = getTimelineStore();
    if (timeline.current) {
      store.$state.timelines[timeline.currentIndex].posts.unshift(
        ...uniqueBlueskyFeedItems(filterVisibleHomeTimelinePosts(posts)),
      );
    }
  };

  /**
   * Run a callback for every Bluesky feed item owned by the same account.
   */
  const forEachBlueskyFeedItem = (userId: string, callback: (post: BlueskyFeedPost) => void) => {
    store.$state.timelines.forEach((timeline) => {
      if (timeline.userId !== userId) return;
      if (timeline.channel !== "bluesky:homeTimeline" && !isBlueskyDiscoveryChannel(timeline.channel)) return;

      (timeline.posts as BlueskyFeedPost[]).forEach(callback);
      (timeline.pendingNewPosts as BlueskyFeedPost[]).forEach(callback);
    });
    openPostLists.forEach((owner, posts) => {
      if (owner === userId) posts.value.forEach(callback);
    });
  };

  /**
   * Apply the viewer.repost flag and repostCount to every local copy of a Bluesky post.
   */
  const updateRepostStateAcrossTimelines = ({
    userId,
    postUri,
    repostUri,
    isReposted,
    repostCount,
  }: BlueskyRepostStateUpdate) => {
    repostRecords.set(repostKey({ userId, postUri }), isReposted ? (repostUri ?? null) : null);
    forEachBlueskyFeedItem(userId, (feedItem) => {
      if (feedItem.post.uri !== postUri) return;

      const wasReposted = Boolean(feedItem.post.viewer?.repost);
      const nextViewer = { ...(feedItem.post.viewer ?? {}) };
      if (isReposted) {
        if (!repostUri) return;
        nextViewer.repost = repostUri;
        feedItem.post.viewer = nextViewer;
        if (repostCount !== undefined) {
          feedItem.post.repostCount = repostCount;
        } else if (!wasReposted) {
          feedItem.post.repostCount = (feedItem.post.repostCount ?? 0) + 1;
        }
        return;
      }

      if (!wasReposted) return;
      delete nextViewer.repost;
      feedItem.post.viewer = nextViewer;
      feedItem.post.repostCount = Math.max(0, (feedItem.post.repostCount ?? 0) - 1);
    });
  };

  /**
   * Find the locally cached Bluesky feed item with the given app-local id.
   */
  const findBlueskyFeedItemById = (userId: string, feedItemId: string): BlueskyFeedPost | undefined => {
    let found: BlueskyFeedPost | undefined;
    forEachBlueskyFeedItem(userId, (post) => {
      if (!found && resolveBlueskyFeedItemId(post) === feedItemId) found = post;
    });
    return found;
  };

  /**
   * Remove local feed items that represent the same native Bluesky repost.
   */
  const removeRepostFeedItemsAcrossTimelines = ({ userId, postUri, repostUri }: BlueskyRepostDeleteTarget) => {
    const keepNonTargetRepost = (feedItem: BlueskyFeedPost) => {
      const reason = extractRepostReason(feedItem);
      const shouldRemove = feedItem.post.uri === postUri && reason?.uri === repostUri;
      if (shouldRemove) locallyInsertedPostIds.delete(resolveBlueskyFeedItemId(feedItem));
      return !shouldRemove;
    };

    store.$state.timelines.forEach((timeline) => {
      if (timeline.userId !== userId) return;
      if (timeline.channel !== "bluesky:homeTimeline" && !isBlueskyDiscoveryChannel(timeline.channel)) return;
      timeline.posts = (timeline.posts as BlueskyFeedPost[]).filter(keepNonTargetRepost);
      timeline.pendingNewPosts = (timeline.pendingNewPosts as BlueskyFeedPost[]).filter(keepNonTargetRepost);
    });
    openPostLists.forEach((owner, posts) => {
      if (owner === userId) posts.value = posts.value.filter(keepNonTargetRepost);
    });
  };

  /**
   * Apply repost state carried by locally inserted native repost feed items.
   */
  const updateRepostStateFromLocalPosts = (posts: AppBskyFeedDefs.FeedViewPost[], target: BlueskyTimelineTarget) => {
    const userId = target.userId ?? getTimelineStore().currentUser?.id;
    if (!userId) return;

    posts.forEach((post) => {
      const reason = extractRepostReason(post);
      if (!reason?.uri) return;
      updateRepostStateAcrossTimelines({
        userId,
        postUri: post.post.uri,
        repostUri: reason.uri,
        isReposted: true,
      });
    });
  };

  const insertLocalPosts = (posts: AppBskyFeedDefs.FeedViewPost[], target: BlueskyTimelineTarget) => {
    updateRepostStateFromLocalPosts(posts, target);

    const targetIndexes = findTargetHomeTimelineIndexes(target);
    targetIndexes.forEach((timelineIndex) => {
      mergePostsIntoTimeline({
        posts,
        timelineIndex,
        isLocalInsert: true,
      });
    });
  };

  const pushNotifications = (notifications: AppBskyNotificationListNotifications.Notification[]) => {
    const timeline = getTimelineStore();
    const currentNotifications = timeline.current?.notifications as
      AppBskyNotificationListNotifications.Notification[] | undefined;
    if (!timeline.current || !currentNotifications) return;

    const existingIds = new Set(currentNotifications.map((notification) => resolveBlueskyNotificationId(notification)));
    const filteredNotifications = uniqueBlueskyNotifications(notifications).filter(
      (notification) => !existingIds.has(resolveBlueskyNotificationId(notification)),
    );
    timeline.addMoreNotifications(filteredNotifications);
  };

  const fetchDiscoveryTimeline = async (target: TimelineStore, cursor?: string) => {
    let query: BlueskyPostQuery;
    if (target.channel === "bluesky:customFeed" && target.options.feedUri) {
      query = { method: "bluesky:getCustomFeed", feed: target.options.feedUri };
    } else if (target.channel === "bluesky:search" && target.options.query?.trim()) {
      query = {
        method: "bluesky:searchPosts",
        query: target.options.query.trim(),
        sort: target.options.searchSort ?? "latest",
      };
    } else {
      target.bluesky = {
        discoveryLoaded: true,
        discoveryError:
          target.channel === "bluesky:search" ? "設定で検索条件を指定してください" : "設定でフィードを指定してください",
      };
      return;
    }

    if (discoveryRequests.has(target)) return;
    const request = captureTimelineRequest(store, getTimelineStore());
    discoveryRequests.add(target);
    try {
      const limit = cursor ? 20 : Math.min(40, store.settings.maxPostCount);
      const result = await fetchPostPage(target.userId, query, cursor, limit);
      if (!request.isCurrent() || !result) return;
      if (!result.ok) {
        target.bluesky = {
          ...target.bluesky,
          discoveryLoaded: true,
          discoveryError: cursor ? "次の投稿を取得できませんでした" : "投稿を取得できませんでした",
        };
        return;
      }

      const { feed, cursor: nextCursor } = result.data;
      syncRepostRecords(feed);
      if (!cursor && target.channel === "bluesky:customFeed" && target.bluesky?.hasLoadedOlderPage) {
        // Refresh the head while retaining the loaded order and its pagination cursor.
        const refreshedById = new Map(uniqueBlueskyFeedItems(feed).map((post) => [post.id, post]));
        const loadedPosts = target.posts.map((post) => {
          const refreshed = refreshedById.get(post.id);
          refreshedById.delete(post.id);
          return refreshed ?? post;
        });
        target.posts = [...refreshedById.values(), ...loadedPosts];
        target.bluesky.discoveryError = undefined;
        return;
      }

      // The generator or search service determines the order and eligible replies.
      target.posts = uniqueBlueskyFeedItems(cursor ? [...(target.posts as BlueskyFeedPost[]), ...feed] : feed);
      target.bluesky = {
        discoveryLoaded: true,
        cursor: nextCursor === cursor ? undefined : nextCursor,
        hasLoadedOlderPage: cursor && target.channel === "bluesky:customFeed" ? true : undefined,
      };
    } finally {
      discoveryRequests.delete(target);
    }
  };

  const fetchPosts = async (isLatest = () => true) => {
    const timeline = getTimelineStore();
    const user = timeline.currentUser;
    const request = captureTimelineRequest(store, timeline);
    if (!timeline.current || !user || !timeline.currentInstance) {
      throw new Error("ユーザーが見つかりませんでした");
    }

    const session = user.blueskySession;
    if (!session?.did || needsReconnect(user) || reconnectingUserId.value === user.id) return;
    if (isBlueskyDiscoveryChannel(timeline.current.channel)) {
      await fetchDiscoveryTimeline(timeline.current);
      return;
    }
    const target = timeline.current;
    if (target.readmoreLocked) return;
    const targetId = target.id;
    const targetChannel = target.channel;

    const result = await ipcInvoke("api", {
      method: methodOfChannel[timeline.current.channel],
      did: session.did,
      limit: targetChannel === "bluesky:homeTimeline" ? Math.max(1, Math.min(40, store.settings.maxPostCount)) : 40,
    });
    if (
      !isLatest() ||
      target.readmoreLocked ||
      !request.isValid() ||
      !isCurrentSession(user.id, session) ||
      markReconnectRequired(user.id, result)
    )
      return;
    const data = unwrapApiResult(result, `${timeline.currentInstance?.name}のタイムラインを取得できませんでした`);
    if (!data) return false;
    if (timeline.current?.id !== targetId || timeline.current.channel !== targetChannel) return;

    if (timeline.current.channel === "bluesky:notifications") {
      if (!("notifications" in data)) return;
      setNotifications(data.notifications);
      setCursor(data.cursor);
      return true;
    }

    if (!("feed" in data)) return;
    setPosts(data.feed);
    setCursor(data.cursor);
    return true;
  };

  const fetchOlderPosts = async (channel: ChannelName) => {
    const timeline = getTimelineStore();
    const user = timeline.currentUser;
    const session = user?.blueskySession;
    const request = captureTimelineRequest(store, timeline);
    if (!user || !session?.did || !request.isCurrent() || timeline.current?.channel !== channel) return;
    if (needsReconnect(user) || reconnectingUserId.value === user.id) return;
    const cursor = timeline.current.bluesky?.cursor;
    if (!cursor) return;
    if (isBlueskyDiscoveryChannel(channel)) {
      await fetchDiscoveryTimeline(timeline.current, cursor);
      return;
    }

    const result = await ipcInvoke("api", {
      method: methodOfChannel[channel],
      did: session.did,
      limit: 20,
      cursor,
    });
    if (
      !request.isCurrent() ||
      timeline.current.bluesky?.cursor !== cursor ||
      !isCurrentSession(user.id, session) ||
      markReconnectRequired(user.id, result)
    )
      return;
    const data = unwrapApiResult(result, `${timeline.currentInstance?.name}の古いタイムラインを取得できませんでした`);
    if (!data) return;

    if (channel === "bluesky:notifications") {
      if (!("notifications" in data)) return;
      pushNotifications(data.notifications);
      setCursor(data.cursor === cursor ? undefined : data.cursor);
      return;
    }

    if (!("feed" in data)) return;
    pushPosts(data.feed);
    setCursor(data.cursor === cursor ? undefined : data.cursor);
  };

  const setCursor = (cursor?: string) => {
    const timeline = getTimelineStore();
    if (store.$state.timelines[timeline.currentIndex]) {
      store.$state.timelines[timeline.currentIndex].bluesky = {
        cursor,
      };
    }
  };

  const like = async ({ uri, cid }: { uri: string; cid: string }) => {
    const user = getTimelineStore().currentUser;
    if (!user) return;

    const result = await requestForAccount<{ uri: string }>(user.id, { method: "bluesky:like", uri, cid });
    if (!result) return;
    const res = unwrapApiResult(result, "Blueskyのいいねに失敗しました");
    if (!res) return;

    forEachBlueskyFeedItem(user.id, ({ post }) => {
      if (post.uri !== uri || post.viewer?.like === res.uri) return;
      if (!post.viewer?.like) post.likeCount = (post.likeCount ?? 0) + 1;
      post.viewer = { ...post.viewer, like: res.uri };
    });
  };

  const deleteLike = async ({ uri }: { uri: string }) => {
    const user = getTimelineStore().currentUser;
    if (!user) return;
    const result = await requestForAccount<void>(user.id, { method: "bluesky:deleteLike", uri });
    if (!result) return;
    if (!result.ok) {
      reportApiError(result, "Blueskyのいいね解除に失敗しました");
      return;
    }

    forEachBlueskyFeedItem(user.id, ({ post }) => {
      if (post.viewer?.like !== uri) return;
      delete post.viewer.like;
      post.likeCount = Math.max(0, (post.likeCount ?? 0) - 1);
    });
  };

  /** Serialize native repost actions per account and post, including duplicate menu selections. */
  const runRepostAction = async (
    target: { userId: string; postUri: string },
    failureMessage: string,
    action: (user: User) => Promise<boolean>,
  ): Promise<boolean> => {
    const key = repostKey(target);
    if (pendingReposts.has(key)) return false;
    const user = store.$state.users.find((user) => user.id === target.userId);
    if (!user?.blueskySession?.did) {
      store.$state.errors.push({ message: "Blueskyのリポスト対象アカウントが見つかりませんでした" });
      return false;
    }

    pendingReposts.add(key);
    try {
      return await action(user);
    } catch (error) {
      store.$state.errors.push({ message: failureMessage });
      console.error(failureMessage, error);
      return false;
    } finally {
      pendingReposts.delete(key);
    }
  };

  /** Create a native repost immediately and insert its activity into the original account's timelines. */
  const createRepost = async ({
    post,
    timelineId,
    userId,
  }: {
    post: AppBskyFeedDefs.PostView;
    timelineId?: string;
    userId: string;
  }): Promise<boolean> => {
    const target = { userId, postUri: post.uri };
    return runRepostAction(target, "Blueskyへのリポストに失敗しました", async (user) => {
      const did = user.blueskySession!.did;
      const by: AppBskyFeedDefs.ReasonRepost["by"] = {
        $type: "app.bsky.actor.defs#profileViewBasic",
        did,
        handle: user.blueskySession!.handle || user.name || did,
        displayName: user.name,
        avatar: user.avatarUrl || undefined,
      };

      // Notifications carry a post record without authenticated viewer state.
      // A cached negative result cannot supply counts or exclude a repost made by another client.
      let targetPost = post;
      const knownRepost = repostUriFor(target);
      if (!targetPost.viewer && knownRepost == null) {
        const result = await ipcInvoke("api", { method: "bluesky:getPosts", did, uris: [post.uri] });
        const data = unwrapApiResult(result, "Blueskyのリポスト対象投稿を取得できませんでした");
        if (!data) return false;
        const hydratedPost = data.posts?.find((item: AppBskyFeedDefs.PostView) => item.uri === post.uri);
        if (!hydratedPost) {
          store.$state.errors.push({ message: "Blueskyのリポスト対象投稿が見つかりませんでした" });
          return false;
        }
        targetPost = hydratedPost;
      }

      if (!isSameAccount(userId, did)) return false;

      const existingRepost = targetPost.viewer ? targetPost.viewer.repost : knownRepost;
      if (existingRepost) {
        updateRepostStateAcrossTimelines({
          ...target,
          repostUri: existingRepost,
          isReposted: true,
          repostCount: targetPost.repostCount,
        });
        return true;
      }

      const result = await ipcInvoke("api", {
        method: "bluesky:createRepost",
        did,
        uri: targetPost.uri,
        cid: targetPost.cid,
      });
      const repost = unwrapApiResult(result, "Blueskyへのリポストに失敗しました");
      if (!repost?.uri || !repost?.cid) {
        if (result.ok) store.$state.errors.push({ message: "Blueskyのリポスト結果を取得できませんでした" });
        return false;
      }
      if (!isSameAccount(userId, did)) return true;

      const sourceTimeline = store.$state.timelines.find(
        (timeline) =>
          timeline.id === timelineId && timeline.userId === userId && timeline.channel === "bluesky:homeTimeline",
      );
      const latestPost =
        (sourceTimeline?.posts as BlueskyFeedPost[] | undefined)?.find((entry) => entry.post.uri === post.uri)?.post ??
        targetPost;
      const repostCount = (latestPost.repostCount ?? 0) + (latestPost.viewer?.repost === repost.uri ? 0 : 1);

      insertLocalPosts(
        [
          {
            post: {
              ...targetPost,
              viewer: { ...(targetPost.viewer ?? {}), repost: repost.uri },
              repostCount,
            },
            reason: {
              $type: "app.bsky.feed.defs#reasonRepost",
              by,
              uri: repost.uri,
              cid: repost.cid,
              indexedAt: new Date().toISOString(),
            },
          },
        ],
        { timelineId, userId },
      );
      updateRepostStateAcrossTimelines({ ...target, repostUri: repost.uri, isReposted: true, repostCount });
      return true;
    });
  };

  /**
   * Delete a native Bluesky repost and update all cached copies of the reposted post.
   */
  const deleteRepost = async ({
    postUri,
    repostUri,
    userId,
  }: {
    postUri: string;
    repostUri: string;
    userId: string;
  }): Promise<boolean> => {
    return runRepostAction({ userId, postUri }, "Blueskyのリポスト解除に失敗しました", async (user) => {
      const did = user.blueskySession!.did;
      const result = await ipcInvoke("api", {
        method: "bluesky:deleteRepost",
        did,
        uri: repostUri,
      });
      if (!result.ok) {
        reportApiError(result, `${postUri}のリポスト解除失敗`);
        return false;
      }
      if (!isSameAccount(userId, did)) return true;

      updateRepostStateAcrossTimelines({ userId, postUri, repostUri, isReposted: false });
      removeRepostFeedItemsAcrossTimelines({ userId, postUri, repostUri });
      return true;
    });
  };

  /**
   * Delete my Bluesky post or repost and remove the matching feed item locally.
   */
  const deletePost = async ({
    uri,
    feedItemId,
    userId,
    isRepost,
  }: {
    uri: string;
    feedItemId: string;
    userId: string;
    isRepost: boolean;
  }): Promise<boolean> => {
    const user = store.$state.users.find((user) => user.id === userId);
    const repostedPostUri = isRepost ? findBlueskyFeedItemById(userId, feedItemId)?.post.uri : undefined;
    if (isRepost && repostedPostUri) {
      return deleteRepost({ userId, postUri: repostedPostUri, repostUri: uri });
    }
    if (!user?.blueskySession?.did) {
      store.$state.errors.push({ message: "Blueskyの削除対象アカウントが見つかりませんでした" });
      return false;
    }

    const result = await ipcInvoke("api", {
      method: isRepost ? "bluesky:deleteRepost" : "bluesky:deletePost",
      did: user.blueskySession.did,
      uri,
    });
    if (!result.ok) {
      reportApiError(result, `${feedItemId}の${isRepost ? "リポスト削除" : "投稿削除"}失敗`);
      return false;
    }

    locallyInsertedPostIds.delete(feedItemId);
    removePostAcrossTimelines(store.timelines, userId, feedItemId);
    openPostLists.forEach((owner, posts) => {
      if (owner === userId) posts.value = posts.value.filter((post) => resolveBlueskyFeedItemId(post) !== feedItemId);
    });
    return true;
  };

  return {
    checkSession,
    needsReconnect,
    reconnect,
    reconnectFailed,
    reconnectingUserId,
    getSavedFeeds,
    resolveFeed,
    fetchProfile,
    fetchPostPage,
    saveDiscoveryTimeline,
    registerPostList,
    fetchPosts,
    fetchOlderPosts,
    setCursor,
    setPosts,
    setNotifications,
    pushPosts,
    unshiftPosts,
    insertLocalPosts,
    pushNotifications,
    like,
    deleteLike,
    createRepost,
    isRepostPending,
    repostUriFor,
    deleteRepost,
    deletePost,
  };
});
