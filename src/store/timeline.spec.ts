import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import { useNotificationReadSync } from "@/composables/useNotificationReadSync";
import { resolveNotificationId } from "@/utils/notifications";
import type { ChannelName, InstanceStore, InstanceType, Timeline } from "@shared/types/store";
import type { BlueskyNotification } from "@/types/bluesky";
import type { MastodonNotification } from "@/types/mastodon";
import type { MisskeyEntities } from "@shared/types/misskey";
import { useStore, type TimelineStore } from ".";
import { useTimelineStore } from "./timeline";
import { useUsersStore } from "./users";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/utils/ipc", () => ({ ipcInvoke: invoke }));
vi.mock("./bluesky", () => ({ useBlueskyStore: () => ({}) }));
vi.mock("./misskey", () => ({ useMisskeyStore: () => ({}) }));
vi.mock("./mastodon", () => ({ useMastodonStore: () => ({}) }));

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(type: InstanceType, id = "a", available = true) {
  const root = useStore();
  root.instances.push({ id, name: id, type, url: `https://${id}.example`, iconUrl: "" } as InstanceStore);
  root.users.push({
    id,
    instanceId: id,
    name: id,
    token: `token-${id}`,
    avatarUrl: "",
    blueskySession: {
      did: `did:plc:${id}`,
      handle: `${id}.example`,
      pdsUrl: "https://pds.example",
      authorizationServer: "https://auth.example",
      scope: "atproto",
      tokenType: "DPoP",
      active: true,
    },
  });
  const at = "2026-09-18T01:00:00.000Z";
  const notification =
    type === "bluesky"
      ? ({
          uri: `at://did:plc:${id}/app.bsky.feed.like/1`,
          cid: id,
          author: { did: `did:plc:${id}`, handle: `${id}.example` },
          reason: "like",
          record: {},
          indexedAt: at,
          isRead: false,
        } as BlueskyNotification)
      : type === "mastodon"
        ? ({ id: "10", type: "mention", created_at: at, account: {} } as MastodonNotification)
        : ({ id: "10", type: "follow", createdAt: at, user: {} } as MisskeyEntities.Notification);
  root.timelines.push({
    id,
    userId: id,
    channel: `${type}:notifications`,
    options: {},
    updateInterval: 60000,
    available,
    posts: [],
    notifications: [notification],
    pendingNewPosts: [],
    readmoreLocked: false,
  } as TimelineStore);
  return { root, timeline: root.timelines[root.timelines.length - 1], store: useTimelineStore() };
}

