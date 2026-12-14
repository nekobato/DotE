import type { MisskeyEntities } from "@shared/types/misskey";
import { ipcInvoke } from "@/utils/ipc";
import { defineStore } from "pinia";
import { computed } from "vue";
import { DotEPost, TimelineStore, toTimelineStore, useStore } from ".";
import type { PublishedPost } from "@shared/types/postDraft";
import type { Timeline, InstanceStore } from "@shared/types/store";
import { MastodonNotification } from "@/types/mastodon";
import type { BlueskyNotification } from "@/types/bluesky";
import { defaultChannelNameFromType } from "@/utils/dote";
import { useBlueskyStore } from "./bluesky";
import { useMisskeyStore } from "./misskey";
import { useMastodonStore } from "./mastodon";
import { useNotificationUnreadStore } from "./notificationUnread";
import { captureTimelineRequest } from "./timelineRequest";
import { updatePostAcrossTimelines } from "@/utils/updatePostAcrossTimelines";
import {
  countUnreadNotifications,
  compareMastodonNotificationIds,
  isBlueskyNotification,
  isNotificationChannel,
  isUnreadNotification,
  resolveLatestNotificationMarker,
  type DotENotification,
  type NotificationReadMarker,
} from "@/utils/notifications";

export const useTimelineStore = defineStore("timeline", () => {
  const store = useStore();
  const current = computed(() => store.$state.timelines.find((timeline) => timeline.available));
  const currentIndex = computed(() => store.$state.timelines.findIndex((timeline) => timeline.available));
  const timelines = computed(() => store.$state.timelines);
  const localPublicationIds = new WeakMap<TimelineStore, Set<string>>();
  const initialRequests = new WeakMap<TimelineStore, symbol>();
  let lastReadSaveTimer: ReturnType<typeof setTimeout> | undefined;
  const notificationReadTasks = new Map<string, Promise<boolean>>();
  const timelineSaveTasks = new Map<string, Promise<void>>();

  /** Serialize writes so a selection save cannot overwrite a confirmed read marker. */
  const saveTimeline = async (id: string, write: () => Promise<void>) => {
    const previous = timelineSaveTasks.get(id) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(write);
    timelineSaveTasks.set(id, task);
    try {
      await task;
    } finally {
      if (timelineSaveTasks.get(id) === task) timelineSaveTasks.delete(id);
    }
  };

  /**
   * Get the currently active timeline state.
   */
  const getCurrentTimeline = () => {
    return store.$state.timelines[currentIndex.value];
  };

  const currentUser = computed(() => {
    return store.$state.users.find((user) => user.id === current?.value?.userId);
  });

  const currentInstance = computed(() => {
    return store.$state.instances.find((instance) => instance.id === currentUser?.value?.instanceId) as
      InstanceStore | undefined;
  });

  const blueskyStore = useBlueskyStore();
  const misskeyStore = useMisskeyStore();
  const mastodonStore = useMastodonStore();

  /**
   * Normalize posts by removing duplicates while keeping order.
   */
  const uniquePostsById = (posts: DotEPost[]) => {
    const seen = new Set<string>();
    return posts.filter((post) => {
      if (seen.has(post.id)) return false;
      seen.add(post.id);
      return true;
    });
  };

  /**
   * Clear readmore state for the timeline.
   */
  const resetReadmoreState = (timeline: TimelineStore) => {
    timeline.readmoreLocked = false;
    timeline.pendingNewPosts = [];
  };

  /**
   * Remove timeline-only runtime fields before persisting a timeline.
   */
  const toPersistedTimeline = (timeline: Timeline & Partial<TimelineStore>): Timeline => {
    const {
      posts,
      notifications,
      initialLoadState,
      mastodonNotificationReadId,
      mastodonBookmarks,
      bluesky,
      pendingNewPosts,
      readmoreLocked,
      ...timelineForStore
    } = timeline;
    return timelineForStore;
  };

  /**
   * Persist a timeline without renderer-only fields.
   */
  const persistTimeline = async (timeline: TimelineStore) => {
    await saveTimeline(timeline.id, async () => {
      const latest = store.timelines.find((item) => item.id === timeline.id);
      if (latest) await ipcInvoke("db:set-timeline", toPersistedTimeline(latest));
    });
  };

  /**
   * Persist only the notification read marker onto the latest timeline snapshot.
   */
  const persistNotificationReadMarker = async (timeline: TimelineStore, marker: NotificationReadMarker) => {
    await saveTimeline(timeline.id, async () => {
      const latestTimeline = store.timelines.find((item) => item.id === timeline.id);
      if (!latestTimeline) return;
      await ipcInvoke("db:set-timeline", {
        ...toPersistedTimeline(latestTimeline),
        lastReadNotificationId: marker.id,
        lastReadNotificationAt: marker.at,
      });
      const latest = store.timelines.find((item) => item.id === timeline.id);
      if (latest) applyNotificationReadMarker(latest, marker);
    });
  };

  /**
   * Queue posts while readmore is active.
   */
  const queuePendingPosts = (posts: DotEPost[]) => {
    const timeline = getCurrentTimeline();
    if (!timeline?.posts) return;
    const existingIds = new Set([
      ...timeline.posts.map((post: DotEPost) => post.id),
      ...timeline.pendingNewPosts.map((post: DotEPost) => post.id),
    ]);
    const unique = posts.filter((post: DotEPost) => !existingIds.has(post.id));
    if (unique.length === 0) return;
    timeline.pendingNewPosts = [...unique, ...timeline.pendingNewPosts];
  };

  /**
   * Apply pending posts to the timeline and unlock readmore.
   */
  const applyPendingNewPosts = () => {
    const timeline = getCurrentTimeline();
    if (!timeline?.posts) return;
    if (!timeline.pendingNewPosts.length) {
      timeline.readmoreLocked = false;
      return;
    }
    const mergedPosts = uniquePostsById([...timeline.pendingNewPosts, ...timeline.posts]);
    // Keep only the newest posts within maxPostCount.
    timeline.posts = mergedPosts.slice(0, store.$state.settings.maxPostCount);
    timeline.pendingNewPosts = [];
    timeline.readmoreLocked = false;
  };

  /**
   * Lock timeline updates while readmore is active.
   */
  const startReadmore = () => {
    const timeline = getCurrentTimeline();
    if (!timeline) return;
    timeline.readmoreLocked = true;
  };

  const pendingNewPostsCount = computed(() => getCurrentTimeline()?.pendingNewPosts?.length ?? 0);
  const isReadmoreLocked = computed(() => getCurrentTimeline()?.readmoreLocked ?? false);
  const notificationUnreadCountByTimelineId = computed(() => {
    return store.$state.timelines.reduce<Record<string, number>>((counts, timeline) => {
      if (!isNotificationChannel(timeline.channel)) {
        return counts;
      }

      counts[timeline.id] = countUnreadNotifications({
        notifications: timeline.notifications as DotENotification[],
        markerId: timeline.lastReadNotificationId,
        markerAt: timeline.lastReadNotificationAt,
        serverMarkerId: timeline.mastodonNotificationReadId,
      });
      return counts;
    }, {});
  });
  const currentNotificationUnreadCount = computed(() => {
    const timeline = getCurrentTimeline();
    if (!timeline) return 0;
    return notificationUnreadCountByTimelineId.value[timeline.id] ?? 0;
  });
  const isCurrentNotificationTimeline = computed(() => isNotificationChannel(getCurrentTimeline()?.channel));

  const postTimestamp = (post: DotEPost) => {
    if ("createdAt" in post) return Date.parse(post.createdAt);
    if ("created_at" in post) return Date.parse(post.created_at);
    return 0;
  };

  // Retain the relative order supplied by the server when placing an unconfirmed local item.
  const insertByTimestamp = (posts: DotEPost[], post: DotEPost) => {
    const timestamp = postTimestamp(post);
    const index = posts.findIndex((item) => postTimestamp(item) < timestamp);
    return index === -1 ? [...posts, post] : [...posts.slice(0, index), post, ...posts.slice(index)];
  };

  const newestServerPostId = () => {
    const timeline = getCurrentTimeline();
    if (!timeline) return;
    const local = localPublicationIds.get(timeline);
    return timeline.posts.find((post) => !local?.has(post.id))?.id;
  };

  const insertPublishedPost = (receipt: Exclude<PublishedPost, { platform: "bluesky" }>) => {
    const timeline = getCurrentTimeline();
    if (
      !timeline ||
      timeline.channel !== receipt.platform + ":homeTimeline" ||
      currentUser.value?.id !== receipt.context.userId ||
      currentInstance.value?.id !== receipt.context.instanceId ||
      currentInstance.value?.type !== receipt.platform ||
      (receipt.platform === "mastodon" && receipt.post.visibility === "direct")
    )
      return;

    const post = receipt.post;
    if (timeline.posts.some(({ id }) => id === post.id) || timeline.pendingNewPosts.some(({ id }) => id === post.id))
      return;
    const local = localPublicationIds.get(timeline) ?? new Set<string>();
    local.add(post.id);
    localPublicationIds.set(timeline, local);
    if (timeline.readmoreLocked) {
      timeline.pendingNewPosts = insertByTimestamp(timeline.pendingNewPosts, post);
      return;
    }
    timeline.posts = insertByTimestamp(timeline.posts, post).slice(0, store.settings.maxPostCount);
  };

  const setPosts = (posts: DotEPost[]) => {
    const timeline = getCurrentTimeline();
    if (!timeline) return;
    const local = localPublicationIds.get(timeline);
    if (local?.size) {
      const confirmed = new Set(posts.map(({ id }) => id));
      confirmed.forEach((id) => local.delete(id));
      posts = timeline.posts.filter((post) => local.has(post.id)).reduce(insertByTimestamp, uniquePostsById(posts));
      timeline.pendingNewPosts = timeline.pendingNewPosts.filter((post) => !confirmed.has(post.id));
    }
    timeline.posts = posts;
    if (!timeline.readmoreLocked) resetReadmoreState(timeline);
    if (store.settings.maxPostCount < timeline.posts.length) {
      timeline.posts = timeline.posts.slice(0, store.settings.maxPostCount);
    }
  };

  const mergeFetchedPosts = (posts: DotEPost[]) => {
    const timeline = getCurrentTimeline();
    if (!timeline) return;
    const local = localPublicationIds.get(timeline);
    if (!local?.size) {
      const incoming = posts.filter((post) => !timeline.posts.some(({ id }) => id === post.id));
      if (timeline.readmoreLocked) queuePendingPosts(incoming);
      else setPosts([...incoming, ...timeline.posts]);
      return;
    }

    if (!timeline.readmoreLocked) {
      const previous = timeline.posts.filter(({ id }) => !local.has(id));
      setPosts([...posts, ...previous]);
      return;
    }

    const byId = new Map(posts.map((post) => [post.id, post]));
    const visible = new Set(timeline.posts.map(({ id }) => id));
    const unconfirmed = timeline.pendingNewPosts.filter(({ id }) => local.has(id) && !byId.has(id));
    const pending = timeline.pendingNewPosts.filter(({ id }) => !local.has(id));
    byId.forEach((_, id) => local.delete(id));
    timeline.posts = timeline.posts.map((post) => byId.get(post.id) ?? post);
    timeline.pendingNewPosts = unconfirmed.reduce(
      insertByTimestamp,
      uniquePostsById([...posts, ...pending]).filter(({ id }) => !visible.has(id)),
    );
  };

  const setNotifications = (
    notifications: MisskeyEntities.Notification[] | MastodonNotification[] | BlueskyNotification[],
    timelineId = getCurrentTimeline()?.id,
  ) => {
    const timeline = store.timelines.find((item) => item.id === timelineId);
    if (timeline) timeline.notifications = notifications;
  };

  const setMastodonNotificationReadMarker = (timelineId: string, markerId?: string) => {
    const timeline = store.timelines.find((item) => item.id === timelineId);
    if (!timeline || timeline.channel !== "mastodon:notifications" || !markerId || !/^\d+$/.test(markerId)) return;
    const order = compareMastodonNotificationIds(markerId, timeline.mastodonNotificationReadId);
    if (order === null || order > 0) timeline.mastodonNotificationReadId = markerId;
  };

  /**
   * Persist last read post id for the current timeline (debounced).
   */
  const setLastReadId = (postId: string, lastReadAt?: string) => {
    const timeline = store.$state.timelines[currentIndex.value];
    if (!timeline || !postId) return;
    if (timeline.lastReadId === postId && (!lastReadAt || timeline.lastReadAt === lastReadAt)) return;
    const previousLastReadId = timeline.lastReadId;
    const previousLastReadAt = timeline.lastReadAt;
    timeline.lastReadId = postId;
    if (lastReadAt) {
      timeline.lastReadAt = lastReadAt;
    }
    if (lastReadSaveTimer) {
      clearTimeout(lastReadSaveTimer);
    }
    lastReadSaveTimer = setTimeout(async () => {
      try {
        await persistTimeline(timeline);
      } catch (error) {
        console.error("Failed to persist timeline lastReadId", error);
        timeline.lastReadId = previousLastReadId;
        timeline.lastReadAt = previousLastReadAt;
      }
    }, 400);
  };

  /**
   * Resolve unread count for a timeline id.
   */
  const getNotificationUnreadCount = (timelineId?: string) => {
    if (!timelineId) return 0;
    return notificationUnreadCountByTimelineId.value[timelineId] ?? 0;
  };

  /**
   * Check whether a notification is unread in the current timeline.
   */
  const isCurrentNotificationUnread = (notification: DotENotification) => {
    const timeline = getCurrentTimeline();
    if (!timeline) return false;
    return isUnreadNotification({
      notification,
      markerId: timeline.lastReadNotificationId,
      markerAt: timeline.lastReadNotificationAt,
      serverMarkerId: timeline.mastodonNotificationReadId,
    });
  };

  /**
   * Mark locally cached Bluesky notifications as read after updateSeen succeeds.
   */
  const markBlueskyNotificationsAsRead = (timeline: TimelineStore, marker: NotificationReadMarker) => {
    timeline.notifications = timeline.notifications.map((notification) => {
      const item = notification as DotENotification;
      if (
        !isBlueskyNotification(item) ||
        isUnreadNotification({ notification: item, markerId: marker.id, markerAt: marker.at })
      )
        return notification;
      return {
        ...item,
        isRead: true,
      };
    }) as MisskeyEntities.Notification[] | MastodonNotification[] | BlueskyNotification[];
  };

  /**
   * Apply DotE's local notification read marker to a timeline.
   */
  const applyNotificationReadMarker = (timeline: TimelineStore, marker: NotificationReadMarker) => {
    timeline.lastReadNotificationId = marker.id;
    timeline.lastReadNotificationAt = marker.at;
    markBlueskyNotificationsAsRead(timeline, marker);
  };

  /**
   * Synchronize the notification read marker with the active platform.
   */
  const markPlatformNotificationsAsRead = async (timeline: TimelineStore, marker: NotificationReadMarker) => {
    const user = store.users.find((item) => item.id === timeline.userId);
    const instance = store.instances.find((item) => item.id === user?.instanceId);
    if (!user || !instance) {
      throw new Error("ユーザーが見つかりませんでした");
    }

    if (instance.type === "bluesky" && !user.blueskySession?.did) {
      throw new Error("Blueskyセッション情報が見つかりませんでした");
    }

    const result =
      instance.type === "misskey"
        ? await ipcInvoke("api", {
            method: "misskey:markAllNotificationsAsRead",
            instanceUrl: instance.url,
            token: user.token,
          })
        : instance.type === "mastodon"
          ? await ipcInvoke("api", {
              method: "mastodon:updateNotificationMarker",
              instanceUrl: instance.url,
              token: user.token,
              notificationId: marker.id,
            })
          : await ipcInvoke("api", {
              method: "bluesky:updateSeenNotifications",
              did: user.blueskySession!.did,
              seenAt: marker.at,
            });

    if (!result.ok) {
      throw new Error(result.error.message);
    }
  };

  /**
   * Mark loaded notifications in the active notification timeline as read.
   */
  const markCurrentNotificationsAsReadInternal = async (timeline: TimelineStore) => {
    if (!timeline || !isNotificationChannel(timeline.channel)) return false;
    if (getNotificationUnreadCount(timeline.id) === 0) return false;

    const latestMarker = resolveLatestNotificationMarker(timeline.notifications as DotENotification[]);
    if (!latestMarker) return false;
    const marker = {
      ...latestMarker,
      at: new Date().toISOString(),
    };

    try {
      await markPlatformNotificationsAsRead(timeline, marker);
      useNotificationUnreadStore().refreshAfterRead(timeline.userId);
      await persistNotificationReadMarker(timeline, marker);
      return true;
    } catch (error) {
      store.$state.errors.push({
        message: "通知の既読化に失敗しました",
      });
      console.error("Failed to mark notifications as read", error);
      return false;
    }
  };

  /**
   * Mark loaded notifications in the active notification timeline as read without overlapping requests.
   */
  const markCurrentNotificationsAsRead = async () => {
    const timeline = getCurrentTimeline();
    if (!timeline || !isNotificationChannel(timeline.channel)) return false;
    const pending = notificationReadTasks.get(timeline.id);
    if (pending) return pending;
    const task = markCurrentNotificationsAsReadInternal(timeline).finally(() => {
      notificationReadTasks.delete(timeline.id);
    });
    notificationReadTasks.set(timeline.id, task);
    return task;
  };

  const fetchInitialPosts = async () => {
    const target = current.value;
    const instance = currentInstance.value;
    if (!target || !currentUser.value || !instance) {
      throw new Error("ユーザーが見つかりませんでした");
    }
    const providers = { bluesky: blueskyStore, misskey: misskeyStore, mastodon: mastodonStore };
    const context = captureTimelineRequest(store, {
      get current() {
        return current.value;
      },
    });
    const request = Symbol();
    initialRequests.set(target, request);
    const isCurrent = () => context.isCurrent() && initialRequests.get(target) === request;

    try {
      const loaded = await providers[instance.type].fetchPosts();
      if (loaded !== undefined && isCurrent()) {
        target.initialLoadState = loaded ? "ready" : "error";
      }
    } catch (error) {
      if (!isCurrent()) return;
      target.initialLoadState = "error";
      store.errors.push({ message: `${instance.name}のタイムラインを取得できませんでした` });
      console.error("Failed to load timeline", error);
    }
  };

  // misskey, mastotodon
  const fetchDiffPosts = async () => {
    if (store.timelines[currentIndex.value]?.posts?.length === 0) return;
    if (!current.value || !currentUser.value || !currentInstance.value) {
      throw new Error("ユーザーが見つかりませんでした");
    }

    const instanceType = currentInstance.value.type;
    switch (instanceType) {
      case "bluesky":
        // Blueskyは差分取得に対応していない
        break;
      case "misskey":
        await misskeyStore.fetchDiffPosts();
        break;
      case "mastodon":
        await mastodonStore.fetchDiffPosts();
        break;
      default:
        throw new Error(`未対応のインスタンスタイプ: ${instanceType}`);
    }
  };

  const updateTimeline = async (timeline: Timeline) => {
    await saveTimeline(timeline.id, async () => {
      const latest = store.timelines.find((item) => item.id === timeline.id);
      if (!latest) return;
      await ipcInvoke("db:set-timeline", {
        ...toPersistedTimeline(timeline),
        lastReadNotificationId: latest.lastReadNotificationId,
        lastReadNotificationAt: latest.lastReadNotificationAt,
      });
    });
    await store.initTimelines();
  };

  const createTimeline = async (timeline: Omit<Timeline, "id">) => {
    const saved = await ipcInvoke("db:set-timeline", timeline);
    store.timelines.push(toTimelineStore(saved));
    return saved.id;
  };

  /**
   * Keep the timeline state usable after one or more timelines were deleted.
   */
  const normalizeTimelinesAfterDeletion = async () => {
    await store.initTimelines();

    if (store.$state.users.length === 0) {
      return;
    }

    if (store.$state.timelines.length === 0) {
      const fallbackUser = store.users[0];
      const instance = store.instances.find((item) => item.id === fallbackUser.instanceId);

      await ipcInvoke("db:set-timeline", {
        userId: fallbackUser.id,
        channel: defaultChannelNameFromType(instance?.type),
        options: {},
        updateInterval: 60 * 1000, // 60 sec
        available: true,
      });
      await store.initTimelines();
      return;
    }

    if (!store.$state.timelines.some((timeline) => timeline.available)) {
      store.$state.timelines[0].available = true;
      await persistTimeline(store.$state.timelines[0]);
      await store.initTimelines();
    }
  };

  const deleteTimelineByUserId = async (userId: string) => {
    const targetTimelines = store.$state.timelines.filter((timeline) => timeline.userId === userId);

    await Promise.all(
      targetTimelines.map((timeline) =>
        ipcInvoke("db:delete-timeline", {
          id: timeline.id,
        }),
      ),
    );

    await normalizeTimelinesAfterDeletion();
  };

  const deleteTimeline = async (timelineId: string) => {
    await ipcInvoke("db:delete-timeline", {
      id: timelineId,
    });
    await normalizeTimelinesAfterDeletion();
  };

  const changeActiveTimeline = async (index: number) => {
    if (lastReadSaveTimer) {
      clearTimeout(lastReadSaveTimer);
      lastReadSaveTimer = undefined;
    }
    if (!store.timelines[index] || store.timelines[index].available) return;

    store.$state.timelines.forEach((timeline, i) => {
      timeline.available = i === index;
    });

    await Promise.all(store.$state.timelines.map(persistTimeline));
    await store.initTimelines();
  };

  const addNewPost = (post: DotEPost) => {
    const timeline = getCurrentTimeline();
    if (!timeline?.posts) return;
    const existingIndex = timeline.posts.findIndex((p: DotEPost) => p.id === post.id);
    if (existingIndex >= 0) {
      timeline.posts = timeline.posts.map((p: DotEPost, index: number) =>
        index === existingIndex ? post : p,
      ) as DotEPost[];
      return;
    }
    const existingPendingIndex = timeline.pendingNewPosts.findIndex((p: DotEPost) => p.id === post.id);
    if (existingPendingIndex >= 0) {
      timeline.pendingNewPosts = timeline.pendingNewPosts.map((p: DotEPost, index: number) =>
        index === existingPendingIndex ? post : p,
      ) as DotEPost[];
      return;
    }
    if (timeline.readmoreLocked) {
      queuePendingPosts([post]);
      return;
    }
    timeline.posts = [post, ...timeline.posts] as DotEPost[];

    if (store.settings.maxPostCount < timeline.posts.length) {
      timeline.posts.pop();
    }
  };

  const updatePost = <T extends DotEPost>(post: T) => {
    const userId = currentUser.value?.id;
    if (!userId) return;
    updatePostAcrossTimelines(store.timelines, post, userId);
    const timeline = getCurrentTimeline();
    if (!timeline?.pendingNewPosts?.length) return;
    timeline.pendingNewPosts = timeline.pendingNewPosts.map((pending: DotEPost) =>
      pending.id === post.id ? post : pending,
    ) as DotEPost[];
  };

  const removePost = (postId: string) => {
    const timeline = getCurrentTimeline();
    if (!timeline?.posts) return;
    localPublicationIds.get(timeline)?.delete(postId);
    timeline.posts = timeline.posts.filter((post: DotEPost) => post.id !== postId) as DotEPost[];
    if (timeline.pendingNewPosts.length) {
      timeline.pendingNewPosts = timeline.pendingNewPosts.filter((post: DotEPost) => post.id !== postId) as DotEPost[];
    }
  };

  const addNewNotification = <T extends MisskeyEntities.Notification | MastodonNotification | BlueskyNotification>(
    notification: T,
  ) => {
    if (!store.timelines[currentIndex.value]?.notifications) return;
    store.timelines[currentIndex.value].notifications = [
      notification,
      ...store.timelines[currentIndex.value].notifications,
    ] as MisskeyEntities.Notification[] | MastodonNotification[] | BlueskyNotification[];
  };

  const addMorePosts = (posts: DotEPost[]) => {
    const timeline = getCurrentTimeline();
    if (!timeline?.posts) return;
    const filteredPosts = posts.filter((post: DotEPost) => !timeline.posts.some((p: DotEPost) => p.id === post.id));
    timeline.posts = [...timeline.posts, ...filteredPosts] as DotEPost[];
  };

  const addMoreNotifications = (
    notifications: MisskeyEntities.Notification[] | MastodonNotification[] | BlueskyNotification[],
  ) => {
    if (!store.timelines[currentIndex.value]?.notifications) return;
    store.timelines[currentIndex.value].notifications = [
      ...store.timelines[currentIndex.value].notifications,
      ...notifications,
    ] as MisskeyEntities.Notification[] | MastodonNotification[] | BlueskyNotification[];
  };

  const isTimelineAvailable = computed(() => {
    if (!current.value) return false;
    if (!current.value?.userId || !current.value?.channel || !current.value?.available) return false;
    if (current.value?.channel === "misskey:channel" && !current.value?.options?.channelId) return false;
    return true;
  });

  return {
    timelines,
    deleteTimeline,
    deleteTimelineByUserId,
    current,
    currentIndex,
    isTimelineAvailable,
    currentUser,
    currentInstance,
    fetchInitialPosts,
    fetchDiffPosts,
    updateTimeline,
    createTimeline,
    changeActiveTimeline,
    addNewPost,
    updatePost,
    removePost,
    addMorePosts,
    addNewNotification,
    addMoreNotifications,
    setPosts,
    insertPublishedPost,
    newestServerPostId,
    mergeFetchedPosts,
    setNotifications,
    setMastodonNotificationReadMarker,
    setLastReadId,
    startReadmore,
    queuePendingPosts,
    applyPendingNewPosts,
    pendingNewPostsCount,
    isReadmoreLocked,
    currentNotificationUnreadCount,
    isCurrentNotificationTimeline,
    getNotificationUnreadCount,
    isCurrentNotificationUnread,
    markCurrentNotificationsAsRead,
  };
});
