import { MastodonNotification, MastodonToot } from "@/types/mastodon";
import { ipcInvoke } from "@/utils/ipc";
import { timelineSourceKey } from "@/utils/timelineSettings";
import { summarizeDiagnosticError } from "@shared/diagnostics";
import { misskeyProfile } from "@shared/misskey-account";
import type { MisskeyEntities, MisskeyNote } from "@shared/types/misskey";
import type { InstanceStore, Settings, Timeline, User } from "@shared/types/store";
import { defineStore } from "pinia";
import { useInstanceStore } from "./instance";
import type { BlueskyFeedPost, BlueskyNotification } from "@/types/bluesky";
import type { ApiErrorPayload } from "@shared/types/ipc";

export const methodOfChannel = {
  "misskey:homeTimeline": "misskey:getTimelineHome",
  "misskey:localTimeline": "misskey:getTimelineLocal",
  "misskey:socialTimeline": "misskey:getTimelineSocial",
  "misskey:globalTimeline": "misskey:getTimelineGlobal",
  "misskey:userList": "misskey:getTimelineList",
  "misskey:antenna": "misskey:getTimelineAntenna",
  "misskey:channel": "misskey:getTimelineChannel",
  "misskey:hashtag": "misskey:getTimelineHashtag",
  "misskey:search": "misskey:getTimelineSearch",
  "misskey:notifications": "misskey:getNotifications",
  "mastodon:homeTimeline": "mastodon:getTimelineHome",
  "mastodon:localTimeline": "mastodon:getTimelineLocal",
  "mastodon:publicTimeline": "mastodon:getTimelinePublic",
  "mastodon:hashtag": "mastodon:getTimelineHashtag",
  "mastodon:list": "mastodon:getTimelineList",
  "mastodon:notifications": "mastodon:getNotifications",
  "mastodon:bookmarks": "mastodon:getBookmarks",
  "bluesky:homeTimeline": "bluesky:getTimeline",
  "bluesky:notifications": "bluesky:getNotifications",
  "bluesky:customFeed": "bluesky:getCustomFeed",
  "bluesky:search": "bluesky:searchPosts",
};

export type DotEPost = MisskeyNote | MastodonToot | BlueskyFeedPost;

export type TimelineStore = Timeline & {
  posts: DotEPost[];
  notifications: MisskeyEntities.Notification[] | MastodonNotification[] | BlueskyNotification[];
  initialLoadState?: "ready" | "error";
  mastodonNotificationReadId?: string;
  mastodonBookmarks?: {
    loaded: boolean;
    loading: boolean;
    nextCursor?: string;
    error?: ApiErrorPayload;
  };
  bluesky?: {
    cursor?: string;
    discoveryLoaded?: boolean;
    discoveryError?: string;
    hasLoadedOlderPage?: boolean;
  };
  pendingNewPosts: DotEPost[];
  readmoreLocked: boolean;
};

export const toTimelineStore = (timeline: Timeline): TimelineStore => ({
  ...timeline,
  posts: [],
  notifications: [],
  pendingNewPosts: [],
  readmoreLocked: false,
});

export type ErrorItem = {
  message: string;
};

type RootState = {
  users: User[];
  instances: InstanceStore[];
  timelines: TimelineStore[];
  settings: Settings;
  errors: ErrorItem[];
};

const initialSettings: Settings = {
  opacity: 50,
  mode: "show",
  theme: "dark",
  font: {
    family: "",
  },
  windowSize: {
    width: 475,
    height: 600,
  },
  maxPostCount: 500,
  postStyle: "all",
  shortcuts: {
    toggleTimeline: "Ctrl+Alt+x",
  },
  text2Speech: {
    enabled: false,
    rate: 1,
    pitch: 1,
    volume: 1,
    voice: "Kyoko",
    hookUrl: "",
  },
  misskey: {
    hideCw: false,
    showReactions: true,
  },
  notifications: {
    markAsRead: "manual",
  },
};

