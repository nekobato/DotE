import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { InstanceStore, InstanceType } from "@shared/types/store";
import { useStore } from ".";
import { useTimelineStore } from "./timeline";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/utils/ipc", () => ({ ipcInvoke: invoke }));

beforeEach(() => {
  setActivePinia(createPinia());
  invoke.mockReset().mockResolvedValue({ ok: true, data: {} });
});

function setup(type: InstanceType, sourceIsNotifications: boolean, { switchWhileLoading = true } = {}) {
  const root = useStore();
  root.instances = [{ id: "instance", type, url: "https://example.test", name: "test" }] as InstanceStore[];
  root.users = [
    {
      id: "user",
      instanceId: "instance",
      token: "test",
      name: "test",
      avatarUrl: "",
      blueskySession: {
        did: "did:plc:test",
        handle: "test.example",
        pdsUrl: "https://example.test",
        authorizationServer: "https://example.test",
        scope: "atproto",
        tokenType: "DPoP",
        active: true,
      },
    },
  ];
  root.timelines = [
    {
      id: "source",
      userId: "user",
      channel: `${type}:${sourceIsNotifications ? "notifications" : "homeTimeline"}`,
      options: {},
      available: true,
      updateInterval: 60000,
      posts: [],
      notifications: [],
      pendingNewPosts: [],
      readmoreLocked: false,
    },
    {
      id: "destination",
      userId: "user",
      channel: `${type}:notifications`,
      options: {},
      available: false,
      updateInterval: 60000,
      posts: [],
      notifications: [],
      pendingNewPosts: [],
      readmoreLocked: false,
    },
  ];
  let resolve!: (result: unknown) => void;
  invoke.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const timeline = useTimelineStore();
  const pending = timeline.fetchInitialPosts();
  if (switchWhileLoading) {
    root.timelines[0].available = false;
    root.timelines[1].available = true;
  }
  return { root, pending, resolve };
}

describe("timeline fetch isolation", () => {
  it.each(["misskey", "mastodon", "bluesky"] as const)(
    "does not put a delayed %s home response into notifications",
    async (type) => {
      const { root, pending, resolve } = setup(type, false);
      resolve({ ok: true, data: type === "bluesky" ? { feed: [{ id: "post" }], cursor: "old" } : [{ id: "post" }] });
      await pending;
      expect(root.timelines[1].notifications).toEqual([]);
      expect(root.timelines[1].posts).toEqual([]);
      expect(root.timelines[1].bluesky?.cursor).toBeUndefined();
      expect(root.timelines[1].initialLoadState).toBeUndefined();
    },
  );

  it.each(["misskey", "mastodon", "bluesky"] as const)(
    "does not put delayed %s notifications into the destination",
    async (type) => {
      const { root, pending, resolve } = setup(type, true);
      resolve({
        ok: true,
        data:
          type === "bluesky" ? { notifications: [{ id: "notification" }], cursor: "old" } : [{ id: "notification" }],
      });
      await pending;
      expect(root.timelines[1].notifications).toEqual([]);
      expect(root.timelines[1].bluesky?.cursor).toBeUndefined();
      expect(root.timelines[1].initialLoadState).toBeUndefined();
    },
  );
});

describe("initial empty timeline responses", () => {
  it.each([
    ["misskey", false],
    ["mastodon", false],
    ["bluesky", false],
    ["misskey", true],
    ["mastodon", true],
    ["bluesky", true],
  ] as const)("marks an empty %s response ready (notifications: %s)", async (type, notifications) => {
    const { root, pending, resolve } = setup(type, notifications, { switchWhileLoading: false });
    const target = root.timelines[0];
    expect(target.initialLoadState).toBeUndefined();

    const data = type === "bluesky" ? { [notifications ? "notifications" : "feed"]: [] } : [];
    resolve({ ok: true, data });
    await pending;

    expect(target.initialLoadState).toBe("ready");
    expect(target.posts).toEqual([]);
    expect(target.notifications).toEqual([]);
  });

  it("does not mark a failed timeline ready", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { root, pending, resolve } = setup("mastodon", false, { switchWhileLoading: false });
      resolve({ ok: false, error: { message: "offline" } });
      await pending;
      expect(root.timelines[0].initialLoadState).toBe("error");
      expect(root.errors).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  });
});

it("reads the confirmed Bluesky post independently of the composer and leaves creation untouched", async () => {
  vi.useFakeTimers();
  try {
    const { root, pending, resolve } = setup("bluesky", false);
    resolve({ ok: true, data: { feed: [] } });
    await pending;
    root.timelines[0].available = true;
    root.timelines[1].available = false;
    const { usePublishedPostStore } = await import("./publishedPost");
    const publication = usePublishedPostStore();
    const uri = "at://did:plc:test/app.bsky.feed.post/new";
    const post = {
      uri,
      cid: "cid",
      author: { did: "did:plc:test", handle: "test.example" },
      indexedAt: "2026-12-07T01:02:00Z",
      record: { $type: "app.bsky.feed.post", text: "sent", createdAt: "2026-12-07T01:02:00Z" },
    };
    invoke
      .mockClear()
      .mockResolvedValueOnce({ ok: true, data: { posts: [] } })
      .mockResolvedValueOnce({ ok: true, data: { posts: [post] } });
    publication.receive({
      context: { userId: "user", instanceId: "instance", mode: "post" },
      platform: "bluesky",
      id: uri,
      timelineId: "source",
    });
    expect(publication.current).toMatchObject({ reflecting: true });
    expect(root.timelines[0].posts).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(publication.current).toMatchObject({ reflecting: false });
    expect(root.timelines[0].posts).toMatchObject([{ id: uri }]);
    expect(invoke.mock.calls).toEqual([
      ["api", { method: "bluesky:getPosts", did: "did:plc:test", uris: [uri] }],
      ["api", { method: "bluesky:getPosts", did: "did:plc:test", uris: [uri] }],
    ]);
    publication.dismiss("user");
  } finally {
    vi.useRealTimers();
  }
});
