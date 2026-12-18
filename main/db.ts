import { safeStorage } from "electron";
import Store, { Schema, type Options as StoreOptions } from "electron-store";
import { nanoid } from "nanoid/non-secure";
import type { NodeSavedSession } from "@atproto/oauth-client-node";
import type { Instance, Timeline, User, UserWrite, Settings, InstanceType } from "../shared/types/store";
import type { MisskeyRegistration } from "../shared/misskey-account";
import { BLUESKY_CLIENT_ID, BLUESKY_SCOPE } from "../shared/bluesky-oauth";
import { APP_LOOPBACK_REDIRECT_URI, BLUESKY_CUSTOM_REDIRECT_URI } from "./oauth/constants";

export type StoreSchema = {
  timelines: Timeline[];
  instances: Instance[];
  users: User[];
  settings: Settings;
  blueskySessions: Record<string, string>;
  instanceMetaCache: Record<string, InstanceMetaCacheEntry>;
};

export type InstanceMetaCacheEntry = {
  cachedAt: number;
  data: unknown;
};

export type BlueskyOAuthConfig = {
  clientId: string;
  redirectUri: string;
  scope: string;
};

const DEFAULT_BLUESKY_CLIENT_ID = BLUESKY_CLIENT_ID;
const DEFAULT_BLUESKY_REDIRECT_URI = BLUESKY_CUSTOM_REDIRECT_URI;
const DEFAULT_BLUESKY_SCOPE = BLUESKY_SCOPE;
const DEFAULT_BLUESKY_FALLBACK_REDIRECT_URI = APP_LOOPBACK_REDIRECT_URI;
const LEGACY_BLUESKY_REDIRECT_URI_PREFIX = "daydream-of-the-elephants:";

/**
 * Build a stable key for per-instance metadata caches.
 */
const instanceMetaCacheKey = (type: InstanceType, instanceUrl: string): string => {
  const url = new URL(instanceUrl);
  return `${type}:${url.origin}`;
};

/**
 * Normalize Bluesky OAuth redirect URI to the current, spec-compliant custom scheme.
 * Legacy values are upgraded eagerly so persisted settings cannot keep the app broken.
 */
const normalizeBlueskyRedirectUri = (value?: string): string => {
  if (!value || value.startsWith(LEGACY_BLUESKY_REDIRECT_URI_PREFIX)) {
    return BLUESKY_CUSTOM_REDIRECT_URI;
  }
  return value;
};

export const storeDefaults: StoreSchema = {
  users: [],
  instances: [],
  timelines: [],
  settings: {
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
  },
  blueskySessions: {},
  instanceMetaCache: {},
};

