import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { effectScope, type EffectScope } from "vue";
import type { InstanceStore, InstanceType } from "@shared/types/store";
import { useStore, type DotEPost, type TimelineStore } from ".";
import { useTimelineStore } from "./timeline";
import { useMastodonStore } from "./mastodon";
import { useMisskeyStore } from "./misskey";
import { useTimelineReadmore } from "@/composables/useTimelineReadmore";
import { resolveNotificationId } from "@/utils/notifications";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/utils/ipc", () => ({ ipcInvoke: invoke }));
const scopes: EffectScope[] = [];
beforeEach(() => {
  setActivePinia(createPinia());
  invoke.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  scopes.splice(0).forEach((scope) => scope.stop());
  vi.restoreAllMocks();
});

function setup(type: InstanceType, notifications = false) {
  const root = useStore();
  root.instances = [1, 2].map((id) => ({
    id: String(id),
    type,
    url: `https://${id}.example.test`,
    name: String(id),
  })) as InstanceStore[];
  root.users = ["alice", "bob"].map((id, index) => ({
    id,
    instanceId: String(index + 1),
    token: `${id}-token`,
    name: id,
    avatarUrl: "",
    blueskySession: {
      did: `did:plc:${id}`,
      handle: `${id}.test`,
      pdsUrl: `https://${index + 1}.example.test`,
      authorizationServer: "https://auth.test",
      scope: "atproto",
      tokenType: "DPoP",
      active: true,
    },
  }));
  const feed = (id: string) => ({
    id: `at://did:plc:author/app.bsky.feed.post/${id}`,
    post: {
      uri: `at://did:plc:author/app.bsky.feed.post/${id}`,
      cid: "cid",
      author: { did: "did:plc:author", handle: "author.test" },
      record: { $type: "app.bsky.feed.post", text: id, createdAt: "2026-10-19T00:00:00Z" },
      indexedAt: "2026-10-19T00:00:00Z",
      viewer: {},
    },
  });
  const item = (id: string) =>
    type === "bluesky" ? feed(id) : { id, user: { username: "bob" }, account: { username: "bob" } };
  const notification = {
    id: "notification",
    uri: "at://did:plc:author/app.bsky.feed.post/note",
    cid: "cid",
    reason: "like",
    author: { did: "did:plc:author", handle: "author.test" },
    record: {},
    indexedAt: "2026-10-19T00:00:00Z",
    isRead: false,
  };
  root.timelines = ["alice", "bob"].map((id, index) => ({
    id: `${id}-timeline`,
    userId: id,
    channel: `${type}:${notifications ? "notifications" : "homeTimeline"}`,
    options: {},
    available: index === 0,
    updateInterval: 60000,
    posts: notifications ? [] : [item("existing")],
    notifications: notifications ? [{ ...notification, id: "existing-notification" }] : [],
    pendingNewPosts: [],
    readmoreLocked: false,
    bluesky: { cursor: "initial" },
  })) as TimelineStore[];
  const timeline = useTimelineStore();
  const scope = effectScope();
  scopes.push(scope);
  const pagination = scope.run(() => useTimelineReadmore())!;
  let resolve!: (value: unknown) => void;
  invoke.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const response = notifications ? [notification] : [item("forged-bob-delete-id")];
  const complete = (ok = true) =>
    resolve(
      ok
        ? {
            ok: true,
            data:
              type === "bluesky"
                ? { [notifications ? "notifications" : "feed"]: response, cursor: "response-cursor" }
                : response,
          }
        : { ok: false, error: { message: "old failure" } },
    );
  const diff = () => (type === "mastodon" ? useMastodonStore().fetchDiffPosts() : useMisskeyStore().fetchDiffPosts());
  return { root, timeline, pagination, complete, diff };
}

