import { MisskeyEntities } from "misskey-js";
import type { BlueskySearchSort } from "./bluesky";

export type InstanceType = "misskey" | "mastodon" | "bluesky";

export type MisskeyChannelName =
  | "misskey:homeTimeline"
  | "misskey:localTimeline"
  | "misskey:socialTimeline"
  | "misskey:globalTimeline"
  | "misskey:userList"
  | "misskey:hashtag"
  | "misskey:antenna"
  | "misskey:channel"
  | "misskey:search"
  | "misskey:notifications";

export type MastodonChannelName =
  | "mastodon:homeTimeline"
  | "mastodon:localTimeline"
  | "mastodon:publicTimeline"
  | "mastodon:hashtag"
  | "mastodon:list"
  | "mastodon:notifications"
  | "mastodon:bookmarks";

export type BlueskyChannelName =
  "bluesky:homeTimeline" | "bluesky:notifications" | "bluesky:customFeed" | "bluesky:search";

export type ChannelName = MisskeyChannelName | MastodonChannelName | BlueskyChannelName;

export type Timeline = {
  id: string; // uuid
  userId: string;
  channel: ChannelName;
  options: {
    query?: string;
    searchSort?: BlueskySearchSort;
    feedUri?: string;
    feedName?: string;
    channelId?: string;
    listId?: string;
    antennaId?: string;
    tag?: string;
  };
  updateInterval: number;
  available: boolean;
  lastReadId?: string;
  lastReadAt?: string;
  lastReadNotificationId?: string;
  lastReadNotificationAt?: string;
};

type InsranceBase = {
  id: string; // uuid
  name: string;
  url: string;
  iconUrl: string;
};

export type InstanceMisskey = InsranceBase & {
  type: "misskey";
};

export type InstanceMisskeyStore = InstanceMisskey & {
  misskey: {
    meta: MisskeyEntities.DetailedInstanceMetadata | null;
    emojis: MisskeyEntities.CustomEmoji[];
  };
};

export type InstanceMastodon = InsranceBase & {
  type: "mastodon";
};

export type InstanceMastodonStore = InstanceMastodon & {
  mastodon: {
    clientName: string;
    meta: MastodonMeta;
  };
};

export type InstanceBluesky = InsranceBase & {
  type: "bluesky";
};

export type Instance = InstanceMisskey | InstanceMastodon | InstanceBluesky;
export type InstanceStore = InstanceMisskeyStore | InstanceMastodonStore | InstanceBluesky;

/** The id and username belong to this Misskey server. Only the display name is optional. */
export type MisskeyIdentity = {
  id: string;
  username: string;
  name: string | null;
};

export type User = {
  id: string; // uuid
  instanceId: string; // uuid
  name: string;
  token: string;
  avatarUrl: string;
  /** Absent on other services and on legacy accounts until verified by /api/i. */
  misskey?: MisskeyIdentity;
  blueskySession?: {
    did: string;
    handle: string;
    pdsUrl: string;
    authorizationServer: string;
    scope: string;
    tokenType: "DPoP";
    expiresAt?: string;
    active: boolean;
  };
};

/** New accounts need credentials. Profile updates identify an existing local record. */
export type UserWrite = Omit<User, "id"> | (Pick<User, "id"> & Partial<User>);

export type LineStyle = "all" | "line-1" | "line-2" | "line-3";

export type Settings = {
  opacity: number;
  mode: "show" | "haze" | "hide" | "settings" | "tutorial";
  theme: "dark" | "light";
  font: {
    family: string;
  };
  windowSize: {
    width: number;
    height: number;
  };
  maxPostCount: number;
  postStyle: LineStyle;
  shortcuts: {
    toggleTimeline: string;
  };
  text2Speech: {
    enabled: boolean;
    rate: number;
    pitch: number;
    volume: number;
    voice: string;
    hookUrl: string;
  };
  misskey: {
    hideCw: boolean;
    showReactions: boolean;
  };
  notifications: {
    markAsRead: "manual" | "onOpen";
  };
  /**
   * Legacy Bluesky OAuth settings.
   * These values are now hard-coded and any persisted settings are ignored.
   */
  bluesky?: {
    oauth?: {
      clientId: string;
      redirectUri: string;
      scope: string;
    };
  };
};
