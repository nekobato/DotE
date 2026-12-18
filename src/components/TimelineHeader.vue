<script setup lang="ts">
import router from "@/router";
import { useTimelineStore } from "@/store/timeline";
import { useNotificationUnreadStore } from "@/store/notificationUnread";
import { ipcSend } from "@/utils/ipc";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Icon } from "@iconify/vue";
import { ElTooltip } from "element-plus";
import { storeToRefs } from "pinia";
import { useUsersStore } from "@/store/users";
import { useInstanceStore } from "@/store/instance";
import { onClickOutside } from "@vueuse/core";
import ChannelIcon from "./ChannelIcon.vue";
import NotificationBadge from "./NotificationBadge.vue";
import { useStore } from "@/store";
import { mastodonChannelsMap } from "@/utils/mastodon";
import { misskeyChannelsMap } from "@/utils/misskey";
import { blueskyChannelsMap, blueskyDiscoveryLabel } from "@/utils/bluesky";
import type { BlueskyDiscoveryDestination } from "@/types/bluesky-discovery";
import type { MastodonDiscoveryDestination } from "@/types/mastodon-discovery";
import { resolvePlatformIconUrl } from "@/utils/platformIcon";
import { isNotificationChannel } from "@/utils/notifications";
import { webSocketState } from "@/utils/misskeyStream";
import {
  useMisskeyTimelineConnectionStore,
  type MisskeyTimelineWebSocketState,
} from "@/store/misskeyTimelineConnection";
import type {
  BlueskyChannelName,
  ChannelName,
  InstanceStore,
  MastodonChannelName,
  MisskeyChannelName,
  User,
} from "@shared/types/store";

const store = useStore();
const timelineStore = useTimelineStore();
const notificationUnreadStore = useNotificationUnreadStore();
const usersStore = useUsersStore();
const instanceStore = useInstanceStore();
const misskeyTimelineConnectionStore = useMisskeyTimelineConnectionStore();
const { connectionType, webSocketStatus, nextPollingAt } = storeToRefs(misskeyTimelineConnectionStore);

const webSocketStatusViewMap: Record<
  MisskeyTimelineWebSocketState,
  {
    className: string;
    icon: string;
    title: string;
  }
> = {
  [webSocketState.CONNECTING]: {
    className: "is-connecting",
    icon: "mingcute:heartbeat-line",
    title: "WebSocket 接続確認中",
  },
  [webSocketState.OPEN]: {
    className: "is-open",
    icon: "mingcute:heartbeat-line",
    title: "WebSocket 接続中",
  },
  [webSocketState.CLOSING]: {
    className: "is-closing",
    icon: "mingcute:heartbeat-line",
    title: "WebSocket 切断中",
  },
  [webSocketState.CLOSED]: {
    className: "is-closed",
    icon: "mingcute:heartbeat-line",
    title: "WebSocket 未接続",
  },
};

const isDetailVisible = ref(false);
const detailRef = ref(null);
const toggleButtonRef = ref<HTMLButtonElement | null>(null);
const emit = defineEmits<{
  openDiscovery: [
    destination: BlueskyDiscoveryDestination | Extract<MastodonDiscoveryDestination, { kind: "mastodonSearch" }>,
    trigger: HTMLButtonElement | null,
  ];
  selectTimeline: [];
}>();

type TimelineImages = {
  app: string;
  instance?: string;
  account?: string;
  channel?: ChannelName;
};

/**
 * Build the image set shown in the timeline selector.
 */
const toTimelineImages = (instance?: InstanceStore, user?: User, channel?: ChannelName): TimelineImages => {
  return {
    app: instance ? resolvePlatformIconUrl(instance.type) : "",
    instance: instance?.iconUrl,
    account: user?.avatarUrl,
    channel,
  };
};

/**
 * Remove a URL scheme before rendering an instance label.
 */
