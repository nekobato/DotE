import type { MisskeyEntities } from "@shared/types/misskey";
import { ipcInvoke } from "@/utils/ipc";
import { defineStore } from "pinia";
import { computed } from "vue";
import { DotEPost, TimelineStore, toTimelineStore, useStore } from ".";
import type { PublishedPost } from "@shared/types/postDraft";
import type { Timeline, InstanceStore } from "@shared/types/store";
import { MastodonNotification } from "@/types/mastodon";
import type { BlueskyNotification } from "@/types/bluesky";
import { timelineSettingError } from "@/utils/timelineSettings";
import { defaultChannelNameFromType } from "@/utils/dote";
import { useBlueskyStore } from "./bluesky";
import { useMisskeyStore } from "./misskey";
import { useMastodonStore } from "./mastodon";
import { useNotificationUnreadStore } from "./notificationUnread";
import { captureTimelineRequest } from "./timelineRequest";
import { updatePostAcrossTimelines } from "@/utils/updatePostAcrossTimelines";
import {
  unreadNotifications,
  compareMastodonNotificationIds,
  isBlueskyNotification,
  isNotificationChannel,
  isUnreadNotification,
  resolveLatestNotificationMarker,
  resolveNotificationId,
  type DotENotification,
  type NotificationReadMarker,
} from "@/utils/notifications";

