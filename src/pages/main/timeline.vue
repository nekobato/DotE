<script setup lang="ts">
// Vue関連
import { computed, nextTick, provide, reactive, ref, onBeforeUnmount, onMounted, watch } from "vue";
import { resolveMisskeyNote } from "@/utils/misskey";
import { timelineSettingError } from "@/utils/timelineSettings";
import { useRouter } from "vue-router";

// 外部ライブラリ
import { AppBskyFeedDefs } from "@atproto/api";
import { ElDialog } from "element-plus";

// コンポーネント - 共通
import ErrorPost from "@/components/PostItem/ErrorPost.vue";
import PostList from "@/components/PostList.vue";
import ReadMore from "@/components/Readmore.vue";
import TimelineHeader from "@/components/TimelineHeader.vue";
import DoteKiraKiraLoading from "@/components/common/DoteKirakiraLoading.vue";
import TimelineEmptyState from "@/components/common/TimelineEmptyState.vue";
import ScrollToTop from "@/components/ScrollToTop.vue";
import PostThreadView from "@/components/PostThread/PostThreadView.vue";
import BlueskyFeedPicker from "@/components/BlueskyDiscovery/BlueskyFeedPicker.vue";
import BlueskyPostListView from "@/components/BlueskyDiscovery/BlueskyPostListView.vue";
import BlueskyViewHeader from "@/components/BlueskyDiscovery/BlueskyViewHeader.vue";
import MastodonFeedback from "@/components/MastodonDiscovery/MastodonFeedback.vue";
import MastodonProfileView from "@/components/MastodonDiscovery/MastodonProfileView.vue";
import MastodonReportDialog from "@/components/MastodonDiscovery/MastodonReportDialog.vue";
import MastodonSearchView from "@/components/MastodonDiscovery/MastodonSearchView.vue";

// コンポーネント - プラットフォーム固有
import BlueskyPost from "@/components/PostItem/BlueskyPost.vue";
import BlueskyNotification from "@/components/PostItem/BlueskyNotification.vue";
import MastodonNotification from "@/components/PostItem/MastodonNotification.vue";
import MastodonToot from "@/components/PostItem/MastodonToot.vue";
import MisskeyNote from "@/components/PostItem/MisskeyNote.vue";
import MisskeyNotification from "@/components/PostItem/MisskeyNotification.vue";
import MisskeyAdCarousel from "@/components/misskey/MisskeyAdCarousel.vue";

// Store関連
import { useStore } from "@/store";
import { useTimelineStore } from "@/store/timeline";
import { useBlueskyStore } from "@/store/bluesky";
import { useMastodonStore } from "@/store/mastodon";
import { usePublishedPostStore } from "@/store/publishedPost";
import { useMisskeyStore } from "@/store/misskey";

// 型定義
import type {
  MastodonAccount,
  MastodonNotification as MastodonNotificationType,
  MastodonReportTarget,
  MastodonToot as MastodonTootType,
} from "@/types/mastodon";
import { mastodonViewActionsKey } from "@/types/mastodon-discovery";
import type { BlueskyNotification as BlueskyNotificationType } from "@/types/bluesky";
import type { BlueskyFeedEntry } from "@shared/types/bluesky";
import type { MisskeyStreamAccount } from "@shared/types/ipc";
import { ownsMisskeyNote } from "@shared/misskey-account";
import { MisskeyEntities, type MisskeyNote as MisskeyNoteType } from "@shared/types/misskey";

// ユーティリティ
import {
  extractRepostReason,
  isBlueskyDiscoveryChannel,
  resolveBlueskyFeedItemId,
  resolveBlueskyNotificationId,
  resolveBlueskyReplyRef,
} from "@/utils/bluesky";
import { ipcSend } from "@/utils/ipc";
import { resolveNotificationId, type DotENotification } from "@/utils/notifications";
import { useNotificationReadSync } from "@/composables/useNotificationReadSync";
import { useTimelineNavigation } from "@/composables/useTimelineNavigation";

// Composables
import { useTimelineState } from "@/composables/useTimelineState";

const store = useStore();
const router = useRouter();
const timelineStore = useTimelineStore();
const mastodonStore = useMastodonStore();
const misskeyStore = useMisskeyStore();
const blueskyStore = useBlueskyStore();
const publishedPostStore = usePublishedPostStore();
const publishedNotice = computed(() => publishedPostStore.current);

const openPublishedPost = () => {
  const url = publishedNotice.value?.post.url;
  if (url) ipcSend("open-url", { url });
};

const blueskyReconnectUser = computed(() => {
  const user = timelineStore.currentUser;
  if (timelineStore.currentInstance?.type === "bluesky" && user && blueskyStore.needsReconnect(user)) return user;
});

const reconnectBlueskyTimeline = async (userId: string) => {
  if ((await blueskyStore.reconnect(userId)) && timelineStore.currentUser?.id === userId) {
    await timelineStore.fetchInitialPosts();
  }
};