const schema: Schema<StoreSchema> = {
  timelines: {
    type: "array",
    items: {
      type: "object",
      properties: {
        id: { type: "string" },
        userId: { type: "string" },
        channel: { type: "string" },
        options: {
          type: "object",
          properties: {
            channelId: { type: "string" },
            listId: { type: "string" },
            antennaId: { type: "string" },
            tag: { type: "string" },
            query: { type: "string" },
            searchSort: { type: "string", enum: ["latest", "top"] },
            feedUri: { type: "string" },
            feedName: { type: "string" },
          },
        },
        updateInterval: { type: "number" },
        available: { type: "boolean" },
        lastReadId: { type: "string" },
        lastReadAt: { type: "string" },
        lastReadNotificationId: { type: "string" },
        lastReadNotificationAt: { type: "string" },
      },
      required: ["id", "userId", "channel", "available"],
    },
  },
  instances: {
    type: "array",
    items: {
      type: "object",
      properties: {
        id: { type: "string" },
        type: { type: "string" },
        name: { type: "string" },
        url: { type: "string" },
        iconUrl: { type: "string" },
      },
      required: ["id", "type", "name", "url", "iconUrl"],
    },
  },
  users: {
    type: "array",
    items: {
      type: "object",
      properties: {
        id: { type: "string" },
        instanceId: { type: "string" },
        name: { type: "string" },
        token: { type: "string" },
        refreshToken: { type: "string" },
        avatarUrl: { type: "string" },
        misskey: {
          type: "object",
          properties: {
            id: { type: "string", minLength: 1 },
            username: { type: "string", minLength: 1 },
            name: { type: ["string", "null"] },
          },
          required: ["id", "username", "name"],
        },
        blueskySession: { type: "object" },
      },
      required: ["id", "instanceId", "name", "token", "avatarUrl"],
    },
  },
  settings: {
    type: "object",
    properties: {
      opacity: { type: "number" },
      mode: { type: "string" },
      theme: { type: "string" },
      font: {
        type: "object",
        properties: {
          family: { type: "string" },
        },
      },
      windowSize: {
        type: "object",
        properties: {
          width: { type: "number" },
          height: { type: "number" },
        },
      },
      maxPostCount: { type: "number" },
      postStyle: { type: "string" },
      shortcuts: {
        type: "object",
        properties: {
          toggleTimeline: { type: "string" },
        },
      },
      misskey: {
        type: "object",
        properties: {
          hideCw: { type: "boolean" },
          showReactions: { type: "boolean" },
        },
      },
      notifications: {
        type: "object",
        properties: {
          markAsRead: { type: "string", enum: ["manual", "onOpen"] },
        },
      },
      bluesky: {
        type: "object",
        properties: {
          oauth: {
            type: "object",
            properties: {
              clientId: { type: "string" },
              redirectUri: { type: "string" },
              scope: { type: "string" },
            },
          },
        },
      },
    },
  },
  blueskySessions: {
    type: "object",
    additionalProperties: {
      type: "string",
    },
    default: {},
  },
  instanceMetaCache: {
    type: "object",
    additionalProperties: {
      type: "object",
      properties: {
        cachedAt: { type: "number" },
        data: { type: "object" },
      },
      required: ["cachedAt", "data"],
    },
    default: {},
  },
};

type StoreInitOptions = StoreOptions<StoreSchema> & {
  projectName: string;
};

const storeInitOptions: StoreInitOptions = {
  name: "dote",
  schema,
  defaults: storeDefaults,
  clearInvalidConfig: true,
  projectName: "DotE",
  migrations: {
    "0.0.21": (store) => {
      const settings = store.get("settings") as StoreSchema["settings"] | undefined;
      if (!settings || typeof settings !== "object") {
        store.set("settings", storeDefaults.settings);
        return;
      }
    },
  },
};

export const store = new Store<StoreSchema>(storeInitOptions);

// Actions

// Timeline

export const getTimelineAll = () => {
  return store.get("timelines");
};

/** Select exactly one existing timeline in a single write, leaving read positions intact. */
export const selectTimeline = (id: string) => {
  const timelines = store.get("timelines");
  if (!id || timelines.filter((item) => item.id === id).length !== 1) throw new Error("Unknown timeline");
  store.set(
    "timelines",
    timelines.map((item) => ({ ...item, available: item.id === id })),
  );
};

/** Edit settings and read markers without overwriting a more recent selection. */
export const setTimeline = (data: Timeline) => {
  if (!data.userId) throw new Error("userId is required");
  if (!data.channel) throw new Error("channel is required");
  if (!data.options) throw new Error("options is required");

  const timelines = store.get("timelines");
  if (data.id) {
    const previous = timelines.find((item) => item.id === data.id);
    if (!previous) throw new Error("Unknown timeline");
    const saved = { ...data, available: previous.available };
    store.set(
      "timelines",
      timelines.map((item) => (item.id === data.id ? saved : item)),
    );
    return saved;
  }
  const saved = { ...data, id: nanoid(), available: timelines.length === 0 };
  store.set("timelines", [...timelines, saved]);
  return saved;
};

