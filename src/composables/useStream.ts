import { useStore } from "@/store";
import { useNotificationUnreadStore } from "@/store/notificationUnread";
import { timelineSettingError } from "@/utils/timelineSettings";
import { useTimelineStore } from "@/store/timeline";
import { mastodonChannels } from "@/utils/mastodon";
import { misskeyChannels } from "@/utils/misskey";
import { useBlueskyPolling, useMastodonPolling, useMisskeyPolling } from "@/utils/polling";
import { MisskeyStreamChannel, useMisskeyStream, webSocketState as misskeyWebSocketState } from "@/utils/misskeyStream";
import { BlueskyChannelName, MastodonChannelName, MisskeyChannelName } from "@shared/types/store";
import { blueskyChannels } from "@/utils/bluesky";
import { nextTick, watch } from "vue";
import { useMastodonStream } from "@/utils/mastodonStream";
import { MastodonToot } from "@/types/mastodon";
import { text2Speech } from "@/utils/text2Speech";
import { useMisskeyStore } from "@/store/misskey";
import { useMisskeyTimelineConnectionStore } from "@/store/misskeyTimelineConnection";
import { useBlueskyStore } from "@/store/bluesky";
import type { AppBskyFeedDefs } from "@atproto/api";
import type { MisskeyNoteCommand, MisskeyReaction } from "@shared/types/ipc";

type TimelineAddPostPayload = {
  post: MastodonToot | AppBskyFeedDefs.FeedViewPost;
  timelineId?: string;
  userId?: string;
};

const isBlueskyFeedPost = (post: TimelineAddPostPayload["post"]): post is AppBskyFeedDefs.FeedViewPost => {
  if (!post || typeof post !== "object") return false;
  return "post" in post && typeof post.post === "object" && post.post !== null && "uri" in post.post;
};