// Composables
const { scrollPosition, hazeSettings, scrollState, platformData } = useTimelineState();
const READ_INTERSECTION_RATIO = 0.3;

/**
 * Misskeyの投稿更新をトリガーします。
 */
const onMisskeyRefreshPost = (postId: string) => {
  void misskeyStore.updatePost({ postId });
};

/** Bind both reaction shortcuts to their originating account without forwarding credentials. */
const reactionAccount = (): MisskeyStreamAccount | undefined => {
  const instance = timelineStore.currentInstance;
  const user = timelineStore.currentUser;
  if (instance?.type !== "misskey" || !instance.url || !user?.token) return;
  return { userId: user.id, instanceUrl: instance.url };
};

/** Open the emoji picker for the account that initiated the action. */
const onMisskeyNewReaction = (postId: string) => {
  const account = reactionAccount();
  if (!account) return;
  ipcSend("post:reaction", {
    ...account,
    noteId: postId,
    emojis: emojis.value || [],
  });
};

/**
 * Misskeyのリアクション操作を行います。
 */
const onMisskeyReaction = (payload: { postId: string; reaction: string }) => {
  const account = reactionAccount();
  if (account) ipcSend("main:reaction", { ...payload, ...account });
};

/**
 * Misskeyのリポストウィンドウを開きます。
 */
const onMisskeyRepost = (payload: { post: MisskeyNoteType; emojis: { name: string; url: string }[] }) => {
  ipcSend("post:repost", {
    ...payload,
    ...currentPostTargetPayload(),
  });
};

/**
 * Misskeyの返信ウィンドウを開きます。
 */
const onMisskeyReply = (note: MisskeyNoteType) => {
  ipcSend("post:create", {
    post: note,
    emojis: emojis.value,
    mode: "reply",
    replyToId: note.id,
    ...currentPostTargetPayload(),
  });
};

/**
 * Mastodonの返信ウィンドウを開きます。
 */
const onMastodonReply = (toot: MastodonTootType) => {
  ipcSend("post:create", {
    post: toot,
    mode: "reply",
    replyToId: toot.id,
    ...currentPostTargetPayload(),
  });
};

/**
 * MastodonのBoost確認画面を開きます。
 */
const onMastodonBoost = (toot: MastodonTootType) => {
  ipcSend("post:repost", {
    post: toot,
    mode: "boost",
    ...currentPostTargetPayload(),
  });
};

/**
 * Blueskyのネイティブリポストを、選択時のアカウントで作成します。
 */
const onBlueskyRepost = (payload: { post: AppBskyFeedDefs.PostView }) => {
  const userId = timelineStore.currentUser?.id;
  if (!userId) return;
  void blueskyStore.createRepost({ ...payload, userId, timelineId: timelineStore.current?.id });
};

/** Blueskyの引用投稿ウィンドウを開きます。 */
const onBlueskyQuote = (payload: { post: AppBskyFeedDefs.PostView }) => {
  ipcSend("post:repost", {
    ...payload,
    mode: "quote",
    ...currentPostTargetPayload(),
  });
};

/**
 * Blueskyのネイティブリポストを解除します。
 */
const onBlueskyDeleteRepost = (payload: { postUri: string; repostUri: string }) => {
  const userId = timelineStore.currentUser?.id;
  if (!userId) return;
  void blueskyStore.deleteRepost({ ...payload, userId });
};

/**
 * Blueskyの返信ウィンドウを開きます。
 */
const onBlueskyReply = (post: AppBskyFeedDefs.FeedViewPost) => {
  ipcSend("post:create", {
    post: post.post,
    mode: "reply",
    blueskyReplyTo: resolveBlueskyReplyRef(post),
    ...currentPostTargetPayload(),
  });
};

const timelineContainer = ref<HTMLDivElement | null>(null);

// Computed values from composables
const hazeOpacity = computed(() => hazeSettings.value.opacity);
const isHazeMode = computed(() => hazeSettings.value.isEnabled);
const {
  frames,
  currentView,
  open: openView,
  back: backFromView,
  close: closeViews,
} = useTimelineNavigation(
  timelineContainer,
  () => timelineStore.isCurrentNotificationTimeline,
  (destination) => {
    if (isHazeMode.value) return false;
    const platform = timelineStore.currentInstance?.type;
    if (destination.kind === "thread") return platform === destination.target.platform;
    if (destination.kind === "mastodonSearch" || destination.kind === "mastodonProfile") return platform === "mastodon";
    return platform === "bluesky";
  },
);
const mastodonUserId = computed(() =>
  timelineStore.currentInstance?.type === "mastodon" ? timelineStore.currentUser?.id : undefined,
);
const mastodonReport = ref<MastodonReportTarget>();
const isOwnMastodonAccount = (account: MastodonAccount) =>
  !!mastodonUserId.value && (account.acct || account.username) === timelineStore.currentUser?.name;