beforeEach(() => {
  setActivePinia(createPinia());
  useStore().settings.notifications = { markAsRead: "manual" };
  invoke.mockReset().mockResolvedValue({ ok: true });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const platforms = ["misskey", "mastodon", "bluesky"] as const;

describe("adding a timeline in settings", () => {
  it("assigns the first home to the newly registered account when older accounts have no timelines", async () => {
    const { root, store } = setup("misskey", "first");
    root.timelines = [];
    const instance = {
      id: "server",
      name: "Server",
      url: "https://server.example",
      type: "mastodon" as const,
      iconUrl: "",
    };
    root.instances.push({ ...instance, mastodon: { clientName: "DotE", meta: null } });
    const user = { id: "new", instanceId: instance.id, name: "Bob", token: "test", avatarUrl: "" };
    let saved: Timeline | undefined;
    invoke.mockImplementation(async (event, payload) => {
      if (event === "db:upsert-user") return user;
      if (event === "db:get-users") return [...root.users, user];
      if (event === "db:get-instance-all") return root.instances;
      if (event === "db:set-timeline") return (saved = { ...payload, id: "home" });
      if (event === "db:get-timeline-all") return [saved];
      throw new Error(event);
    });
    await useUsersStore().createUser({
      name: user.name,
      token: user.token,
      avatarUrl: "",
      instanceUrl: instance.url,
      instanceType: instance.type,
    });
    expect(store.current).toMatchObject({ userId: user.id, channel: "mastodon:homeTimeline", available: true });
  });

  it.each(platforms)("creates the selected %s account's home even when its timeline is not first", async (type) => {
    setup("misskey", "first", false);
    const { root, store } = setup(type, "selected");
    const expected = {
      userId: "selected",
      channel: `${type}:homeTimeline`,
      options: {},
      updateInterval: 60_000,
      available: false,
    };
    invoke.mockImplementationOnce(async (_, timeline) => ({ ...timeline, id: "new" }));

    await store.createHomeTimeline("selected");

    expect(invoke).toHaveBeenCalledExactlyOnceWith("db:set-timeline", expected);
    expect(root.timelines[2]).toMatchObject({ ...expected, id: "new" });
    expect(store.current?.id).toBe("selected");
  });

  it.each(["user", "instance"])("skips saving when the selected %s is missing", async (missing) => {
    setup("misskey", "first", false);
    const { root, store } = setup("mastodon", "selected");
    if (missing === "user") root.users.pop();
    else root.instances.pop();

    await expect(store.createHomeTimeline("selected")).rejects.toThrow("アカウント");

    expect(invoke).not.toHaveBeenCalled();
    expect(root.timelines).toHaveLength(2);
  });

  it("creates the first home for the chosen account and can retry a failed save", async () => {
    const { root, store } = setup("misskey", "a");
    setup("mastodon", "b", false);
    root.timelines = [];
    invoke
      .mockRejectedValueOnce(new Error("disk full"))
      .mockImplementationOnce(async (_, row) => ({ ...row, id: "new" }));
    await expect(store.createHomeTimeline("b")).rejects.toThrow("disk full");
    expect(root.timelines).toEqual([]);
    await store.createHomeTimeline("b");
    expect(store.current).toMatchObject({ id: "new", userId: "b", channel: "mastodon:homeTimeline", available: true });
    expect(store.isTimelineAvailable).toBe(true);
  });
});

describe("Bluesky read state", () => {
  it("agrees on the badge and highlighted rows with a legacy local marker and a remote read", () => {
    const { store, timeline } = setup("bluesky");
    const marker = timeline.notifications[0] as BlueskyNotification;
    const items = [
      { ...marker, uri: "at://new" },
      { ...marker, uri: "at://remote", isRead: true },
      marker,
      { ...marker, uri: "at://older" },
    ];
    timeline.lastReadNotificationId = resolveNotificationId(marker);
    store.setNotifications(items);
    expect(store.currentNotificationUnreadCount).toBe(1);
    expect(items.map((item) => store.isCurrentNotificationUnread(item))).toEqual([true, false, false, false]);
  });
});

describe("active timeline lifetime", () => {
  it("waits for selection persistence and ignores repeated selections", async () => {
    const { store } = setup("misskey");
    const { timeline } = setup("misskey", "b", false);
    timeline.readmoreLocked = true;
    const save = deferred();
    invoke.mockReturnValueOnce(save.promise);
    const switching = store.changeActiveTimeline(1);
    await nextTick();
    expect(store.current?.id).toBe("a");
    save.resolve(undefined);
    await switching;
    const selected = store.current;
    expect(selected?.id).toBe("b");
    expect(selected?.readmoreLocked).toBe(false);
    expect(selected?.notifications).toEqual([]);
    store.addNewNotification({ id: "arrival", type: "follow", user: {} } as MisskeyEntities.Notification);
    await store.changeActiveTimeline(1);
    expect(store.current).toBe(selected);
    expect(store.current?.notifications).toMatchObject([{ id: "arrival" }]);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("db:select-timeline", { id: "b" });
  });

  it("preserves the previous stream and arrivals on failure and accepts a retry", async () => {
    const { store, timeline } = setup("misskey");
    setup("misskey", "b", false);
    invoke.mockRejectedValueOnce(new Error("disk full"));
    const switching = store.changeActiveTimeline(1);
    store.addNewNotification({ id: "arrival", type: "follow", user: {} } as MisskeyEntities.Notification);
    await expect(switching).rejects.toThrow("disk full");
    expect(store.current).toBe(timeline);
    expect(store.current?.notifications[0]).toMatchObject({ id: "arrival" });
    await store.changeActiveTimeline(1);
    expect(store.current?.id).toBe("b");
  });

  it.each([false, true])("repairs a selection with both available flags set to %s", async (available) => {
    const { store, root } = setup("misskey", "a", available);
    setup("mastodon", "b", available);
    expect(store.isTimelineAvailable).toBe(false);
    await store.changeActiveTimeline(1);
    expect(store.isTimelineAvailable).toBe(true);
    expect(root.timelines.map((row) => row.available)).toEqual([false, true]);
  });

  it("keeps the last requested selection during rapid changes, even after a failure", async () => {
    const { store } = setup("misskey");
    setup("misskey", "b", false);
    invoke.mockRejectedValueOnce(new Error("disk full"));
    const changes = [1, 1, 0].map((index) => store.changeActiveTimeline(index));
    expect((await Promise.allSettled(changes)).map((result) => result.status)).toEqual([
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
    expect(store.current?.id).toBe("a");
    expect(invoke.mock.calls.map(([, row]) => row.id)).toEqual(["b", "b", "a"]);
  });

  it("retains the active feed across a settings reload but resets it for a new query", async () => {
    const { root, store, timeline } = setup("misskey");
    timeline.channel = "misskey:search";
    timeline.options = { query: "one" };
    const saved = { id: "a", userId: "a", channel: timeline.channel, available: true, updateInterval: 60000 };
    invoke.mockResolvedValueOnce([{ ...saved, options: { query: "one" }, lastReadId: "new" }]);
    await root.initTimelines();
    expect(store.current).toBe(timeline);
    expect(store.current?.lastReadId).toBe("new");
    invoke.mockResolvedValueOnce([{ ...saved, options: { query: "two" } }]);
    await root.initTimelines();
    expect(store.current).not.toBe(timeline);
    expect(store.current?.options.query).toBe("two");
    expect(store.current?.notifications).toEqual([]);
  });
});

describe("settings ownership and required options", () => {
  it("requires a selected timeline, account and instance before leaving settings", () => {
    const { root, store, timeline } = setup("misskey", "a", false);
    expect(store.isTimelineAvailable).toBe(false);
    timeline.available = true;
    expect(store.isTimelineAvailable).toBe(true);
    const instances = root.instances;
    root.instances = [];
    expect(store.isTimelineAvailable).toBe(false);
    root.instances = instances;
    root.users = [];
    expect(store.isTimelineAvailable).toBe(false);
  });

  it.each([
    ["misskey:channel", "channelId"],
    ["misskey:userList", "listId"],
    ["misskey:antenna", "antennaId"],
    ["misskey:search", "query"],
    ["misskey:hashtag", "tag"],
    ["mastodon:hashtag", "tag"],
    ["mastodon:list", "listId"],
  ] as const)("does not open %s until %s is configured", (channel: ChannelName, key: keyof Timeline["options"]) => {
    const { timeline, store } = setup(channel.startsWith("mastodon") ? "mastodon" : "misskey");
    timeline.channel = channel;
    timeline.options = { [key]: "  " };
    expect(store.isTimelineAvailable).toBe(false);
    timeline.options = { [key]: "chosen" };
    expect(store.isTimelineAvailable).toBe(true);
  });

  it("clears the previous owner's position and ignores a read that completes after reassignment", async () => {
    const { timeline, store } = setup("mastodon", "a");
    setup("mastodon", "b", false);
    timeline.lastReadNotificationId = "5";
    timeline.lastReadNotificationAt = "2020-01-01T00:00:00Z";
    const pending = deferred();
    let saved: Timeline = timeline;
    invoke.mockImplementation(async (event, value) => {
      if (event === "api") return pending.promise;
      if (event === "db:set-timeline") saved = value;
      if (event === "db:get-timeline-all") return [saved];
    });
    const read = store.markCurrentNotificationsAsRead();
    expect(invoke).toHaveBeenCalledWith("api", expect.objectContaining({ token: "token-a" }));
    await store.updateTimeline({ ...timeline, userId: "b", channel: "mastodon:homeTimeline" });
    await store.updateTimeline({ ...store.current!, channel: "mastodon:notifications" });
    pending.resolve({ ok: true });
    await read;
    expect(saved.userId).toBe("b");
    expect(saved.lastReadNotificationId).toBeUndefined();
    expect(saved.lastReadNotificationAt).toBeUndefined();
    store.setMastodonNotificationReadMarker("a", "1");
    store.setNotifications([{ id: "2", created_at: "2026-12-17T00:00:00Z" } as MastodonNotification]);
    expect(store.currentNotificationUnreadCount).toBe(1);
  });
});

describe("notification read synchronization", () => {
  it.each(platforms)("does not skip the destination while %s is still pending", async (type) => {
    const { root, timeline: a, store } = setup(type);
    const { timeline: b } = setup(type, "b", false);
    const first = deferred();
    invoke.mockImplementation((event, payload) =>
      event === "api" && (payload.token === "token-a" || payload.did === "did:plc:a")
        ? first.promise
        : Promise.resolve({ ok: true }),
    );
    const readA = store.markCurrentNotificationsAsRead();
    a.available = false;
    b.available = true;
    const readB = store.markCurrentNotificationsAsRead();
    expect(invoke.mock.calls.filter(([event]) => event === "api")).toHaveLength(2);
    expect(await readB).toBe(true);
    expect(store.getNotificationUnreadCount("b")).toBe(0);
    first.resolve({ ok: true });
    expect(await readA).toBe(true);
    expect(root.errors).toEqual([]);
    const saved = invoke.mock.calls.filter(([event]) => event === "db:set-timeline").map(([, value]) => value);
    expect(saved.map((value) => value.id).sort()).toEqual(["a", "b"]);
    expect(saved.every((value) => !("notifications" in value) && !("posts" in value))).toBe(true);
  });

  it.each(platforms)("does not persist a stale %s active timeline snapshot after switching away", async (type) => {
    const { root, timeline: b, store } = setup(type, "b", true);
    setup(type, "c", false);
    const first = deferred();
    invoke.mockImplementation((event) => (event === "api" ? first.promise : Promise.resolve({ ok: true })));

    const readB = store.markCurrentNotificationsAsRead();
    root.$state.timelines = root.$state.timelines.map((timeline) => ({
      ...timeline,
      available: timeline.id === "c",
    }));
    expect(b.available).toBe(true);

    first.resolve({ ok: true });
    expect(await readB).toBe(true);

    const savedB = invoke.mock.calls
      .filter(([event]) => event === "db:set-timeline")
      .map(([, value]) => value)
      .find((value) => value.id === "b");
    expect(savedB).toMatchObject({
      id: "b",
      available: false,
      lastReadNotificationId: expect.any(String),
      lastReadNotificationAt: expect.any(String),
    });
    expect(root.timelines.find((timeline) => timeline.id === "b")).toMatchObject({
      lastReadNotificationId: savedB.lastReadNotificationId,
      lastReadNotificationAt: savedB.lastReadNotificationAt,
    });
  });

  it.each(platforms)("does not save an unconfirmed %s marker when switching timelines", async (type) => {
    const { root, timeline, store } = setup(type);
    setup(type, "b", false);
    timeline.lastReadNotificationId = "1";
    timeline.lastReadNotificationAt = "2020-01-01T00:00:00.000Z";
    const notifications = structuredClone(JSON.parse(JSON.stringify(timeline.notifications)));
    const persisted = new Map(
      root.timelines.map(
        ({ notifications, posts, pendingNewPosts, readmoreLocked, ...item }) =>
          [item.id, JSON.parse(JSON.stringify(item))] as const,
      ),
    );
    const request = deferred();
    invoke.mockImplementation((event, payload) => {
      if (event === "api") return request.promise;
      if (event === "db:set-timeline") persisted.set(payload.id, JSON.parse(JSON.stringify(payload)));
      if (event === "db:get-timeline-all") return Promise.resolve([...persisted.values()]);
      return Promise.resolve();
    });

    const pending = store.markCurrentNotificationsAsRead();
    expect(store.currentNotificationUnreadCount).toBe(1);
    await store.changeActiveTimeline(1);
    request.resolve({ ok: false, error: { message: "offline" } });
    expect(await pending).toBe(false);
    await store.changeActiveTimeline(0);
    store.setNotifications(notifications);

    expect(persisted.get("a")).toMatchObject({
      lastReadNotificationId: "1",
      lastReadNotificationAt: "2020-01-01T00:00:00.000Z",
    });
    expect(store.currentNotificationUnreadCount).toBe(1);
  });

  it.each(platforms)("keeps %s arrivals after a successful pending read unread", async (type) => {
    const { timeline, store } = setup(type);
    const request = deferred();
    invoke.mockReturnValueOnce(request.promise);
    const pending = store.markCurrentNotificationsAsRead();
    const at = new Date(Date.now() + 1000).toISOString();
    store.addNewNotification({
      ...timeline.notifications[0],
      ...(type === "bluesky"
        ? { uri: "at://did:plc:a/app.bsky.feed.like/new", indexedAt: at, isRead: false }
        : type === "mastodon"
          ? { id: "11", created_at: at }
          : { id: "11", createdAt: at }),
    } as BlueskyNotification | MastodonNotification | MisskeyEntities.Notification);
    request.resolve({ ok: true });
    expect(await pending).toBe(true);
    expect(store.currentNotificationUnreadCount).toBe(1);
    if (type === "bluesky") expect((timeline.notifications[0] as BlueskyNotification).isRead).toBe(false);
  });

  it.each(platforms)("keeps %s markers and selection independent during concurrent writes", async (type) => {
    const { root, store } = setup(type);
    setup(type, "b", false);
    const persisted = new Map(root.timelines.map((item) => [item.id, JSON.parse(JSON.stringify(item))]));
    const save = deferred();
    let firstSave = true;
    invoke.mockImplementation(async (event, payload) => {
      if (event === "api") return { ok: true };
      if (event === "db:set-timeline") {
        if (payload.id === "a" && firstSave) {
          firstSave = false;
          await save.promise;
        }
        persisted.set(payload.id, { ...payload, available: persisted.get(payload.id).available });
      }
      if (event === "db:select-timeline") {
        for (const row of persisted.values()) row.available = row.id === payload.id;
      }
      if (event === "db:get-timeline-all") return [...persisted.values()];
    });
    const read = store.markCurrentNotificationsAsRead();
    await vi.waitFor(() => expect(invoke.mock.calls.filter(([event]) => event === "db:set-timeline")).toHaveLength(1));
    const change = store.changeActiveTimeline(1);
    save.resolve(undefined);
    expect(await read).toBe(true);
    await change;
    expect(persisted.get("a")).toMatchObject({
      available: false,
      lastReadNotificationId: expect.any(String),
      lastReadNotificationAt: expect.any(String),
    });
    expect(store.current?.id).toBe("b");
    expect(root.timelines[0].lastReadNotificationId).toBe(persisted.get("a").lastReadNotificationId);
  });

  it("does not save a pending notification marker with the debounced post read position", async () => {
    vi.useFakeTimers();
    const { timeline, store } = setup("bluesky");
    const request = deferred();
    invoke.mockReturnValueOnce(request.promise);
    const read = store.markCurrentNotificationsAsRead();
    store.setLastReadId("post-id");
    await vi.advanceTimersByTimeAsync(400);
    expect(invoke.mock.calls.find(([event]) => event === "db:set-timeline")?.[1]).toMatchObject({
      lastReadId: "post-id",
    });
    expect(
      invoke.mock.calls.find(([event]) => event === "db:set-timeline")?.[1].lastReadNotificationId,
    ).toBeUndefined();
    request.resolve({ ok: false, error: { message: "offline" } });
    expect(await read).toBe(false);
    expect(timeline.lastReadNotificationId).toBeUndefined();
  });

  it.each(platforms)("deduplicates %s requests until persistence finishes", async (type) => {
    const { store } = setup(type);
    const save = deferred();
    invoke.mockImplementation((event) => (event === "db:set-timeline" ? save.promise : Promise.resolve({ ok: true })));
    const first = store.markCurrentNotificationsAsRead();
    const second = store.markCurrentNotificationsAsRead();
    await Promise.resolve();
    expect(invoke.mock.calls.filter(([event]) => event === "api")).toHaveLength(1);
    save.resolve(undefined);
    expect(await Promise.all([first, second])).toEqual([true, true]);
  });

  it.each(platforms)("rolls back %s API failures and allows retry", async (type) => {
    const { root, timeline, store } = setup(type);
    const original = JSON.parse(JSON.stringify(timeline.notifications));
    invoke.mockResolvedValueOnce({ ok: false, error: { message: "offline" } });
    expect(await store.markCurrentNotificationsAsRead()).toBe(false);
    expect(timeline.lastReadNotificationId).toBeUndefined();
    expect(timeline.lastReadNotificationAt).toBeUndefined();
    expect(timeline.notifications).toEqual(original);
    expect(store.currentNotificationUnreadCount).toBe(1);
    expect(root.errors).toEqual([{ message: "通知の既読化に失敗しました" }]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(await store.markCurrentNotificationsAsRead()).toBe(true);
  });

  it.each(platforms)("keeps newly arrived %s notifications after a failed request", async (type) => {
    const { timeline, store } = setup(type);
    const request = deferred();
    invoke.mockReturnValueOnce(request.promise);
    const pending = store.markCurrentNotificationsAsRead();
    const newer =
      type === "bluesky"
        ? {
            ...timeline.notifications[0],
            uri: "at://did:plc:a/app.bsky.feed.like/new",
            indexedAt: new Date(Date.now() + 1000).toISOString(),
            isRead: false,
          }
        : {
            ...timeline.notifications[0],
            id: "11",
            createdAt: new Date(Date.now() + 1000).toISOString(),
            created_at: new Date(Date.now() + 1000).toISOString(),
          };
    store.addNewNotification(newer as BlueskyNotification | MastodonNotification | MisskeyEntities.Notification);
    request.resolve({ ok: false, error: { message: "offline" } });
    expect(await pending).toBe(false);
    expect(timeline.notifications).toHaveLength(2);
    expect(store.currentNotificationUnreadCount).toBe(2);
  });

  it("rolls back local state if persistence fails", async () => {
    const { store, timeline } = setup("bluesky");
    invoke.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new Error("disk full"));
    expect(await store.markCurrentNotificationsAsRead()).toBe(false);
    expect(timeline.lastReadNotificationId).toBeUndefined();
    expect(store.currentNotificationUnreadCount).toBe(1);
  });

  it("does not send requests for an empty or non-notification timeline", async () => {
    const { timeline, store } = setup("misskey");
    timeline.channel = "misskey:homeTimeline";
    expect(await store.markCurrentNotificationsAsRead()).toBe(false);
    timeline.channel = "misskey:notifications";
    timeline.notifications = [];
    expect(await store.markCurrentNotificationsAsRead()).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });
});

const flush = async () => {
  for (let i = 0; i < 12; i++) await nextTick();
};
describe("manual and on-open notification modes", () => {
  it("waits for an explicit action in manual mode", async () => {
    const { store } = setup("bluesky");
    const stop = useNotificationReadSync();
    try {
      await flush();
      expect(invoke).not.toHaveBeenCalled();
      expect(await store.markCurrentNotificationsAsRead()).toBe(true);
    } finally {
      stop();
    }
  });
  it.each(platforms)("marks the destination on-open while %s source is pending", async (type) => {
    const { root, timeline: a, store } = setup(type);
    const { timeline: b } = setup(type, "b", false);
    root.settings.notifications.markAsRead = "onOpen";
    const first = deferred();
    invoke.mockReturnValueOnce(first.promise);
    const stop = useNotificationReadSync();
    try {
      a.available = false;
      b.available = true;
      await flush();
      expect(invoke.mock.calls.filter(([event]) => event === "api")).toHaveLength(2);
      expect(store.getNotificationUnreadCount("b")).toBe(0);
      first.resolve({ ok: true });
      await flush();
    } finally {
      stop();
    }
  });
  it("retains unread state on failure without automatic retry loops", async () => {
    const { root, store } = setup("bluesky");
    root.settings.notifications.markAsRead = "onOpen";
    invoke.mockResolvedValue({ ok: false, error: { message: "offline" } });
    const stop = useNotificationReadSync();
    try {
      await flush();
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(store.currentNotificationUnreadCount).toBe(1);
    } finally {
      stop();
    }
  });
  it("marks new arrivals after the pending on-open request completes", async () => {
    const { root, store, timeline } = setup("bluesky");
    root.settings.notifications.markAsRead = "onOpen";
    const first = deferred();
    invoke.mockReturnValueOnce(first.promise);
    const stop = useNotificationReadSync();
    try {
      const markerTime = Date.now();
      store.addNewNotification({
        ...timeline.notifications[0],
        uri: "at://did:plc:a/app.bsky.feed.like/new",
        indexedAt: new Date(markerTime + 1).toISOString(),
        isRead: false,
      } as BlueskyNotification);
      await flush();
      expect(invoke).toHaveBeenCalledTimes(1);
      first.resolve({ ok: true });
      await vi.waitFor(() => {
        expect(invoke.mock.calls.filter(([event]) => event === "api")).toHaveLength(2);
        expect(store.currentNotificationUnreadCount).toBe(0);
      });
    } finally {
      stop();
    }
  });
});

describe("request isolation and platform payloads", () => {
  it.each(platforms)("sends the expected %s read marker", async (type) => {
    const { store, timeline } = setup(type);
    await store.markCurrentNotificationsAsRead();
    const payload = invoke.mock.calls.find(([event]) => event === "api")![1];
    if (type === "bluesky")
      expect(payload).toEqual({
        method: "bluesky:updateSeenNotifications",
        did: "did:plc:a",
        seenAt: timeline.lastReadNotificationAt,
      });
    else
      expect(payload).toEqual({
        method: type === "misskey" ? "misskey:markAllNotificationsAsRead" : "mastodon:updateNotificationMarker",
        instanceUrl: "https://a.example",
        token: "token-a",
        ...(type === "mastodon" ? { notificationId: "10" } : {}),
      });
  });
  it("does not roll back the destination when the source fails", async () => {
    const { timeline: a, store } = setup("bluesky");
    const { timeline: b } = setup("mastodon", "b", false);
    const first = deferred();
    invoke.mockReturnValueOnce(first.promise);
    const readA = store.markCurrentNotificationsAsRead();
    a.available = false;
    b.available = true;
    expect(await store.markCurrentNotificationsAsRead()).toBe(true);
    first.resolve({ ok: false, error: { message: "offline" } });
    expect(await readA).toBe(false);
    expect(store.getNotificationUnreadCount("a")).toBe(1);
    expect(store.getNotificationUnreadCount("b")).toBe(0);
  });
  it("handles an invalid notification timestamp with a valid read request", async () => {
    const { store, timeline } = setup("bluesky");
    (timeline.notifications[0] as BlueskyNotification).indexedAt = "invalid";
    expect(await store.markCurrentNotificationsAsRead()).toBe(true);
    expect(Number.isFinite(Date.parse(timeline.lastReadNotificationAt!))).toBe(true);
    expect(store.currentNotificationUnreadCount).toBe(0);
  });
});

it("does not start another automatic request after the page is disposed", async () => {
  const { root, store, timeline } = setup("bluesky");
  root.settings.notifications.markAsRead = "onOpen";
  const first = deferred();
  invoke.mockReturnValueOnce(first.promise);
  const stop = useNotificationReadSync();
  store.addNewNotification({
    ...timeline.notifications[0],
    uri: "at://did:plc:a/app.bsky.feed.like/new",
    indexedAt: new Date(Date.now() + 1000).toISOString(),
    isRead: false,
  } as BlueskyNotification);
  await flush();
  stop();
  first.resolve({ ok: true });
  await flush();
  expect(invoke.mock.calls.filter(([event]) => event === "api")).toHaveLength(1);
  expect(store.currentNotificationUnreadCount).toBe(1);
});

describe("newly published posts", () => {
  const note = (id: string, minute: string, text = id) =>
    ({ id, createdAt: "2026-12-07T00:" + minute + ":00Z", text }) as import("@shared/types/misskey").MisskeyNote;

  it("keeps the diff cursor on server posts and adopts the fetched item and order", () => {
    const { timeline, store } = setup("misskey");
    timeline.channel = "misskey:homeTimeline";
    timeline.posts = [note("old", "01")];
    const post = note("mine", "03");
    store.insertPublishedPost({
      context: { userId: "a", instanceId: "a", mode: "post" },
      platform: "misskey",
      id: post.id,
      post,
    });
    expect(timeline.posts.map(({ id }) => id)).toEqual(["mine", "old"]);
    expect(store.newestServerPostId()).toBe("old");
    store.mergeFetchedPosts([note("newer", "04"), note("mine", "03", "server"), note("in-between", "02")]);
    expect(timeline.posts.map(({ id }) => id)).toEqual(["newer", "mine", "in-between", "old"]);
    expect(timeline.posts[1]).toMatchObject({ text: "server" });
    expect(store.newestServerPostId()).toBe("newer");
  });

  it("deduplicates a queued local post while readmore is active and rejects insertions to another account or notifications", () => {
    const { timeline, store } = setup("misskey");
    timeline.posts = [note("old", "01")];
    timeline.readmoreLocked = true;
    const post = note("mine", "03");
    const receipt = {
      context: { userId: "a", instanceId: "a", mode: "post" },
      platform: "misskey",
      id: post.id,
      post,
    } as const;
    store.insertPublishedPost(receipt);
    timeline.channel = "misskey:homeTimeline";
    store.insertPublishedPost({ ...receipt, context: { ...receipt.context, userId: "foreign" } });
    expect(timeline.pendingNewPosts).toEqual([]);
    store.insertPublishedPost(receipt);
    expect(timeline.pendingNewPosts).toEqual([post]);
    store.mergeFetchedPosts([note("mine", "03", "server"), note("new", "02")]);
    expect(timeline.posts.map(({ id }) => id)).toEqual(["old"]);
    expect(timeline.pendingNewPosts.map(({ id }) => id)).toEqual(["mine", "new"]);
    store.applyPendingNewPosts();
    expect(timeline.posts.map(({ id }) => id)).toEqual(["mine", "new", "old"]);
  });
});