const stripUrlProtocol = (url: string): string => {
  return url.replace(/^https?:\/\//, "");
};

/**
 * Resolve the short account suffix shown in the timeline list.
 */
const getInstanceDisplayHost = (instance?: InstanceStore): string => {
  if (!instance) return "";
  if (instance.type === "bluesky") return "bluesky";
  return stripUrlProtocol(instance.url);
};

/**
 * Hide broken image placeholders while preserving their reserved layout slot.
 */
const hideTimelineImage = (event: Event) => {
  if (event.currentTarget instanceof HTMLImageElement) {
    event.currentTarget.style.visibility = "hidden";
  }
};

/**
 * Restore image visibility after a successful load.
 */
const showTimelineImage = (event: Event) => {
  if (event.currentTarget instanceof HTMLImageElement) {
    event.currentTarget.style.visibility = "visible";
  }
};

/**
 * Resolve a human-readable channel label.
 */
const getChannelLabel = (channel: MisskeyChannelName | MastodonChannelName | BlueskyChannelName) => {
  const allChannelNameMap = { ...mastodonChannelsMap, ...misskeyChannelsMap, ...blueskyChannelsMap };

  return allChannelNameMap[channel] || channel;
};

onClickOutside(
  detailRef,
  () => {
    isDetailVisible.value = false;
  },
  {
    ignore: [toggleButtonRef],
  },
);

const currentTimelineImages = computed(() => {
  return toTimelineImages(timelineStore.currentInstance, timelineStore.currentUser, timelineStore.current?.channel);
});
const currentLabel = computed(() => {
  const timeline = timelineStore.current;
  return timeline && (blueskyDiscoveryLabel(timeline) ?? getChannelLabel(timeline.channel));
});
const isBluesky = computed(() => timelineStore.currentInstance?.type === "bluesky");
const isMastodon = computed(() => timelineStore.currentInstance?.type === "mastodon");

const timelineWithImages = computed(() => {
  const badgeRows = new Map<string, (typeof store.timelines)[number]>();
  for (const timeline of store.timelines) {
    const row = badgeRows.get(timeline.userId);
    if (!row || (!isNotificationChannel(row.channel) && isNotificationChannel(timeline.channel))) {
      badgeRows.set(timeline.userId, timeline);
    }
  }
  return store.$state.timelines.map((timeline) => {
    const instance = instanceStore.findInstanceByUserId(timeline.userId);
    const user = usersStore.findUser(timeline.userId);
    return {
      ...timeline,
      accountName: user?.name ?? "",
      accountHost: getInstanceDisplayHost(instance),
      channelLabel: blueskyDiscoveryLabel(timeline) ?? getChannelLabel(timeline.channel),
      images: toTimelineImages(instance, user, timeline.channel),
      unreadCount:
        badgeRows.get(timeline.userId)?.id === timeline.id
          ? (notificationUnreadStore.getUnreadCount(timeline.userId) ?? 0)
          : 0,
    };
  });
});

const currentNotificationUnreadCount = computed(() => timelineStore.currentNotificationUnreadCount);
const displayedNotificationUnreadCount = computed(
  () => notificationUnreadStore.getUnreadCount(timelineStore.current?.userId) ?? currentNotificationUnreadCount.value,
);
const showNotificationDot = computed(
  () => !timelineStore.isCurrentNotificationTimeline && notificationUnreadStore.hasUnread,
);

const currentEmojis = computed(() => {
  if (timelineStore.currentInstance?.type !== "misskey") return [];
  return timelineStore.currentInstance.misskey?.emojis || [];
});

const now = ref(Date.now());
const nextUpdateAt = ref<number | null>(null);
let countdownTimer: number | undefined;

const isCurrentMisskeyTimeline = computed(() => timelineStore.currentInstance?.type === "misskey");
const shouldShowMisskeyWebSocketStatus = computed(
  () => isCurrentMisskeyTimeline.value && connectionType.value === "websocket",
);
const shouldShowMisskeyPollingCountdown = computed(
  () => isCurrentMisskeyTimeline.value && connectionType.value === "polling" && nextPollingAt.value !== null,
);
const shouldShowLocalUpdateCountdown = computed(() => {
  const type = timelineStore.currentInstance?.type;
  const channel = timelineStore.current?.channel;
  const interval = timelineStore.current?.updateInterval ?? 0;
  if (!interval || channel === "bluesky:search") return false;
  if (type === "misskey") return false;
  if (type === "bluesky") return true;
  if (type === "mastodon" && channel !== "mastodon:notifications" && channel !== "mastodon:bookmarks") return true;
  return false;
});

const syncCountdown = () => {
  if (!shouldShowLocalUpdateCountdown.value || !timelineStore.current?.updateInterval) {
    nextUpdateAt.value = null;
    return;
  }

  nextUpdateAt.value = Date.now() + timelineStore.current.updateInterval;
};

const tickCountdown = () => {
  now.value = Date.now();
  const interval = timelineStore.current?.updateInterval ?? 0;
  if (!shouldShowLocalUpdateCountdown.value || !interval || nextUpdateAt.value === null) {
    return;
  }

  while (nextUpdateAt.value <= now.value) {
    nextUpdateAt.value += interval;
  }
};

const countdownTargetAt = computed(() => {
  if (shouldShowMisskeyPollingCountdown.value) return nextPollingAt.value;
  if (shouldShowLocalUpdateCountdown.value) return nextUpdateAt.value;
  return null;
});

const updateCountdownLabel = computed(() => {
  const targetAt = countdownTargetAt.value;
  if (targetAt === null) return "";

  const remainingSeconds = Math.max(0, Math.ceil((targetAt - now.value) / 1000));
  return `${remainingSeconds}`;
});

const webSocketStatusView = computed(
  () => webSocketStatusViewMap[webSocketStatus.value] ?? webSocketStatusViewMap[webSocketState.CLOSED],
);

/** Toggle the timeline picker and refresh the counts when opening it. */
const toggleMenu = () => {
  isDetailVisible.value = !isDetailVisible.value;
  if (isDetailVisible.value) void notificationUnreadStore.refresh();
};

const openDiscovery = (kind: "search" | "addFeed" | "mastodonSearch") => {
  isDetailVisible.value = false;
  emit("openDiscovery", { kind }, toggleButtonRef.value);
};

const closeMenuFromKeyboard = (event: KeyboardEvent) => {
  if (!isDetailVisible.value) return;
  event.stopPropagation();
  isDetailVisible.value = false;
  toggleButtonRef.value?.focus();
};

const haze = () => {
  toggleMenu();
  ipcSend("set-mode", { mode: "haze" });
};

/**
 * Build the current posting target for the post window.
 */
const currentPostTargetPayload = () => ({
  timelineId: timelineStore.current?.id,
  userId: timelineStore.currentUser?.id,
});

const post = () => {
  toggleMenu();
  ipcSend("post:create", {
    emojis: currentEmojis.value,
    ...currentPostTargetPayload(),
  });
};

const reload = () => {
  toggleMenu();
  ipcSend("main:reload");
};

const settings = () => {
  toggleMenu();
  router.push("/main/settings");
};

type HeaderActionButton = {
  className: string;
  icon: string;
  title: string;
  onClick: () => void | Promise<void>;
};

const baseHeaderActionButtons: HeaderActionButton[] = [
  {
    className: "haze",
    icon: "mingcute:ghost-line",
    title: "ウィンドウ透過モード",
    onClick: haze,
  },
  {
    className: "post",
    icon: "mingcute:pencil-line",
    title: "投稿",
    onClick: post,
  },
  {
    className: "refresh",
    icon: "mingcute:refresh-1-line",
    title: "リロード",
    onClick: reload,
  },
  {
    className: "settings",
    icon: "mingcute:settings-3-line",
    title: "設定",
    onClick: settings,
  },
];

/**
 * Mark the active notification timeline as read.
 */
const markNotificationsAsRead = async () => {
  await timelineStore.markCurrentNotificationsAsRead();
  toggleMenu();
};

const headerActionButtons = computed<HeaderActionButton[]>(() => {
  const notificationActions =
    timelineStore.isCurrentNotificationTimeline && currentNotificationUnreadCount.value > 0
      ? [
          {
            className: "mark-read",
            icon: "mingcute:check-circle-line",
            title: "通知を既読にする",
            onClick: markNotificationsAsRead,
          },
        ]
      : [];

  const searchActions =
    isBluesky.value || isMastodon.value
      ? [
          {
            className: "search",
            icon: "mingcute:search-line",
            title: isMastodon.value ? "検索" : "投稿検索",
            onClick: () => openDiscovery(isMastodon.value ? "mastodonSearch" : "search"),
          },
        ]
      : [];
  return [
    ...baseHeaderActionButtons.slice(0, 2),
    ...searchActions,
    baseHeaderActionButtons[2],
    ...notificationActions,
    ...baseHeaderActionButtons.slice(3),
  ];
});

/** Retain the current view and allow another selection if saving fails. */
const changeTimeline = async (index: number) => {
  isDetailVisible.value = false;
  try {
    await timelineStore.changeActiveTimeline(index);
    emit("selectTimeline");
  } catch {
    store.errors.push({ message: "タイムラインを切り替えられませんでした。もう一度選択してください" });
  }
};

watch(
  () =>
    [
      timelineStore.current?.id,
      timelineStore.current?.channel,
      timelineStore.current?.updateInterval,
      timelineStore.currentInstance?.type,
    ] as const,
  () => {
    syncCountdown();
    tickCountdown();
  },
  { immediate: true },
);

onMounted(() => {
  countdownTimer = window.setInterval(() => {
    tickCountdown();
  }, 1000);
});

onBeforeUnmount(() => {
  if (!countdownTimer) return;
  window.clearInterval(countdownTimer);
});
</script>

<template>
  <div class="header" @keydown.esc="closeMenuFromKeyboard">
    <div class="summary" :class="{ detailed: isDetailVisible }">
      <button
        class="timeline-images open-button"
        :class="{ open: isDetailVisible }"
        type="button"
        :aria-label="showNotificationDot ? 'タイムライン切替（未読通知あり）' : 'タイムライン切替'"
        :aria-expanded="isDetailVisible"
        :title="currentLabel"
        @click="toggleMenu"
        ref="toggleButtonRef"
      >
        <img
          class="image app"
          v-if="currentTimelineImages.app"
          :src="currentTimelineImages.app"
          alt="app"
          @load="showTimelineImage"
          @error="hideTimelineImage"
        />
        <img
          class="image instance"
          v-if="currentTimelineImages.instance"
          :src="currentTimelineImages.instance"
          alt="instance"
          @load="showTimelineImage"
          @error="hideTimelineImage"
        />
        <img
          class="image user"
          v-if="currentTimelineImages.account"
          :src="currentTimelineImages.account"
          alt="account"
          @load="showTimelineImage"
          @error="hideTimelineImage"
        />
        <ChannelIcon v-if="currentTimelineImages.channel" :channel="currentTimelineImages.channel" />
        <NotificationBadge
          v-if="timelineStore.isCurrentNotificationTimeline"
          :count="displayedNotificationUnreadCount"
        />
        <span v-else-if="showNotificationDot" class="notification-dot" aria-hidden="true" />
      </button>
    </div>
    <div
      class="connection-status websocket-status"
      v-if="shouldShowMisskeyWebSocketStatus"
      :class="webSocketStatusView.className"
      :title="webSocketStatusView.title"
      :aria-label="webSocketStatusView.title"
    >
      <Icon :icon="webSocketStatusView.icon" class="nn-icon size-xsmall" />
    </div>
    <div class="connection-status update-countdown" v-else-if="updateCountdownLabel" title="次回更新まで">
      <span>{{ updateCountdownLabel }}</span>
    </div>
    <div class="detail" v-if="isDetailVisible" ref="detailRef">
      <div class="action-group">
        <ElTooltip
          v-for="actionButton in headerActionButtons"
          :key="actionButton.className"
          :content="actionButton.title"
          placement="bottom"
          :show-after="200"
        >
          <button
            class="nn-button type-ghost"
            :class="actionButton.className"
            type="button"
            @click="actionButton.onClick"
            :title="actionButton.title"
            :aria-label="actionButton.title"
          >
            <Icon :icon="actionButton.icon" class="nn-icon size-xsmall" />
          </button>
        </ElTooltip>
      </div>
      <div class="timeline-list">
        <button
          class="timeline-item"
          v-for="(timeline, index) in timelineWithImages"
          :key="timeline.id"
          type="button"
          :aria-current="timeline.id === timelineStore.current?.id ? 'true' : undefined"
          :title="timeline.channelLabel"
          @click="changeTimeline(index)"
        >
          <span
            class="timeline-images"
            :class="{
              current: timeline.id === timelineStore.current?.id,
            }"
          >
            <img
              class="image app"
              v-if="timeline.images.app"
              :src="timeline.images.app"
              alt="app"
              @load="showTimelineImage"
              @error="hideTimelineImage"
            />
            <img
              class="image instance"
              v-if="timeline.images.instance"
              :src="timeline.images.instance"
              alt="instance"
              @load="showTimelineImage"
              @error="hideTimelineImage"
            />
            <img
              class="image user"
              v-if="timeline.images.account"
              :src="timeline.images.account"
              alt="account"
              @load="showTimelineImage"
              @error="hideTimelineImage"
            />
            <ChannelIcon v-if="timeline.images.channel" :channel="timeline.images.channel" />
            <NotificationBadge :count="timeline.unreadCount" />
          </span>
          <span class="timeline-title">
            <span class="account">
              <span class="nickname">{{ timeline.accountName }}</span>
              <span class="instance" v-if="timeline.accountHost">@{{ timeline.accountHost }}</span>
            </span>
            <span class="stream">{{ timeline.channelLabel }}</span>
          </span>
        </button>
        <button v-if="isBluesky" class="add-feed nn-button type-ghost" type="button" @click="openDiscovery('addFeed')">
          <Icon icon="mingcute:add-line" class="nn-icon size-xsmall" aria-hidden="true" />
          フィードを追加
        </button>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.header {
  position: relative;
  display: flex;
  flex: 0 0 40px;
  align-items: center;
  justify-content: center;
  background-color: var(--dote-background-color);
  border: 1px solid var(--dote-border-color);
  -webkit-app-region: drag;
}
.connection-status {
  position: absolute;
  top: 10px;
  right: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  -webkit-app-region: no-drag;
}
.websocket-status {
  color: var(--color-text-caption);
  line-height: 1;

  &.is-open {
    color: var(--dote-color-success);
  }

  &.is-connecting,
  &.is-closing {
    color: var(--dote-color-warning);
  }

  &.is-closed {
    color: var(--dote-color-error);
  }

  .nn-icon {
    fill: currentColor;
  }
}
.update-countdown {
  color: var(--color-text-caption);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}