provide(mastodonViewActionsKey, {
  userId: mastodonUserId,
  isOwnAccount: isOwnMastodonAccount,
  openProfile: (account, trigger) => {
    if (account.id) openView({ kind: "mastodonProfile", account }, trigger);
  },
  openReport: (target) => {
    if (mastodonUserId.value && target.account.id && !isOwnMastodonAccount(target.account))
      mastodonReport.value = target;
  },
  openSettings: () => {
    void router.push({ name: "MainSettings" });
  },
});
const isThread = computed(() => currentView.value?.destination.kind === "thread");
const bookmarkTimeline = computed(() => timelineStore.current?.mastodonBookmarks);
const discoveryTimeline = computed(() =>
  isBlueskyDiscoveryChannel(timelineStore.current?.channel) ? timelineStore.current?.bluesky : undefined,
);
const hasTimelineItems = computed(
  () => !!(timelineStore.current?.posts.length || timelineStore.current?.notifications.length),
);
const missingSetting = computed(() => {
  if (!store.users.length) return "設定でアカウントを追加してください";
  if (!timelineStore.current?.channel) return "設定で表示するタイムラインを選択してください";
  if (!timelineStore.currentUser || !timelineStore.currentInstance)
    return "設定でタイムラインのアカウントを確認してください";
  return timelineSettingError(timelineStore.current);
});
const timelineLoading = computed(
  () =>
    !missingSetting.value &&
    !hasTimelineItems.value &&
    !blueskyReconnectUser.value &&
    !bookmarkTimeline.value?.loaded &&
    !discoveryTimeline.value?.discoveryLoaded &&
    !timelineStore.current?.initialLoadState,
);
const timelineEmptyMessage = computed(() => {
  const active = timelineStore.current;
  if (!active || hasTimelineItems.value || blueskyReconnectUser.value) return;

  if (active.channel === "mastodon:bookmarks") {
    const bookmarks = bookmarkTimeline.value;
    if (bookmarks?.loaded && !bookmarks.loading && !bookmarks.error && !bookmarks.nextCursor) {
      return "ブックマークはありません";
    }
    return;
  }
  if (isBlueskyDiscoveryChannel(active.channel)) {
    const discovery = discoveryTimeline.value;
    if (discovery?.discoveryLoaded && !discovery.discoveryError && !discovery.cursor) {
      return "表示できる投稿はありません";
    }
    return;
  }
  if (active.initialLoadState !== "ready" || active.bluesky?.cursor) return;
  return timelineStore.isCurrentNotificationTimeline ? "通知はありません" : "表示できる投稿はありません";
});
const addBlueskyFeed = async (feed: BlueskyFeedEntry) => {
  const userId = timelineStore.currentUser?.id;
  const origin = currentView.value;
  if (!userId) return;
  const id = await blueskyStore.saveDiscoveryTimeline(userId, { feed });
  if (origin !== currentView.value) return;
  try {
    await timelineStore.changeActiveTimeline(store.timelines.findIndex((timeline) => timeline.id === id));
  } catch {
    store.errors.push({ message: "フィードは追加されました。切り替えに失敗したため、一覧から選択してください" });
  }
  await closeViews();
};
const canScrollToTop = computed(() => scrollState.value.canScrollToTop);
const pendingNewPostsCount = computed(() => timelineStore.pendingNewPostsCount);
const hasPendingNewPosts = computed(() => pendingNewPostsCount.value > 0);
const emojis = computed(() => platformData.value.emojis);
const ads = computed(() => platformData.value.ads);
const timelineStyle = computed(() => ({
  opacity: hazeOpacity.value,
  ...(store.settings.font.family ? { fontFamily: store.settings.font.family } : {}),
}));

/**
 * Build the currently selected timeline target for post-window actions.
 */
const currentPostTargetPayload = () => ({
  timelineId: timelineStore.current?.id,
  userId: timelineStore.currentUser?.id,
});

type PostDeleteTarget =
  | {
      platform: "misskey";
      userId: string;
      postId: string;
    }
  | {
      platform: "mastodon";
      userId: string;
      postId: string;
      targetId: string;
      isReblog: boolean;
    }
  | {
      platform: "bluesky";
      userId: string;
      feedItemId: string;
      uri: string;
      isRepost: boolean;
    };

type TimelinePostIdSource = MisskeyNoteType | MastodonTootType | AppBskyFeedDefs.FeedViewPost;

/**
 * Resolve a stable post id across platforms.
 */
const resolvePostId = (post: TimelinePostIdSource) => {
  if ("post" in post && post.post?.uri) return resolveBlueskyFeedItemId(post);
  if ("id" in post && post.id) return post.id;
  return "";
};

/**
 * Resolve post creation time across platforms.
 */
const resolvePostCreatedAt = (post: TimelinePostIdSource) => {
  if ("createdAt" in post && typeof post.createdAt === "string") return post.createdAt;
  if ("created_at" in post && typeof post.created_at === "string") return post.created_at;
  if ("post" in post && post.post) {
    if (typeof post.post.indexedAt === "string") return post.post.indexedAt;
    const record = post.post.record as { createdAt?: string } | undefined;
    if (record?.createdAt) return record.createdAt;
  }
  return "";
};