// DBから取得した生データ全て
export const useStore = defineStore("store", {
  state: (): RootState => ({
    users: [],
    instances: [],
    timelines: [],
    settings: { ...initialSettings },
    errors: [],
  }),
  actions: {
    /** Restore the local state needed to choose the first page. */
    async init() {
      console.info("[store] init:start");
      try {
        console.info("[store] init -> initUsers");
        await this.initUsers();
        console.info("[store] init -> initInstances");
        await this.initInstances();
        console.info("[store] init -> initSettings");
        await this.initSettings();
        // An active timeline can start fetching as soon as it becomes available.
        console.info("[store] init -> initTimelines");
        await this.initTimelines();
        // An unresponsive server must not delay another account's timeline or Settings.
        void this.initMisskeyEmojis();
        void this.initInstanceMeta();
        for (const user of this.users) {
          if (
            !user.misskey &&
            this.instances.some((instance) => instance.id === user.instanceId && instance.type === "misskey")
          ) {
            void this.refreshMisskeyProfile(user);
          }
        }
        console.info("[store] init:done");
      } catch (error) {
        console.error("[store] init:failed", summarizeDiagnosticError(error));
        throw error;
      }
    },
    /** Backfill legacy profiles without delaying startup or guessing an ID from a display name. */
    async refreshMisskeyProfile(user: User) {
      const { id, token, instanceId } = user;
      const instance = this.instances.find((item) => item.id === instanceId);
      if (!token || instance?.type !== "misskey") return;
      const instanceUrl = instance.url;
      /** Ignore responses for an account that has since been removed or reconnected. */
      const current = () =>
        this.instances.some((item) => item.id === instanceId && item.url === instanceUrl && item.type === "misskey") &&
        this.users.find((item) => item.id === id && item.instanceId === instanceId && item.token === token);
      try {
        const result = await ipcInvoke("api", { method: "misskey:getI", instanceUrl, token });
        if (!current()) return;
        const profile = result.ok && misskeyProfile(result.data);
        if (!profile) throw new Error("Misskeyのアカウント情報が不完全です");
        await ipcInvoke("db:upsert-user", { id, instanceId, ...profile });
        const active = current();
        if (active) Object.assign(active, profile);
      } catch {
        if (current())
          this.errors.push({
            message: `${user.name} のアカウント情報を確認できませんでした。次回起動時に再試行します。`,
          });
      }
    },
    async initUsers() {
      console.info("[store] initUsers:start");
      try {
        this.$state.users = await ipcInvoke("db:get-users");
        console.info("[store] initUsers:done", { count: this.$state.users.length });
      } catch (error) {
        console.error("[store] initUsers:failed", summarizeDiagnosticError(error));
        throw error;
      }
    },
    async initInstances() {
      console.info("[store] initInstances:start");
      try {
        const instances = await ipcInvoke("db:get-instance-all");
        this.$state.instances = instances.map((instance) => {
          if (instance.type === "misskey") {
            return {
              ...instance,
              misskey: {
                emojis: [],
                meta: null,
              },
            };
          } else {
            // mastodon
            return {
              ...instance,
              mastodon: {
                clientName: "",
                meta: null,
              },
            };
          }
        });
        console.info("[store] initInstances:done", { count: this.$state.instances.length });
      } catch (error) {
        console.error("[store] initInstances:failed", error);
        throw error;
      }
    },
    /** Populate the reactive emoji lists independently of the initial route. */
    async initMisskeyEmojis() {
      console.info("[store] initMisskeyEmojis:start");
      try {
        await Promise.all(
          this.$state.instances.map(async (instance) => {
            if (instance.type === "misskey") {
              const startedAt = performance.now();
              console.info("[store] initMisskeyEmojis:invoke", { url: instance.url });
              const result = await ipcInvoke("api", {
                method: "misskey:getEmojis",
                instanceUrl: instance.url,
              });
              if (!result.ok) {
                this.$state.errors.push({
                  message: `${instance.name}のemojiがうまく取得できませんでした インターネット接続またはデータがおかしいです`,
                });
                console.error("[store] initMisskeyEmojis:failed", {
                  url: instance.url,
                  error: result.error,
                  durationMs: performance.now() - startedAt,
                });
              } else {
                console.info("[store] initMisskeyEmojis:done", {
                  url: instance.url,
                  emojiCount: result.data?.emojis?.length ?? 0,
                  durationMs: performance.now() - startedAt,
                });
                instance.misskey!.emojis = result.data?.emojis || [];
              }
            }
            return instance;
          }),
        );
        console.info("[store] initMisskeyEmojis:complete");
      } catch (error) {
        this.errors.push({ message: "Misskeyの絵文字を取得できませんでした" });
        console.error("[store] initMisskeyEmojis:failed:throw", summarizeDiagnosticError(error));
      }
    },
    /** Update server metadata without blocking other startup requests. */
    async initInstanceMeta() {
      console.info("[store] initInstanceMeta:start");
      const instanceStore = useInstanceStore();
      try {
        await Promise.all(
          this.$state.instances.map(async (instance) => {
            let metaResult;
            switch (instance.type) {
              case "misskey":
                console.debug("[store] initInstanceMeta:misskey", instance.url);
                metaResult = await instanceStore.getMisskeyInstanceMeta(instance.url);
                if (metaResult.ok) {
                  instance.misskey!.meta = metaResult.data;
                }
                break;
              case "mastodon":
                console.debug("[store] initInstanceMeta:mastodon", instance.url);
                metaResult = await instanceStore.getMastodonInstanceMeta(instance.url);
                if (metaResult.ok) {
                  instance.mastodon.meta = metaResult.data;
                }
                break;
              case "bluesky":
                console.debug("[store] initInstanceMeta:skip", instance.url);
                return;
            }

            if (!metaResult || !metaResult.ok) {
              this.$state.errors.push({
                message: `${instance.name}の詳細データを取得できませんでした`,
              });
              console.error("[store] initInstanceMeta:failed", {
                instance: instance.url,
                error: metaResult?.error,
              });
            } else {
              console.info("[store] initInstanceMeta:done", {
                instance: instance.url,
                type: instance.type,
              });
            }

            return instance;
          }),
        );
      } catch (error) {
        this.errors.push({ message: "サーバー情報を取得できませんでした" });
        console.error("[store] initInstanceMeta:failed", summarizeDiagnosticError(error));
      }
    },
    async initTimelines() {
      console.info("[store] initTimelines:start");
      try {
        const timelines = await ipcInvoke("db:get-timeline-all");
        const active = this.timelines.find((item) => item.available);
        this.$state.timelines = timelines.map((timeline) => {
          if (!active || !timeline.available || timelineSourceKey(active) !== timelineSourceKey(timeline)) {
            return toTimelineStore(timeline);
          }
          // In-flight responses and live events are bound to this exact object.
          active.lastReadId = timeline.lastReadId;
          active.lastReadAt = timeline.lastReadAt;
          active.lastReadNotificationId = timeline.lastReadNotificationId;
          active.lastReadNotificationAt = timeline.lastReadNotificationAt;
          active.options = timeline.options;
          return active;
        });
        console.info("[store] initTimelines:done", { count: this.$state.timelines.length });
      } catch (error) {
        console.error("[store] initTimelines:failed", error);
        throw error;
      }
    },
    async initSettings() {
      console.info("[store] initSettings:start");
      try {
        this.$state.settings = await ipcInvoke("settings:all");
        console.info("[store] initSettings:done");
      } catch (error) {
        console.error("[store] initSettings:failed", error);
        throw error;
      }
    },
  },
});