describe("timeline response provenance", () => {
  it.each(["mastodon", "misskey", "bluesky"] as const)(
    "rejects an initial %s response after the same timeline is reassigned",
    async (type) => {
      const { root, timeline, complete } = setup(type);
      const pending = timeline.fetchInitialPosts();
      root.timelines[0].userId = "bob";
      const before = JSON.stringify(root.timelines);
      complete();
      await pending;
      expect(JSON.stringify(root.timelines)).toBe(before);
    },
  );

  it.each(["mastodon", "misskey"] as const)(
    "discards a %s diff after credentials change without switching timeline IDs",
    async (type) => {
      const { root, complete, diff } = setup(type);
      const pending = diff();
      root.users[0].token = "new-credentials";
      const before = JSON.stringify(root.timelines);
      complete();
      await pending;
      expect(JSON.stringify(root.timelines)).toBe(before);
    },
  );
  it.each(["mastodon", "misskey"] as const)("discards a delayed %s diff after switching accounts", async (type) => {
    const { root, complete, diff } = setup(type);
    const pending = diff();
    root.timelines[0].available = false;
    root.timelines[1].available = true;
    const destination = JSON.stringify(root.timelines[1]);
    complete();
    await pending;
    expect(JSON.stringify(root.timelines[1])).toBe(destination);
    expect(root.errors).toEqual([]);
  });

  it.each(["mastodon", "misskey", "bluesky"] as const)(
    "leaves destination posts, pending queue, cursor and locks unchanged after a delayed %s page",
    async (type) => {
      const { root, pagination, complete } = setup(type);
      const pending = pagination.readmore();
      root.timelines[0].available = false;
      root.timelines[1].available = true;
      const destination = JSON.stringify(root.timelines[1]);
      complete();
      await pending;
      expect(JSON.stringify(root.timelines[1])).toBe(destination);
      expect(root.errors).toEqual([]);
      expect(pagination.loading.value).toBe(false);
    },
  );

  it.each(["misskey", "bluesky"] as const)(
    "does not copy delayed %s notifications or cursors to a different account",
    async (type) => {
      const { root, pagination, complete } = setup(type, true);
      const pending = pagination.readmore();
      root.timelines[0].available = false;
      root.timelines[1].available = true;
      const destination = JSON.stringify(root.timelines[1]);
      complete();
      await pending;
      expect(JSON.stringify(root.timelines[1])).toBe(destination);
    },
  );

  for (const mutation of ["account", "token", "origin", "did", "options", "channel", "removed", "replaced"] as const) {
    it.each(["mastodon", "misskey", "bluesky"] as const)(
      `rejects %s pagination after ${mutation} changes even when the timeline ID is reused`,
      async (type) => {
        const { root, pagination, complete } = setup(type);
        const pending = pagination.readmore();
        const target = root.timelines[0];
        switch (mutation) {
          case "account":
            target.userId = "bob";
            break;
          case "token":
            root.users[0].token = "replaced-token";
            break;
          case "origin":
            root.instances[0].url = "https://replacement.test";
            break;
          case "did":
            root.users[0].blueskySession!.did = "did:plc:replacement";
            break;
          case "options":
            target.options.query = "replacement";
            break;
          case "channel":
            target.channel = `${type}:notifications`;
            break;
          case "removed":
            root.timelines.shift();
            root.timelines[0].available = true;
            break;
          case "replaced":
            root.timelines[0] = { ...target, posts: [], pendingNewPosts: [] };
            break;
        }
        const before = JSON.stringify(root.timelines);
        complete();
        await pending;
        expect(JSON.stringify(root.timelines)).toBe(before);
        expect(root.errors).toEqual([]);
      },
    );
  }

  it.each(["mastodon", "misskey", "bluesky"] as const)(
    "preserves ordinary %s pagination and owns its loading state",
    async (type) => {
      const { root, pagination, complete } = setup(type);
      const pending = pagination.readmore();
      complete();
      await pending;
      expect(root.timelines[0].posts).toHaveLength(2);
      expect(root.timelines[1].posts).toHaveLength(1);
      expect(pagination.loading.value).toBe(false);
      if (type === "bluesky") expect(root.timelines[0].bluesky?.cursor).toBe("response-cursor");
    },
  );

  it.each(["mastodon", "misskey"] as const)("preserves %s diff ordering and queue behavior", async (type) => {
    for (const locked of [false, true]) {
      const { root, complete, diff } = setup(type);
      root.timelines[0].readmoreLocked = locked;
      const pending = diff();
      complete();
      await pending;
      expect(root.timelines[0].posts).toHaveLength(locked ? 1 : 2);
      expect(root.timelines[0].pendingNewPosts).toHaveLength(locked ? 1 : 0);
      expect(root.timelines[1].posts).toHaveLength(1);
    }
  });

  it("does not let an old readmore failure flush a replacement timeline's pending posts", async () => {
    const { root, pagination, complete } = setup("mastodon");
    const pending = pagination.readmore();
    root.timelines[0].available = false;
    root.timelines[1].available = true;
    root.timelines[1].pendingNewPosts = [{ id: "queued" }] as TimelineStore["pendingNewPosts"];
    root.timelines[1].readmoreLocked = true;
    const destination = JSON.stringify(root.timelines[1]);
    complete(false);
    await pending;
    expect(JSON.stringify(root.timelines[1])).toBe(destination);
    expect(root.errors).toEqual([]);
  });
});