const postIndexMap = computed(() => {
  const posts = (timelineStore.current?.posts ?? []) as TimelinePostIdSource[];
  return new Map(posts.map((post, index) => [resolvePostId(post), index]));
});

const postIdsKey = computed(() => {
  const posts = (timelineStore.current?.posts ?? []) as TimelinePostIdSource[];
  return posts.map((post) => resolvePostId(post)).join("|");
});

const lastReadIndex = computed(() => {
  const lastReadId = timelineStore.current?.lastReadId;
  if (!lastReadId) return -1;
  const index = postIndexMap.value.get(lastReadId);
  return index ?? -1;
});

/**
 * Check if a post is the current latest read marker.
 */
const isLatestReadPost = (post: TimelinePostIdSource) => {
  const postId = resolvePostId(post);
  if (!postId) return false;
  return postId === timelineStore.current?.lastReadId;
};

/**
 * Resolve CSS classes that express read state on a post.
 */
const readPostClasses = (post: TimelinePostIdSource) => {
  const isLatestRead = isLatestReadPost(post);

  return {
    "is-read": isLatestRead,
    "is-latest-read": isLatestRead,
  };
};

/**
 * Resolve CSS classes that express read state on a notification.
 */
const notificationReadClasses = (notification: DotENotification) => {
  const isUnread = timelineStore.isCurrentNotificationUnread(notification);

  return {
    "is-unread-notification": isUnread,
  };
};

const deleteDialogVisible = ref(false);
const postDeleteTarget = ref<PostDeleteTarget | null>(null);
const isDeletingPost = ref(false);

/**
 * Check if this Misskey note belongs to the active account.
 */
const canDeleteMisskeyPost = (post: MisskeyNoteType) =>
  ownsMisskeyNote(timelineStore.currentUser, timelineStore.currentInstance, post);

/**
 * Check if this Mastodon timeline item belongs to the active account.
 */
const canDeleteMastodonPost = (post: MastodonTootType) => {
  const currentUser = timelineStore.currentUser;
  const accountName = post.account.acct || post.account.username;
  return (
    timelineStore.currentInstance?.type === "mastodon" &&
    Boolean(currentUser?.name) &&
    accountName === currentUser?.name
  );
};

/**
 * Check if this Bluesky feed item represents my post or my repost activity.
 */
const canDeleteBlueskyPost = (post: AppBskyFeedDefs.FeedViewPost) => {
  const currentDid = timelineStore.currentUser?.blueskySession?.did;
  if (!currentDid || timelineStore.currentInstance?.type !== "bluesky") return false;

  const repostReason = extractRepostReason(post);
  if (repostReason) {
    return repostReason.by.did === currentDid && Boolean(repostReason.uri);
  }

  return post.post.author.did === currentDid;
};

/**
 * Open the post delete confirmation dialog.
 */
const openPostDeleteDialog = (target: PostDeleteTarget) => {
  postDeleteTarget.value = target;
  deleteDialogVisible.value = true;
};

/**
 * Cancel pending post deletion.
 */
const cancelPostDelete = () => {
  if (isDeletingPost.value) return;
  deleteDialogVisible.value = false;
  postDeleteTarget.value = null;
};

/**
 * Request deletion for a Misskey note.
 */
const onMisskeyDeleteRequest = (post: MisskeyNoteType) => {
  const userId = timelineStore.currentUser?.id;
  if (!userId || !canDeleteMisskeyPost(post)) return;
  openPostDeleteDialog({
    platform: "misskey",
    userId,
    postId: post.id,
  });
};

/**
 * Request deletion for a Mastodon status or boost wrapper.
 */
const onMastodonDeleteRequest = (payload: { postId: string; targetId: string; isReblog: boolean }) => {
  const userId = timelineStore.currentUser?.id;
  if (!userId) return;
  openPostDeleteDialog({
    platform: "mastodon",
    userId,
    ...payload,
  });
};

/**
 * Request deletion for a Bluesky post or repost activity.
 */
const onBlueskyDeleteRequest = (payload: { feedItemId: string; uri: string; isRepost: boolean }) => {
  const userId = timelineStore.currentUser?.id;
  if (!userId) return;
  openPostDeleteDialog({
    platform: "bluesky",
    userId,
    ...payload,
  });
};

/**
 * Delete the selected post after confirmation.
 */