export function useStream() {
  const store = useStore();
  const timelineStore = useTimelineStore();
  const misskeyStore = useMisskeyStore();
  const blueskyStore = useBlueskyStore();
  const misskeyTimelineConnectionStore = useMisskeyTimelineConnectionStore();
  let misskeyHealthCheckTimer: number | undefined;
  let ipcDisposers: (() => void)[] = [];
  const reactionOperations = new Map<string, Promise<void>>();

  const unread = useNotificationUnreadStore();
  let activeTimeline: typeof timelineStore.current;

  // Recover a missed notification when the account badge changes without a stream event.
  watch(
    () => unread.getUnreadCount(timelineStore.currentUser?.id),
    (count) => {
      if (count === undefined || !activeTimeline || activeTimeline !== timelineStore.current) return;
      if (
        timelineStore.isCurrentNotificationTimeline &&
        timelineStore.currentInstance?.type !== "bluesky" &&
        count !== timelineStore.currentNotificationUnreadCount
      )
        void timelineStore.fetchDiffPosts();
    },
  );

  const misskeyStream = useMisskeyStream({
    onChannel: (event, data) => {
      if (timelineStore.current !== activeTimeline) return;
      switch (event) {
        case "notification":
          if (timelineStore.current?.channel === "misskey:notifications") timelineStore.addNewNotification(data.body);
          break;
        case "note":
          timelineStore.addNewPost(data.body);
          if (store.settings.text2Speech.enabled) {
            text2Speech(data.body.user.user || data.body.user.username, data.body.text || data.body.renote.text);
          }
          break;
        default:
          // The main channel also emits unrelated account events.
          break;
      }
    },
    onNoteUpdated: (event, data, { userId, instanceUrl }) => {
      if (timelineStore.currentUser?.id !== userId || timelineStore.currentInstance?.url !== instanceUrl) return;
      switch (event) {
        case "reacted":
          misskeyStore.addReaction({ postId: data.id, reaction: data.body.reaction, userId });
          misskeyStore.ensureReactionEmoji({
            postId: data.id,
            reaction: data.body.reaction,
            emoji: data.body.emoji,
          });
          break;
        case "unreacted":
          misskeyStore.removeReaction({ postId: data.id, reaction: data.body.reaction, userId });
          break;
        default:
          console.warn("unhandled noteUpdated", data);
          break;
      }
    },
    onEmojiAdded: async (_, data) => {
      await misskeyStore.addEmoji(data.body.emoji);
    },
    onReconnect: () => {
      void misskeyStore.refreshUnconfirmedReactions();
      timelineStore.fetchDiffPosts();
    },
  });

  const misskeyPolling = useMisskeyPolling({
    poll: () => {
      misskeyTimelineConnectionStore.scheduleNextPolling();
      timelineStore.fetchDiffPosts();
    },
  });

  const mastodonPolling = useMastodonPolling({
    poll: () => {
      timelineStore.fetchDiffPosts();
    },
  });

  const blueskyPolling = useBlueskyPolling({
    poll: () => {
      timelineStore.fetchInitialPosts();
    },
  });

  const mastodonStream = useMastodonStream({
    onNotification: (notification) => {
      if (activeTimeline === timelineStore.current && timelineStore.current?.channel === "mastodon:notifications")
        timelineStore.addNewNotification(notification);
    },
    onUpdate: (toot) => {
      timelineStore.addNewPost(toot);
    },
    onStatusUpdate: (toot: MastodonToot) => {
      timelineStore.updatePost(toot);
    },
    onDelete: (id) => {
      timelineStore.removePost(id);
    },
    onReconnect: () => {
      timelineStore.fetchDiffPosts();
    },
  });

  watch(
    misskeyStream.state,
    (state) => {
      if (!misskeyTimelineConnectionStore.isWebSocket) return;
      misskeyTimelineConnectionStore.setWebSocketStatus(state);
    },
    { immediate: true },
  );

  /**
   * Remove renderer IPC handlers registered by this composable.
   */
  const disposeIpcHandlers = () => {
    ipcDisposers.forEach((dispose) => dispose());
    ipcDisposers = [];
  };

  /** Serialize edits to the same account's reaction, including a delete followed by a create. */
  const enqueueReactionOperation = (data: MisskeyReaction) => {
    const key = JSON.stringify([data.userId, data.instanceUrl, data.postId]);
    const previous = reactionOperations.get(key) ?? Promise.resolve();
    const next = previous
      .then(async () => {
        await misskeyStore.toggleMyReaction(data);
      })
      .catch((error) => {
        store.errors.push({ message: `${data.postId}へのリアクション失敗` });
        console.error("Misskey reaction operation failed", error);
      })
      .finally(() => {
        if (reactionOperations.get(key) === next) reactionOperations.delete(key);
      });
    reactionOperations.set(key, next);
  };

  /**
   * Register renderer IPC handlers and return their disposer.
   */
  const setupIpcHandlers = () => {
    disposeIpcHandlers();

    const addIpcDisposer = (dispose?: () => void) => {
      if (dispose) ipcDisposers.push(dispose);
    };

    addIpcDisposer(
      window.ipc?.on("stream:note-command", (_, command: MisskeyNoteCommand) => {
        misskeyStream.sendNoteCommand(command);
      }),
    );

    addIpcDisposer(
      window.ipc?.on("main:reaction", (_, data: MisskeyReaction) => {
        enqueueReactionOperation(data);
      }),
    );

    addIpcDisposer(
      window.ipc?.on("timeline:add-post", (_, data: TimelineAddPostPayload) => {
        if (isBlueskyFeedPost(data.post)) {
          blueskyStore.insertLocalPosts([data.post], {
            timelineId: data.timelineId,
            userId: data.userId,
          });
          return;
        }

        if (timelineStore.currentInstance?.type !== "mastodon") return;
        if (!data.timelineId || !data.userId) return;
        if (timelineStore.current?.id !== data.timelineId) return;
        if (timelineStore.currentUser?.id !== data.userId) return;
        if (timelineStore.current.channel === "mastodon:bookmarks") return;
        timelineStore.addNewPost(data.post);
        if (data.post.reblog) {
          timelineStore.updatePost(data.post.reblog as MastodonToot);
        }
      }),
    );

    addIpcDisposer(
      window.ipc?.on("resume-timeline", () => {
        const currentTimeline = timelineStore.current;
        if (timelineStore.currentInstance?.type !== "misskey") return;
        if (!currentTimeline) return;
        if (!misskeyChannels.includes(currentTimeline.channel as MisskeyChannelName)) return;
        if (currentTimeline.channel === "misskey:search") return;
        misskeyStream.reconnect(true);
      }),
    );

    return disposeIpcHandlers;
  };

  const stopMisskeyHealthCheck = () => {
    if (!misskeyHealthCheckTimer) return;
    window.clearInterval(misskeyHealthCheckTimer);
    misskeyHealthCheckTimer = undefined;
  };

  const startMisskeyHealthCheck = () => {
    stopMisskeyHealthCheck();
    misskeyHealthCheckTimer = window.setInterval(() => {
      const currentTimeline = timelineStore.current;
      if (timelineStore.currentInstance?.type !== "misskey") return;
      if (!currentTimeline) return;
      if (!misskeyChannels.includes(currentTimeline.channel as MisskeyChannelName)) return;
      if (currentTimeline.channel === "misskey:search") return;

      const state = misskeyStream.state.value;
      if (state === misskeyWebSocketState.OPEN || state === misskeyWebSocketState.CONNECTING) {
        return;
      }

      misskeyStream.reconnect();
    }, 30 * 1000);
  };

  // ストリーム初期化関数
  const initStream = () => {
    disconnectAllStreams();
    const current = timelineStore.current;
    if (!timelineStore.currentInstance || !current || !timelineStore.currentUser || timelineSettingError(current))
      return;
    activeTimeline = current;

    if (current.channel !== "mastodon:bookmarks" && mastodonChannels.includes(current.channel as MastodonChannelName)) {
      mastodonStream.connect({
        host: timelineStore.currentInstance.url.replace(/https?:\/\//, ""),
        channel: current.channel as MastodonChannelName,
        listId: current.options?.listId,
        tag: current.options?.tag,
        token: timelineStore.currentUser.token,
      });
      if (current.channel !== "mastodon:notifications") {
        mastodonPolling.startPolling(current.updateInterval);
      }
    }

    if (misskeyChannels.includes(current.channel as MisskeyChannelName)) {
      void misskeyStore.refreshUnconfirmedReactions();
      if (current.channel === "misskey:search") {
        misskeyTimelineConnectionStore.startPolling(current.updateInterval);
        misskeyPolling.startPolling(current.updateInterval);
      } else {
        misskeyStream.connect({
          userId: timelineStore.currentUser.id,
          instanceUrl: timelineStore.currentInstance.url,
          channel:
            current.channel === "misskey:socialTimeline"
              ? "hybridTimeline"
              : current.channel === "misskey:notifications"
                ? "main"
                : (current.channel.split(":")[1] as MisskeyStreamChannel),
          token: timelineStore.currentUser.token,
          channelId: current.options?.channelId,
          antennaId: current.options?.antennaId,
          listId: current.options?.listId,
          tag: current.options?.tag,
        });
        misskeyTimelineConnectionStore.startWebSocket(misskeyStream.state.value);
        startMisskeyHealthCheck();
      }
    }

    if (
      blueskyChannels.includes(current.channel as BlueskyChannelName) &&
      current.channel !== "bluesky:search" &&
      current.updateInterval > 0
    ) {
      // Blueskyはストリーミングに対応していないため、ポーリングを使用
      blueskyPolling.startPolling(current.updateInterval);
    }

    nextTick(() => {
      if (activeTimeline === current && timelineStore.current === current) void timelineStore.fetchInitialPosts();
    });
  };

  // ストリーム切断関数
  const disconnectAllStreams = () => {
    activeTimeline = undefined;
    misskeyStream.disconnect();
    misskeyPolling.stopPolling();
    mastodonStream.disconnect();
    mastodonPolling.stopPolling();
    blueskyPolling.stopPolling();
    stopMisskeyHealthCheck();
    misskeyTimelineConnectionStore.reset();
  };

  return {
    misskeyStream,
    misskeyPolling,
    mastodonStream,
    blueskyPolling,
    initStream,
    disconnectAllStreams,
    setupIpcHandlers,
    disposeIpcHandlers,
  };
}