describe("live updates and pagination", () => {
  for (const type of ["misskey", "mastodon"] as const) {
    it.each(["older-first", "refresh-first"] as const)(
      "keeps " + type + " notifications, read marker and older cursor in order (%s)",
      async (order) => {
        const { timeline, pagination } = setup(type, true);
        /** Build descending server pages with dates matching their IDs. */
        const page = (...ids: number[]) =>
          ids.map((n) => {
            const at = new Date(Date.UTC(2025, 1, 1) + n * 1000).toISOString();
            return type === "mastodon"
              ? { id: String(n), created_at: at, type: "follow", account: {} }
              : { id: String(n), createdAt: at, type: "follow", user: {} };
          }) as TimelineStore["notifications"];
        timeline.setNotifications(page(103, 102));
        let finish!: (response: unknown) => void;
        const response = new Promise((resolve) => {
          finish = resolve;
        });
        let releaseOlder!: () => void;
        const olderGate = new Promise<void>((resolve) => {
          releaseOlder = resolve;
        });
        invoke.mockImplementation(async (event, p) => {
          if (event === "db:set-timeline") return p;
          if (p.method.endsWith("getNotificationMarker"))
            return { ok: true, data: { notifications: { last_read_id: "100" } } };
          if (!p.method.endsWith("getNotifications")) return { ok: true, data: {} };
          if (!p.untilId) return response;
          await olderGate;
          return { ok: true, data: p.untilId === "102" ? page(101, 100) : page(99, 98) };
        });
        const refresh = timeline.fetchDiffPosts();
        const older = pagination.readmore();
        if (order === "older-first") {
          releaseOlder();
          await older;
        }
        finish({ ok: true, data: page(104, 103) });
        await refresh;
        releaseOlder();
        await older;
        expect(timeline.current?.notifications.map(resolveNotificationId)).toEqual(["104", "103", "102", "101", "100"]);
        await timeline.markCurrentNotificationsAsRead();
        expect(timeline.current?.lastReadNotificationId).toBe("104");
        expect(timeline.currentNotificationUnreadCount).toBe(0);
        await pagination.readmore();
        expect(invoke).toHaveBeenLastCalledWith("api", expect.objectContaining({ untilId: "100" }));
        expect(timeline.current?.notifications.slice(-2)).toMatchObject([{ id: "99" }, { id: "98" }]);
      },
    );
  }
  it.each(["misskey", "mastodon"] as const)(
    "merges %s live updates with initial and overlapping pages",
    async (type) => {
      const { timeline } = setup(type);
      let finish!: (result: unknown) => void;
      invoke.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const initial = timeline.fetchInitialPosts();
      timeline.addNewPost({ id: "102" } as DotEPost);
      finish({ ok: true, data: [{ id: "101" }] });
      await initial;
      expect(timeline.current?.posts.map(({ id }) => id)).toEqual(["102", "101"]);
      const newer = timeline.fetchDiffPosts();
      timeline.addNewPost({ id: "104" } as DotEPost);
      timeline.addNewPost({ id: "105" } as DotEPost);
      finish({ ok: true, data: [{ id: "104" }, { id: "103" }] });
      await newer;
      expect(timeline.current?.posts.map(({ id }) => id)).toEqual(["105", "104", "103", "102", "101"]);
      expect(timeline.newestServerPostId()).toBe("105");
    },
  );

  it.each(["misskey", "mastodon"] as const)(
    "retries an empty %s timeline without concurrent initial loads",
    async (type) => {
      const { timeline, root, complete } = setup(type);
      root.timelines[0].posts = [];
      const first = timeline.fetchInitialPosts();
      await timeline.fetchDiffPosts();
      expect(invoke).toHaveBeenCalledOnce();
      complete(false);
      await first;
      invoke.mockResolvedValue({ ok: true, data: [] });
      await timeline.fetchDiffPosts();
      expect(timeline.current?.initialLoadState).toBe("ready");
      invoke.mockResolvedValue({ ok: true, data: [{ id: "new" }] });
      await timeline.fetchDiffPosts();
      expect(timeline.current?.posts[0].id).toBe("new");
    },
  );

  it("loads older Mastodon notifications into the notification list and stops on a repeated page", async () => {
    const { pagination, timeline } = setup("mastodon", true);
    invoke.mockResolvedValue({ ok: true, data: [{ id: "100", created_at: "2026-12-01T00:00:00Z" }] });
    timeline.setNotifications([
      { id: "101", created_at: "2026-12-02T00:00:00Z" },
    ] as import("@/types/mastodon").MastodonNotification[]);
    await pagination.readmore();
    await pagination.readmore();
    expect(invoke.mock.calls.map(([, params]) => params.untilId)).toEqual(["101", "100"]);
    expect(timeline.current?.posts).toEqual([]);
    expect(timeline.current?.notifications).toHaveLength(2);
    expect(pagination.canReadmore.value).toBe(false);
  });

  it.each(["misskey", "mastodon"] as const)("loads inactive %s account choices using its credentials", async (type) => {
    setup(type);
    invoke.mockResolvedValue({ ok: true, data: [] });
    if (type === "mastodon") await useMastodonStore().getList("bob");
    else {
      await useMisskeyStore().getFollowedChannels("bob");
      await useMisskeyStore().getMyAntennas("bob");
      await useMisskeyStore().getUserLists("bob");
    }
    expect(invoke).toHaveBeenCalledTimes(type === "misskey" ? 3 : 1);
    for (const [, params] of invoke.mock.calls)
      expect(params).toMatchObject({ token: "bob-token", instanceUrl: "https://2.example.test" });
  });
});