.timeline-images {
  position: relative;
  display: inline-flex;
  flex: 0 0 160px;
  gap: 12px;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 160px;
  min-width: 160px;
  height: 24px;
  overflow: visible;
  background: var(--dote-color-white-t2);
  border: 1px solid transparent;
  border-radius: 4px;

  .image {
    flex: 0 0 24px;
    width: 24px;
    height: 24px;
    object-fit: cover;

    &.instance,
    &.user {
      flex-basis: 20px;
      width: 20px;
      height: 20px;
      border-radius: 2px;
    }
  }

  &.current {
    box-shadow: 0 0 0 2px var(--dote-color-white-t4);
  }

  &.open-button {
    padding: 0;
    cursor: pointer;

    &.open .image {
      visibility: hidden;
    }
  }
}
.notification-badge {
  position: absolute;
  top: -6px;
  right: -6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  color: #141923;
  font-weight: bold;
  font-size: var(--font-size-10);
  line-height: 1;
  white-space: nowrap;
  background: var(--color-accent);
  border: 1px solid var(--dote-background-color);
  border-radius: 9px;
  pointer-events: none;
}
.notification-dot {
  position: absolute;
  top: -4px;
  right: -4px;
  width: 10px;
  height: 10px;
  background: var(--color-accent);
  border: 1px solid var(--dote-background-color);
  border-radius: 50%;
  pointer-events: none;
}
.summary {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding: 7px 0 9px; /* for appearance */
  -webkit-app-region: no-drag;

  &.detailed {
    box-shadow: none;
  }
  .timeline-images {
    margin: 0 auto;
  }
}
.detail {
  position: absolute;
  top: 39px;
  left: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  width: 100%;
  max-height: calc(100vh - 40px);
  overflow-y: auto;
  background-color: var(--dote-background-color);
  border-bottom: 1px solid var(--dote-border-color);
  box-shadow:
    rgba(50, 50, 93, 0.25) 0px 13px 27px -5px,
    rgba(0, 0, 0, 0.3) 0px 8px 16px -8px;
  -webkit-app-region: no-drag;
}
.action-group {
  position: relative;
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 100%;
  padding: 8px 4px;
  .haze {
    margin: auto auto auto 0;
  }
  .post {
    position: absolute;
    top: 8px;
    right: 0;
    left: 0;
    width: 80px;
    margin: 0 auto;
  }
}
.timeline-list {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  gap: 8px;
  width: 100%;
  padding: 8px 4px;
}
.timeline-item {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  width: 100%;
  height: 40px;
  padding: 8px;
  text-align: left;
  background-color: var(--dote-background-color);
  border: 0;
  border-radius: 4px;
  cursor: pointer;
  &:hover {
    background-color: var(--dote-color-white-t1);
  }
  .timeline-title {
    display: flex;
    flex: 1 1 auto;
    align-items: center;
    justify-content: flex-start;
    min-width: 0;
    margin-left: 8px;
    overflow: hidden;

    .account {
      display: flex;
      min-width: 0;
      overflow: hidden;
      color: var(--dote-color-white);
      font-weight: bold;
      font-size: 14px;
      line-height: 1;
    }
    .nickname,
    .instance,
    .stream {
      min-width: 0;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .stream {
      flex: 0 1 auto;
      margin-left: 4px;
      color: var(--dote-color-white);
      font-weight: bold;
      font-size: 12px;
      line-height: 1;
    }
  }
}

.add-feed {
  width: 100%;
  padding: 8px;
  border-top: 1px solid var(--dote-border-color);
}
</style>