/** Remove the timeline and keep a valid selection in the same write. */
export const deleteTimeline = (id: string) => {
  if (!id) throw new Error("id is required");

  const remaining = store.get("timelines").filter((timeline) => timeline.id !== id);
  if (remaining.length && !remaining.some((timeline) => timeline.available)) {
    remaining[0] = { ...remaining[0], available: true };
  }
  store.set("timelines", remaining);
};

// Instance

export const getInstanceAll = () => {
  return store.get("instances");
};

export const upsertInstance = (instance: {
  id?: string;
  type: InstanceType;
  name: string;
  url: string;
  iconUrl?: string;
}) => {
  const { id, type, name, url, iconUrl = "" } = instance;

  if (!type) throw new Error("type is required");
  if (!name) throw new Error("name is required");
  if (!url) throw new Error("url is required");

  if (id) {
    store.set(
      "instances",
      store.get("instances").map((instance) => {
        if (instance.id === id) {
          return {
            id: id,
            type: type,
            name: name,
            url: url,
            iconUrl: iconUrl,
          };
        } else {
          return instance;
        }
      }),
    );

    return { ...instance, iconUrl };
  } else {
    const newInstance = {
      id: nanoid(),
      type: type,
      name: name,
      url: url,
      iconUrl: iconUrl,
    };
    store.set("instances", [...store.get("instances"), newInstance]);

    return newInstance;
  }
};

export const deleteInstance = (id: string) => {
  if (!id) throw new Error("id is required");

  const instance = store.get("instances").find((instance) => instance.id === id);
  if (instance) {
    deleteInstanceMetaCache(instance.type, instance.url);
  }

  return store.set(
    "instances",
    store.get("instances").filter((instance) => instance.id !== id),
  );
};

/**
 * Get cached metadata for a Fediverse instance.
 */
export const getInstanceMetaCache = (type: InstanceType, instanceUrl: string): InstanceMetaCacheEntry | undefined => {
  if (!type) throw new Error("type is required");
  if (!instanceUrl) throw new Error("instanceUrl is required");
  return store.get("instanceMetaCache")[instanceMetaCacheKey(type, instanceUrl)];
};

/**
 * Persist metadata for a Fediverse instance.
 */
export const setInstanceMetaCache = (type: InstanceType, instanceUrl: string, data: unknown) => {
  if (!type) throw new Error("type is required");
  if (!instanceUrl) throw new Error("instanceUrl is required");
  if (!data || typeof data !== "object") throw new Error("data must be an object");

  const cache = store.get("instanceMetaCache");
  store.set("instanceMetaCache", {
    ...cache,
    [instanceMetaCacheKey(type, instanceUrl)]: {
      cachedAt: Date.now(),
      data,
    },
  });
};

/**
 * Remove cached metadata for a Fediverse instance.
 */
export const deleteInstanceMetaCache = (type: InstanceType, instanceUrl: string) => {
  if (!type) throw new Error("type is required");
  if (!instanceUrl) throw new Error("instanceUrl is required");

  const cache = { ...store.get("instanceMetaCache") };
  delete cache[instanceMetaCacheKey(type, instanceUrl)];
  store.set("instanceMetaCache", cache);
};

// User

export const deleteUser = (id: string) => {
  if (!id) throw new Error("id is required");

  return store.set(
    "users",
    store.get("users").filter((user) => user.id !== id),
  );
};

/** Keep Electron responsive while the OS requests access to the saved credentials. */
const readUser = async (user: User): Promise<User> => {
  const { result: token } = await safeStorage.decryptStringAsync(Buffer.from(user.token, "base64"));
  const session = user.blueskySession;
  return { ...user, token, ...(session && "accessJwt" in session && { blueskySession: undefined }) };
};

/** Restore accounts in their saved order without rewriting the encrypted data. */
export const getUserAll = () => Promise.all(store.get("users").map(readUser));