export const useTimelineStore = defineStore("timeline", () => {
  const store = useStore();
  const current = computed(() => {
    const selected = store.timelines.filter((timeline) => timeline.available);
    return selected.length === 1 ? selected[0] : undefined;
  });
  const currentIndex = computed(() => (current.value ? store.timelines.indexOf(current.value) : -1));
  const timelines = computed(() => store.$state.timelines);
  const localPublicationIds = new WeakMap<TimelineStore, Set<string>>();
  const initialRequests = new WeakMap<TimelineStore, { liveNotifications: Set<string> }>();
  const pendingNotificationRefresh = new WeakSet<TimelineStore>();
  const lastReadSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let selectionTask = Promise.resolve();
  const notificationReadTasks = new Map<string, Promise<boolean>>();
  const timelineSaveTasks = new Map<string, Promise<void>>();

  /** Serialize edits so a settings save cannot overwrite a confirmed read marker. */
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
  const persistNotificationReadMarker = async (
    timeline: TimelineStore,
    marker: NotificationReadMarker,
    userId: string,
    instanceId: string,
  ) => {
    /** A timeline ID can survive an account change in settings. */
    const ownedTimeline = () =>
      store.timelines.find(
        (item) =>
          item.id === timeline.id &&
          item.userId === userId &&
          isNotificationChannel(item.channel) &&
          store.users.some((user) => user.id === userId && user.instanceId === instanceId),
      );
    await saveTimeline(timeline.id, async () => {
      const latestTimeline = ownedTimeline();
      if (!latestTimeline) return;
      await ipcInvoke("db:set-timeline", {
        ...toPersistedTimeline(latestTimeline),
        lastReadNotificationId: marker.id,
        lastReadNotificationAt: marker.at,
      });
      const latest = ownedTimeline();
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
  const unreadIdsByTimeline = computed(() => {
    return store.$state.timelines.reduce<Record<string, Set<string>>>((ids, timeline) => {
      if (!isNotificationChannel(timeline.channel)) {
        return ids;
      }

      const unread = unreadNotifications({
        notifications: timeline.notifications as DotENotification[],
        markerId: timeline.lastReadNotificationId,
        markerAt: timeline.lastReadNotificationAt,
        serverMarkerId: timeline.mastodonNotificationReadId,
      });
      ids[timeline.id] = new Set(unread.map(resolveNotificationId));
      return ids;
    }, {});
  });
  const currentNotificationUnreadCount = computed(() => {
    const timeline = getCurrentTimeline();
    if (!timeline) return 0;
    return unreadIdsByTimeline.value[timeline.id]?.size ?? 0;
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

  /** Place newer events received during a request around the page without reordering the page itself. */
  const withLivePosts = (page: DotEPost[], live: DotEPost[]) => {
    const ids = new Set(page.map(({ id }) => id));
    const extra = live.filter(({ id }) => !ids.has(id));
    return extra.reduceRight((items, post) => {
      const time = postTimestamp(post);
      return time ? insertByTimestamp(items, post) : [post, ...items];
    }, page);
  };

  /** Replace a snapshot without dropping stream events that arrived in flight. */
  const setPosts = (posts: DotEPost[], previousIds?: Set<string>) => {
    const timeline = getCurrentTimeline();
    if (!timeline) return;
    const local = localPublicationIds.get(timeline);
    if (previousIds) {
      const live = timeline.posts.filter(({ id }) => !previousIds.has(id) && !local?.has(id));
      posts = withLivePosts(posts, live);
    }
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

  /** Keep each overlapping post in its server page position, including the newest entry. */
  const mergeFetchedPosts = (posts: DotEPost[], sinceId?: string) => {
    const timeline = getCurrentTimeline();
    if (!timeline) return;
    const local = localPublicationIds.get(timeline);
    const previous = timeline.posts.filter(({ id }) => !local?.has(id));
    const boundary = sinceId ? previous.findIndex(({ id }) => id === sinceId) : 0;
    const live = timeline.readmoreLocked
      ? timeline.pendingNewPosts
      : previous.slice(0, boundary < 0 ? previous.length : boundary);
    posts = withLivePosts(
      posts,
      live.filter(({ id }) => !local?.has(id)),
    );
    if (!timeline.readmoreLocked) {
      setPosts(uniquePostsById([...posts, ...previous]));
      return;
    }
    if (!local?.size) {
      const visible = new Set(previous.map(({ id }) => id));
      timeline.pendingNewPosts = uniquePostsById(posts).filter(({ id }) => !visible.has(id));
      return;
    }

    const byId = new Map(posts.map((post) => [post.id, post]));
    const visible = new Set(timeline.posts.map(({ id }) => id));
    const unconfirmed = timeline.pendingNewPosts.filter(({ id }) => local.has(id) && !byId.has(id));
    byId.forEach((_, id) => local.delete(id));
    timeline.posts = timeline.posts.map((post) => byId.get(post.id) ?? post);
    timeline.pendingNewPosts = unconfirmed.reduce(
      insertByTimestamp,
      uniquePostsById(posts).filter(({ id }) => !visible.has(id)),
    );
  };

  /** Keep the first occurrence of a notification when pages and live events overlap. */
  const uniqueNotifications = (items: DotENotification[]): TimelineStore["notifications"] => {
    const ids = new Set<string>();
    return items.filter((item) => {
      const id = resolveNotificationId(item);
      if (!id || ids.has(id)) return false;
      ids.add(id);
      return true;
    }) as TimelineStore["notifications"];
  };

  /** Replace the current notification page, including Bluesky cursor resets. */
  const setNotifications = (
    notifications: MisskeyEntities.Notification[] | MastodonNotification[] | BlueskyNotification[],
  ) => {
    const timeline = getCurrentTimeline();
    if (timeline) timeline.notifications = notifications;
  };

  /** Only stream arrivals can precede the refreshed page. Concurrent pagination stays at the tail. */
  const mergeNotificationPage = (timeline: TimelineStore, notifications: DotENotification[]) => {
    const arrivals = initialRequests.get(timeline)?.liveNotifications;
    const page = new Set(notifications.map(resolveNotificationId));
    const live = timeline.notifications.filter((item) => {
      const id = resolveNotificationId(item);
      return arrivals?.has(id) && !page.has(id);
    });
    timeline.notifications = uniqueNotifications([...live, ...notifications, ...timeline.notifications]);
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
    clearTimeout(lastReadSaveTimers.get(timeline.id));
    const timer = setTimeout(async () => {
      lastReadSaveTimers.delete(timeline.id);
      try {
        await persistTimeline(timeline);
      } catch (error) {
        console.error("Failed to persist timeline lastReadId", error);
        timeline.lastReadId = previousLastReadId;
        timeline.lastReadAt = previousLastReadAt;
      }
    }, 400);
    lastReadSaveTimers.set(timeline.id, timer);
  };

  /**
   * Resolve unread count for a timeline id.
   */
  const getNotificationUnreadCount = (timelineId?: string) => {
    if (!timelineId) return 0;
    return unreadIdsByTimeline.value[timelineId]?.size ?? 0;
  };

  /**
   * Check whether a notification is unread in the current timeline.
   */
  const isCurrentNotificationUnread = (notification: DotENotification) => {
    const timeline = getCurrentTimeline();
    if (!timeline) return false;
    return unreadIdsByTimeline.value[timeline.id]?.has(resolveNotificationId(notification)) ?? false;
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

    const userId = timeline.userId;
    const instanceId = store.users.find((user) => user.id === userId)?.instanceId;
    if (!instanceId) return false;
    try {
      await markPlatformNotificationsAsRead(timeline, marker);
      useNotificationUnreadStore().refreshAfterRead(userId);
      await persistNotificationReadMarker(timeline, marker, userId, instanceId);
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
    const key = JSON.stringify([timeline.id, timeline.userId, currentUser.value?.instanceId]);
    const pending = notificationReadTasks.get(key);
    if (pending) return pending;
    const task = markCurrentNotificationsAsReadInternal(timeline).finally(() => {
      notificationReadTasks.delete(key);
    });
    notificationReadTasks.set(key, task);
    return task;
  };

  /** Only the latest request for this timeline may commit its list and pagination position. */
  const fetchInitialPosts = async (): Promise<void> => {
    const target = current.value;
    const instance = currentInstance.value;
    if (!target || !currentUser.value || !instance) {
      throw new Error("ユーザーが見つかりませんでした");
    }
    if (timelineSettingError(target)) return;
    const providers = { bluesky: blueskyStore, misskey: misskeyStore, mastodon: mastodonStore };
    const context = captureTimelineRequest(store, {
      get current() {
        return current.value;
      },
    });
    const request = { liveNotifications: new Set<string>() };
    initialRequests.set(target, request);
    const isCurrent = () => context.isCurrent() && initialRequests.get(target) === request;

    try {
      const loaded = await providers[instance.type].fetchPosts(() => initialRequests.get(target) === request);
      if (loaded !== undefined && isCurrent()) {
        target.initialLoadState = loaded ? "ready" : "error";
      }
    } catch (error) {
      if (!isCurrent()) return;
      target.initialLoadState = "error";
      store.errors.push({ message: `${instance.name}のタイムラインを取得できませんでした` });
      console.error("Failed to load timeline", error);
    } finally {
      if (initialRequests.get(target) === request) {
        initialRequests.delete(target);
        if (pendingNotificationRefresh.delete(target) && context.isCurrent()) await fetchInitialPosts();
      }
    }
  };

  /** A notification refresh or an empty timeline needs the first page, not a post cursor. */
  const fetchDiffPosts = async () => {
    if (!current.value || !currentUser.value || !currentInstance.value) {
      throw new Error("ユーザーが見つかりませんでした");
    }

    const instanceType = currentInstance.value.type;
    if (instanceType !== "bluesky" && (isCurrentNotificationTimeline.value || !newestServerPostId())) {
      if (initialRequests.has(current.value)) {
        if (isCurrentNotificationTimeline.value) pendingNotificationRefresh.add(current.value);
      } else {
        await fetchInitialPosts();
      }
      return;
    }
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
      const saved = toPersistedTimeline(timeline);
      if (latest.userId === timeline.userId) {
        saved.lastReadNotificationId = latest.lastReadNotificationId;
        saved.lastReadNotificationAt = latest.lastReadNotificationAt;
      } else {
        delete saved.lastReadNotificationId;
        delete saved.lastReadNotificationAt;
        delete saved.lastReadId;
        delete saved.lastReadAt;
      }
      await ipcInvoke("db:set-timeline", saved);
      await store.initTimelines();
    });
  };

  const createTimeline = async (timeline: Omit<Timeline, "id">) => {
    const saved = await ipcInvoke("db:set-timeline", timeline);
    store.timelines.push(toTimelineStore(saved));
    return saved.id;
  };

  /** Add a home timeline for the chosen account, selecting the first row at creation. */
  const createHomeTimeline = async (userId: string) => {
    const user = store.users.find((item) => item.id === userId);
    const instance = store.instances.find((item) => item.id === user?.instanceId);
    if (!user || !instance) {
      throw new Error("追加先のアカウントを確認できませんでした");
    }

    return createTimeline({
      userId: user.id,
      channel: defaultChannelNameFromType(instance.type),
      options: {},
      updateInterval: 60_000,
      available: store.timelines.length === 0,
    });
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
      await changeActiveTimeline(0);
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

  /** Keep the previous feed live until the entire selection has been committed. */
  const changeActiveTimeline = async (index: number) => {
    const id = store.timelines[index]?.id;
    if (!id) return;
    const task = selectionTask.then(async () => {
      if (current.value?.id === id || !store.timelines.some((item) => item.id === id)) return;
      await ipcInvoke("db:select-timeline", { id });
      if (!store.timelines.some((item) => item.id === id)) return;
      store.timelines = store.timelines.map((timeline) =>
        toTimelineStore({ ...toPersistedTimeline(timeline), available: timeline.id === id }),
      );
    });
    // A rejected write must not prevent the next selection or retry.
    selectionTask = task.catch(() => {});
    await task;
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
    const timeline = current.value;
    if (!timeline || !isNotificationChannel(timeline.channel)) return;
    const id = resolveNotificationId(notification);
    if (!id || timeline.notifications.some((item) => resolveNotificationId(item) === id)) return;
    initialRequests.get(timeline)?.liveNotifications.add(id);
    timeline.notifications = [notification, ...timeline.notifications] as TimelineStore["notifications"];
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
    const timeline = current.value;
    if (timeline) timeline.notifications = uniqueNotifications([...timeline.notifications, ...notifications]);
  };

  const isTimelineAvailable = computed(() => {
    if (!current.value?.channel || !currentUser.value || !currentInstance.value) return false;
    return !timelineSettingError(current.value);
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
    createHomeTimeline,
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
    mergeNotificationPage,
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