const confirmPostDelete = async () => {
  const target = postDeleteTarget.value;
  if (!target || isDeletingPost.value) return;

  isDeletingPost.value = true;
  try {
    const succeeded =
      target.platform === "misskey"
        ? await misskeyStore.deleteNote({ postId: target.postId, userId: target.userId })
        : target.platform === "mastodon"
          ? await mastodonStore.deleteStatus({
              postId: target.postId,
              targetId: target.targetId,
              userId: target.userId,
              isReblog: target.isReblog,
            })
          : await blueskyStore.deletePost({
              uri: target.uri,
              feedItemId: target.feedItemId,
              userId: target.userId,
              isRepost: target.isRepost,
            });

    if (succeeded) {
      deleteDialogVisible.value = false;
      postDeleteTarget.value = null;
    }
  } finally {
    isDeletingPost.value = false;
  }
};

const postObserver = ref<IntersectionObserver | null>(null);
const observedPostIds = new Set<string>();

/**
 * Reset post observer state (e.g. when switching timelines).
 */
const resetPostObserver = () => {
  postObserver.value?.disconnect();
  postObserver.value = null;
  observedPostIds.clear();
};

/**
 * Observe visible posts to update last read id.
 */
const observePosts = () => {
  if (!timelineContainer.value) return;
  if (!postObserver.value) {
    postObserver.value = new IntersectionObserver(
      (entries) => {
        const visibleIndices: number[] = [];
        for (const entry of entries) {
          if (!entry.isIntersecting || entry.intersectionRatio < READ_INTERSECTION_RATIO) continue;
          const targetEl = entry.target as HTMLElement;
          const postId = targetEl.dataset?.postId;
          if (!postId) continue;
          const index = postIndexMap.value.get(postId);
          if (typeof index === "number") {
            visibleIndices.push(index);
          }
        }

        if (visibleIndices.length === 0) return;
        const newestVisibleIndex = Math.min(...visibleIndices);
        const currentReadIndex = lastReadIndex.value;
        if (currentReadIndex === -1 || newestVisibleIndex < currentReadIndex) {
          const posts = (timelineStore.current?.posts ?? []) as TimelinePostIdSource[];
          const target = posts[newestVisibleIndex];
          const targetId = target ? resolvePostId(target) : "";
          const targetCreatedAt = target ? resolvePostCreatedAt(target) : "";
          if (targetId) {
            timelineStore.setLastReadId(targetId, targetCreatedAt);
          }
        }
      },
      { root: timelineContainer.value, threshold: 0.3 },
    );
  }

  timelineContainer.value.querySelectorAll<HTMLElement>("[data-post-id]").forEach((element) => {
    const postId = element.dataset?.postId;
    if (!postId || observedPostIds.has(postId)) return;
    observedPostIds.add(postId);
    postObserver.value?.observe(element);
  });
};

const state = reactive({
  isAdding: false,
  isEmpty: false,
});

const onScroll = () => {
  if (currentView.value) return;
  const previous = scrollPosition.value;
  scrollPosition.value = timelineContainer.value?.scrollTop || 0;
  if (
    previous > 0 &&
    scrollPosition.value <= 0 &&
    timelineStore.isReadmoreLocked &&
    timelineStore.currentInstance?.type === "bluesky"
  ) {
    timelineStore.applyPendingNewPosts();
    void timelineStore.fetchInitialPosts();
  }
};

const scrollToTop = () => {
  timelineContainer.value?.scrollTo({
    top: 0,
    behavior: "smooth",
  });
};

/**
 * Apply queued new posts while readmore is active.
 */
const applyPendingNewPosts = () => {
  timelineStore.applyPendingNewPosts();
};

timelineStore.$onAction((action) => {
  if (action.name === "addNewPost") {
    nextTick(() => {
      if (store.$state.settings.mode === "haze") {
        timelineContainer.value?.scrollTo({
          top: 0,
          behavior: "smooth",
        });
      }
    });
  }
});

onMounted(() => {
  ipcSend("init-shortcuts");
});

watch(
  () => [timelineStore.currentIndex, postIdsKey.value, Boolean(currentView.value)] as const,
  async ([nextIndex, , viewOpen], prevValue) => {
    const prevIndex = prevValue?.[0];
    if (viewOpen || (prevIndex !== undefined && nextIndex !== prevIndex)) {
      resetPostObserver();
    }
    if (viewOpen) return;
    await nextTick();
    if (!currentView.value) observePosts();
  },
  { immediate: true },
);

watch(
  [
    () => timelineStore.current?.id,
    () => timelineStore.currentUser?.id,
    () => timelineStore.currentUser?.token,
    () => timelineStore.currentUser?.blueskySession?.did,
    () => timelineStore.currentInstance?.id,
    () => timelineStore.currentInstance?.type,
    () => timelineStore.currentInstance?.url,
  ],
  () => {
    mastodonReport.value = undefined;
    void closeViews();
  },
  { flush: "sync" },
);
watch(isHazeMode, (haze) => {
  if (haze) {
    mastodonReport.value = undefined;
    void closeViews(true);
  }
});

useNotificationReadSync(() => !currentView.value);

onBeforeUnmount(() => {
  resetPostObserver();
});
</script>