/** Read only the account matching both identifiers of a draft. */
export const getUser = async (userId: string, instanceId: string) => {
  const user = store.get("users").find((item) => item.id === userId && item.instanceId === instanceId);
  if (user) return readUser(user);
};

/** Save only the requested account and preserve its encrypted token during profile migration. */
export const upsertUser = (input: UserWrite) => {
  const users = store.get("users");
  const token = input.token === undefined ? undefined : safeStorage.encryptString(input.token).toString("base64");
  if ("id" in input) {
    const current = users.find((user) => user.id === input.id);
    if (!current || (input.instanceId !== undefined && input.instanceId !== current.instanceId)) {
      throw new Error("更新対象のアカウントが見つかりません");
    }
    if (input.misskey && current.misskey && input.misskey.id !== current.misskey.id) {
      throw new Error("Misskeyのアカウントが一致しません");
    }
    const updated = { ...current, ...input, token: token ?? current.token };
    store.set(
      "users",
      users.map((user) => (user.id === input.id ? updated : user)),
    );
    return updated;
  }
  if (token === undefined) throw new Error("認証情報がありません");
  const created = { ...input, id: nanoid(), token };
  store.set("users", [...users, created]);
  return created;
};

/** Commit the Misskey server, account and first home timeline together. Retrying keeps the local ID. */
export const registerMisskey = (input: MisskeyRegistration): string => {
  const { instanceUrl, misskey, avatarUrl, token } = input;
  if (!token?.trim() || !misskey?.id || !misskey.username) throw new Error("Misskeyの認証情報が不足しています");
  const instances = store.get("instances");
  const users = store.get("users");
  const timelines = store.get("timelines");
  const existing = instances.find((item) => item.type === "misskey" && item.url === instanceUrl);
  const instance = existing ?? {
    id: nanoid(),
    type: "misskey" as const,
    url: instanceUrl,
    name: input.instance.name,
    iconUrl: input.instance.iconUrl,
  };
  const previous = users.find((user) => user.instanceId === instance.id && user.misskey?.id === misskey.id);
  const account: User = {
    id: previous?.id ?? nanoid(),
    instanceId: instance.id,
    name: input.name,
    misskey,
    avatarUrl,
    token: safeStorage.encryptString(token).toString("base64"),
  };
  store.set({
    instances: existing ? instances : [...instances, instance],
    users: previous ? users.map((user) => (user.id === previous.id ? account : user)) : [...users, account],
    timelines: timelines.length
      ? timelines
      : [
          {
            id: nanoid(),
            userId: account.id,
            channel: "misskey:homeTimeline",
            options: {},
            available: true,
            updateInterval: 60_000,
          },
        ],
  });
  return account.id;
};

type PersistedBlueskySession = NodeSavedSession & {
  updatedAt: string;
};

const encryptJson = (value: unknown) => {
  const text = JSON.stringify(value);
  return safeStorage.encryptString(text).toString("base64");
};

const decryptJson = <T>(encoded: string): T => {
  const decrypted = safeStorage.decryptString(Buffer.from(encoded, "base64"));
  return JSON.parse(decrypted) as T;
};

const encodeBlueskySession = (session: NodeSavedSession) =>
  encryptJson({ ...session, updatedAt: new Date().toISOString() } satisfies PersistedBlueskySession);

export const setBlueskyOAuthSession = (did: string, session: NodeSavedSession) => {
  if (!did) throw new Error("did is required");
  const all = store.get("blueskySessions");
  store.set("blueskySessions", { ...all, [did]: encodeBlueskySession(session) });
};

export const hasBlueskyOAuthSession = (did: string) =>
  Object.prototype.hasOwnProperty.call(store.get("blueskySessions"), did);

export const getBlueskyOAuthSession = (did: string): PersistedBlueskySession | undefined => {
  if (!did) throw new Error("did is required");
  const encoded = store.get("blueskySessions")[did];
  if (!encoded) return undefined;
  return decryptJson<PersistedBlueskySession>(encoded);
};