<template>
  <div class="page-container" :class="{ haze: isHazeMode }" :style="timelineStyle">
    <TimelineHeader
      v-show="!isHazeMode && !isThread"
      class="header"
      @open-discovery="openView"
      @select-timeline="closeViews()"
    />
    <div class="publication-notice" v-if="publishedNotice && !isHazeMode && !isThread">
      <span class="publication-icon" aria-hidden="true">✓</span>
      <div class="publication-status" role="status">
        {{ publishedNotice.reflecting ? "投稿済み・反映待ち" : "投稿しました" }}
      </div>
      <button
        v-if="publishedNotice.reflecting"
        class="nn-button size-small publication-action"
        type="button"
        :disabled="publishedNotice.checking"
        @click="publishedPostStore.refresh"
      >
        {{ publishedNotice.checking ? "確認中…" : "更新" }}
      </button>
      <button
        v-if="publishedNotice.post.url"
        class="nn-button size-small publication-action"
        type="button"
        @click="openPublishedPost"
      >
        投稿を表示
      </button>
      <button
        class="nn-button size-small publication-action publication-dismiss"
        type="button"
        aria-label="投稿結果を閉じる"
        @click="publishedPostStore.dismiss(publishedNotice.post.context.userId)"
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
    <div class="dote-timeline-container" v-if="(store.errors.length || blueskyReconnectUser) && !isThread">
      <div class="dote-post-list">
        <ErrorPost
          v-if="blueskyReconnectUser"
          class="post-item"
          :error="{
            message: blueskyStore.reconnectFailed(blueskyReconnectUser.id)
              ? 'Blueskyに再接続できませんでした。再度お試しください。'
              : 'Blueskyアカウントの再接続が必要です',
          }"
        >
          <template #actions>
            <button
              class="nn-button size-small action"
              type="button"
              :disabled="Boolean(blueskyStore.reconnectingUserId)"
              @click="reconnectBlueskyTimeline(blueskyReconnectUser.id)"
            >
              {{ blueskyStore.reconnectingUserId === blueskyReconnectUser.id ? "認証中…" : "再接続" }}
            </button>
          </template>
        </ErrorPost>
        <ErrorPost class="post-item" v-for="(error, index) in store.errors" :error="{ ...error, index }" />
      </div>
    </div>
    <div
      class="timeline-container"
      ref="timelineContainer"
      v-show="!currentView"
      tabindex="-1"
      @scroll="onScroll"
      :class="{
        'is-adding': state.isAdding,
        'is-empty': timelineEmptyMessage,
      }"
    >
      <PostList v-if="timelineStore.current?.posts?.length || timelineStore.current?.notifications.length">
        <button v-if="hasPendingNewPosts" class="pending-posts-button nn-button" @click="applyPendingNewPosts">
          読み込む
          <span class="pending-count">({{ pendingNewPostsCount }}件)</span>
        </button>
        <MisskeyNote
          v-if="
            timelineStore.currentInstance?.type === 'misskey' &&
            timelineStore.current.channel !== 'misskey:notifications'
          "
          v-for="post in timelineStore.current.posts"
          :class="['post-item', readPostClasses(post)]"
          :data-post-id="resolvePostId(post)"
          :post="post as MisskeyNoteType"
          :emojis="emojis"
          :currentUserId="timelineStore.currentUser?.id"
          :currentInstanceUrl="timelineStore.currentInstance?.url"
          :hideCw="store.settings.misskey.hideCw"
          :showReactions="store.settings.misskey.showReactions"
          :lineStyle="store.settings.postStyle"
          :reactionUnconfirmed="
            timelineStore.currentUser &&
            misskeyStore.isReactionUnconfirmed(
              timelineStore.currentUser.id,
              resolveMisskeyNote(post as MisskeyNoteType).id,
            )
          "
          :canDelete="canDeleteMisskeyPost(post as MisskeyNoteType)"
          theme="default"
          :key="post.id"
          @reaction="onMisskeyReaction"
          @newReaction="onMisskeyNewReaction"
          @refreshPost="onMisskeyRefreshPost"
          @repost="onMisskeyRepost"
          @reply="onMisskeyReply"
          @requestDelete="onMisskeyDeleteRequest"
        />
        <MisskeyNotification
          v-if="timelineStore.current.channel === 'misskey:notifications'"
          :class="['post-item', notificationReadClasses(notification as DotENotification)]"
          v-for="notification in timelineStore.current.notifications as MisskeyEntities.Notification[]"
          :data-notification-id="resolveNotificationId(notification)"
          :notification="notification"
          :emojis="emojis"
          :currentInstanceUrl="timelineStore.currentInstance?.url"
          :hideCw="store.settings.misskey.hideCw"
          :showReactions="store.settings.misskey.showReactions"
          :lineStyle="store.settings.postStyle"
          :key="notification.id"
        />
        <MastodonToot
          v-if="
            timelineStore.currentInstance?.type === 'mastodon' &&
            timelineStore.current.channel !== 'mastodon:notifications'
          "
          v-for="toot in timelineStore.current?.posts"
          :data-post-id="resolvePostId(toot)"
          :key="toot.id"
          :class="['post-item', readPostClasses(toot)]"
          :post="toot as MastodonTootType"
          :instanceUrl="timelineStore.currentInstance?.url"
          :lineStyle="store.settings.postStyle"
          :canDelete="canDeleteMastodonPost(toot as MastodonTootType)"
          @refreshPost="mastodonStore.updatePost"
          @boost="onMastodonBoost"
          @reply="onMastodonReply"
          @requestDelete="onMastodonDeleteRequest"
        />
        <MastodonNotification
          v-if="timelineStore.current.channel === 'mastodon:notifications'"
          v-for="notification in timelineStore.current?.notifications as MastodonNotificationType[]"
          :key="notification.id"
          :class="['post-item', notificationReadClasses(notification as DotENotification)]"
          :data-notification-id="resolveNotificationId(notification)"
          :type="notification.type"
          :by="notification.account"
          :post="notification.status"
          :lineStyle="store.settings.postStyle"
        />
        <BlueskyNotification
          v-if="timelineStore.current.channel === 'bluesky:notifications'"
          v-for="notification in timelineStore.current.notifications as BlueskyNotificationType[]"
          :key="resolveBlueskyNotificationId(notification)"
          :class="['post-item', notificationReadClasses(notification as DotENotification)]"
          :data-notification-id="resolveNotificationId(notification)"
          :notification="notification"
          :lineStyle="store.settings.postStyle"
          :currentInstanceUrl="timelineStore.currentInstance?.url"
          :repostPending="
            blueskyStore.isRepostPending({ userId: timelineStore.current.userId, postUri: notification.uri })
          "
          :repostUri="blueskyStore.repostUriFor({ userId: timelineStore.current.userId, postUri: notification.uri })"
          @reply="onBlueskyReply"
          @repost="onBlueskyRepost"
          @quote="onBlueskyQuote"
          @deleteRepost="onBlueskyDeleteRepost"
        />
        <BlueskyPost
          v-if="
            timelineStore.currentInstance?.type === 'bluesky' &&
            timelineStore.current.channel !== 'bluesky:notifications'
          "
          v-for="post in timelineStore.current.posts as AppBskyFeedDefs.FeedViewPost[]"
          :data-post-id="resolvePostId(post)"
          :key="resolvePostId(post)"
          :class="['post-item', readPostClasses(post)]"
          :post="post"
          :lineStyle="store.settings.postStyle"
          :currentInstanceUrl="timelineStore.currentInstance?.url"
          :canDelete="canDeleteBlueskyPost(post)"
          :repostPending="
            blueskyStore.isRepostPending({ userId: timelineStore.current.userId, postUri: post.post.uri })
          "
          @reply="onBlueskyReply"
          @repost="onBlueskyRepost"
          @quote="onBlueskyQuote"
          @deleteRepost="onBlueskyDeleteRepost"
          @like="blueskyStore.like"
          @deleteLike="blueskyStore.deleteLike"
          @requestDelete="onBlueskyDeleteRequest"
        />
      </PostList>
      <MisskeyAdCarousel v-if="ads.length" :items="ads" />
      <div v-if="missingSetting" role="status">
        <p>{{ missingSetting }}</p>
        <button class="nn-button size-small" type="button" @click="router.push({ name: 'MainSettings' })">
          設定を開く
        </button>
      </div>
      <DoteKiraKiraLoading v-else-if="timelineLoading" class="timeline-loading" />
      <MastodonFeedback v-if="bookmarkTimeline?.error" :error="bookmarkTimeline.error" action="ブックマークを取得">
        <button
          v-if="!bookmarkTimeline.nextCursor"
          class="nn-button size-xsmall"
          type="button"
          @click="mastodonStore.fetchBookmarks()"
        >
          再試行
        </button>
      </MastodonFeedback>
      <p v-if="!blueskyReconnectUser && discoveryTimeline?.discoveryError" class="discovery-status" role="status">
        {{ discoveryTimeline.discoveryError }}
      </p>
      <TimelineEmptyState v-if="timelineEmptyMessage" :message="timelineEmptyMessage" />
      <ReadMore v-if="!blueskyReconnectUser && !isHazeMode" />
    </div>
    <ScrollToTop v-if="!currentView" :visible="canScrollToTop" @scrollToTop="scrollToTop" />
    <template v-for="frame in frames" :key="frame.key">
      <PostThreadView
        v-if="frame.destination.kind === 'thread'"
        v-show="frame === currentView"
        :target="frame.destination.target"
        :back-label="frame.backLabel"
        @back="backFromView"
      />
      <section
        v-else-if="frame.destination.kind === 'addFeed' && timelineStore.currentUser"
        v-show="frame === currentView"
        class="feed-picker"
        aria-label="フィードを追加"
        @keydown.esc.stop="backFromView"
      >
        <BlueskyViewHeader title="フィードを追加" :back-label="frame.backLabel" @back="backFromView" />
        <div class="picker-content" data-view-scroll>
          <BlueskyFeedPicker :user-id="timelineStore.currentUser.id" :save="addBlueskyFeed" />
        </div>
      </section>
      <BlueskyPostListView
        v-else-if="
          (frame.destination.kind === 'author' ||
            frame.destination.kind === 'blueskyProfile' ||
            frame.destination.kind === 'search') &&
          timelineStore.currentUser
        "
        v-show="frame === currentView"
        :destination="frame.destination"
        :back-label="frame.backLabel"
        :user-id="timelineStore.currentUser.id"
        :instance-url="timelineStore.currentInstance?.url"
        :can-delete="canDeleteBlueskyPost"
        @back="backFromView"
        @reply="onBlueskyReply"
        @repost="onBlueskyRepost"
        @quote="onBlueskyQuote"
        @delete-repost="onBlueskyDeleteRepost"
        @request-delete="onBlueskyDeleteRequest"
      />
      <MastodonSearchView
        v-else-if="frame.destination.kind === 'mastodonSearch' && mastodonUserId && timelineStore.currentInstance"
        v-show="frame === currentView"
        :back-label="frame.backLabel"
        :user-id="mastodonUserId"
        :instance-url="timelineStore.currentInstance.url"
        @back="backFromView"
        @reply="onMastodonReply"
        @boost="onMastodonBoost"
      />
      <MastodonProfileView
        v-else-if="frame.destination.kind === 'mastodonProfile' && mastodonUserId && timelineStore.currentInstance"
        v-show="frame === currentView"
        :initial-account="frame.destination.account"
        :back-label="frame.backLabel"
        :user-id="mastodonUserId"
        :instance-url="timelineStore.currentInstance.url"
        @back="backFromView"
        @reply="onMastodonReply"
        @boost="onMastodonBoost"
      />
    </template>
    <MastodonReportDialog
      v-if="mastodonReport && mastodonUserId && timelineStore.currentInstance"
      :target="mastodonReport"
      :user-id="mastodonUserId"
      :instance-url="timelineStore.currentInstance.url"
      @closed="mastodonReport = undefined"
    />
    <ElDialog
      v-model="deleteDialogVisible"
      class="post-delete-dialog"
      title="発言を削除しますか？"
      width="320px"
      top="8vh"
      append-to-body
      destroy-on-close
      :close-on-click-modal="false"
      :close-on-press-escape="!isDeletingPost"
      :show-close="!isDeletingPost"
    >
      <template #footer>
        <div class="post-delete-dialog-actions">
          <button class="nn-button size-small" type="button" :disabled="isDeletingPost" @click="cancelPostDelete">
            やっぱりやめる
          </button>
          <button
            class="nn-button size-small type-warning"
            type="button"
            :disabled="isDeletingPost"
            @click="confirmPostDelete"
          >
            {{ isDeletingPost ? "削除中" : "削除する" }}
          </button>
        </div>
      </template>
    </ElDialog>
  </div>
</template>

<style lang="scss">
body::-webkit-scrollbar {
  display: none;
}
</style>
<style lang="scss" scoped>
.header {
  position: relative;
  z-index: 2;
}
.page-container {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;

  &.haze {
    pointer-events: none;
  }
}
.publication-notice {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin: 4px 8px 2px;
  padding: 6px 8px;
  color: var(--color-text-body);
  font-size: var(--font-size-12);
  background: color-mix(in srgb, var(--dote-color-success) 12%, var(--dote-background-color));
  border: 1px solid color-mix(in srgb, var(--dote-color-success) 30%, var(--dote-border-color));
  border-radius: 6px;
}
.publication-icon {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  color: var(--dote-background-color);
  font-weight: bold;
  background: var(--dote-color-success);
  border-radius: 50%;
}
.publication-status {
  flex: 1;
}
.publication-action {
  color: inherit;
  background: var(--dote-color-white-t1);
  border-radius: 4px;
}
.publication-dismiss {
  width: 24px;
  min-width: 24px;
  padding: 0;
}
.timeline-container {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  overflow-x: hidden;
  overflow-y: auto;
  scroll-behavior: smooth;
  &.is-empty {
    display: flex;
    flex-direction: column;
  }

  &.is-adding {
    overflow-y: hidden;
  }
  > .dote-post {
    &:first-of-type {
      background: none;
    }
  }
}
.dote-post-list {
  padding-top: 4px;
}

.feed-picker {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  background: var(--dote-background-color);
}

.picker-content {
  overflow: hidden auto;
}

.discovery-status {
  padding: 8px;
  color: var(--color-text-caption);
  font-size: var(--font-size-12);
}

.pending-posts-button {
  justify-content: center;
  width: calc(100% - 16px);
  margin: 4px 8px 8px;
  font-size: var(--font-size-14);
}

.pending-count {
  margin-left: 4px;
  opacity: 0.7;
}

.post-delete-dialog-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>