export const deleteBlueskyOAuthSession = (did: string) => {
  if (!did) throw new Error("did is required");
  const sessions = { ...store.get("blueskySessions") };
  delete sessions[did];
  store.set("blueskySessions", sessions);
};

const getBlueskyAccount = (id: string) => {
  const user = store.get("users").find((candidate) => candidate.id === id);
  const instance = store.get("instances").find((candidate) => candidate.id === user?.instanceId);
  if (instance?.type !== "bluesky" || !user?.blueskySession?.did) {
    throw new Error("Blueskyの再接続に必要なアカウント情報が見つかりませんでした");
  }
  return { did: user.blueskySession.did, handle: user.blueskySession.handle || user.name };
};

// Read the DID in the main process, including on accounts that still have legacy JWT metadata.
export const getBlueskyAccountDid = (id: string) => getBlueskyAccount(id).did;

export const saveBlueskyReconnection = (id: string, session: NodeSavedSession) => {
  const { did, handle } = getBlueskyAccount(id);
  const tokens = session.tokenSet;
  if (tokens.sub !== did) throw new Error("再接続するアカウントが一致しません");

  const blueskySession = {
    did,
    handle,
    pdsUrl: tokens.aud,
    authorizationServer: tokens.iss,
    scope: tokens.scope,
    tokenType: tokens.token_type,
    expiresAt: tokens.expires_at,
    active: true,
  } satisfies NonNullable<User["blueskySession"]>;

  store.set({
    users: store.get("users").map((user) => (user.id === id ? { ...user, blueskySession } : user)),
    blueskySessions: { ...store.get("blueskySessions"), [did]: encodeBlueskySession(session) },
  });
  return blueskySession;
};

// Setting

export const getSettingAll = (): StoreSchema["settings"] => {
  const settings = store.get("settings") as Partial<StoreSchema["settings"]> | undefined;
  return {
    ...storeDefaults.settings,
    ...(settings ?? {}),
  };
};

export const getSetting = (key: "opacity" | "mode") => {
  if (!key) throw new Error("key is required");

  switch (key) {
    case "opacity":
      return store.get("settings.opacity");
    case "mode":
      return store.get("settings.mode");
    default:
      throw new Error(`${key} is not defined key.`);
  }
};

export const setSetting = (key: string, value: any) => {
  if (!key) throw new Error("key is required");
  if (value === undefined) throw new Error("value is required");

  switch (key) {
    case "opacity":
      return store.set("settings.opacity", Number(value));
    case "mode":
      return store.set("settings.mode", value);
    case "theme":
      return store.set("settings.theme", value);
    case "windowSize":
      return store.set("settings.windowSize", value);
    case "font.family":
      return store.set("settings.font.family", value);
    case "maxPostCount":
      return store.set("settings.maxPostCount", Number(value));
    case "shortcuts.toggleTimeline":
      return store.set("settings.shortcuts.toggleTimeline", value);
    case "postStyle":
      return store.set("settings.postStyle", value);
    case "misskey.hideCw":
      return store.set("settings.misskey.hideCw", value);
    case "misskey.showReactions":
      return store.set("settings.misskey.showReactions", value);
    case "text2Speech.enabled":
      return store.set("settings.text2Speech.enabled", value);
    case "notifications.markAsRead":
      return store.set("settings.notifications.markAsRead", value);
    default:
      throw new Error(`${key} is not defined key.`);
  }
};

export const getBlueskyOAuthConfig = (): BlueskyOAuthConfig => {
  return {
    clientId: DEFAULT_BLUESKY_CLIENT_ID,
    redirectUri: normalizeBlueskyRedirectUri(DEFAULT_BLUESKY_REDIRECT_URI),
    scope: DEFAULT_BLUESKY_SCOPE,
  };
};

export const getBlueskyLoopbackRedirectUri = () => DEFAULT_BLUESKY_FALLBACK_REDIRECT_URI;
