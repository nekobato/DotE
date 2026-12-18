import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { effectScope } from "vue";
import type { AppBskyFeedDefs } from "@atproto/api";
import { useStream } from "@/composables/useStream";
import { useTimelineReadmore } from "@/composables/useTimelineReadmore";
import type { BlueskyFeedPost } from "@/types/bluesky";
import type { InstanceStore, User } from "@shared/types/store";
import { BLUESKY_RECONNECT_REQUIRED } from "@shared/bluesky-oauth";
import { useStore, type TimelineStore } from ".";
import { useBlueskyStore } from "./bluesky";
import { useTimelineStore } from "./timeline";
import { resolveBlueskyFeedItemId, withBlueskyFeedItemId } from "@/utils/bluesky";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/utils/ipc", () => ({ ipcInvoke: invoke }));
vi.mock("./mastodon", () => ({ useMastodonStore: () => ({}) }));
vi.mock("./misskey", () => ({ useMisskeyStore: () => ({}) }));

const postUri = "at://did:plc:author/app.bsky.feed.post/original";
const repostUri = "at://did:plc:alice/app.bsky.feed.repost/new";
const target = { userId: "alice", postUri };
const success = { ok: true, data: { uri: repostUri, cid: "repost-cid" } };
const failure = { ok: false, error: { type: "network", message: "offline" } };

const post = (repost?: string): AppBskyFeedDefs.PostView => ({
  uri: postUri,
  cid: "post-cid",
  author: { did: "did:plc:author", handle: "author.example" },
  record: { $type: "app.bsky.feed.post", text: "Hello", createdAt: "2026-10-01T00:00:00.000Z" },
  indexedAt: "2026-10-01T00:00:00.000Z",
  repostCount: 2,
  viewer: { ...(repost ? { repost } : {}), like: "like-record" },
});

const feed = (repost?: string) => withBlueskyFeedItemId({ post: post(repost) });

const repostFeed = (uri = repostUri, by = "did:plc:alice") =>
  withBlueskyFeedItemId({
    post: post(repostUri),
    reason: {
      $type: "app.bsky.feed.defs#reasonRepost",
      uri,
      cid: "repost-cid",
      by: { did: by, handle: "reposter.example" },
      indexedAt: "2026-10-02T00:00:00.000Z",
    },
  });

const account = (id: string): User => ({
  id,
  instanceId: "bluesky",
  name: id,
  token: "",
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

const home = (id: string, userId: string, available = false): TimelineStore => ({
  id,
  userId,
  channel: "bluesky:homeTimeline",
  options: {},
  available,
  updateInterval: 60000,
  posts: [feed()],
  notifications: [],
  pendingNewPosts: [],
  readmoreLocked: false,
});

const setup = () => {
  const root = useStore();
  root.users = [account("alice"), account("bob")];
  root.instances = [{ id: "bluesky", type: "bluesky", name: "Bluesky", url: "https://bsky.app" }] as InstanceStore[];
  root.timelines = [home("alice-home", "alice", true), home("alice-copy", "alice"), home("bob-home", "bob")];
  // The fixtures above contain only Bluesky home timelines.
  type BlueskyTestTimeline = Omit<TimelineStore, "posts" | "pendingNewPosts"> & {
    posts: BlueskyFeedPost[];
    pendingNewPosts: BlueskyFeedPost[];
  };
  return {
    root: root as Omit<typeof root, "timelines"> & { timelines: BlueskyTestTimeline[] },
    bluesky: useBlueskyStore(),
    timeline: useTimelineStore(),
  };
};

const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { resolve, promise };
};

beforeEach(() => {
  setActivePinia(createPinia());
  invoke.mockReset().mockResolvedValue(success);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("Bluesky home and notification refreshes", () => {
  it.each([10, 39, 40])("continues after the last displayed home post at limit %i", async (limit) => {
    const { root, timeline, bluesky } = setup();
    root.settings.maxPostCount = limit;
    const entries = Array.from({ length: 60 }, (_, i) => ({
      post: { ...post(), uri: postUri + i, indexedAt: new Date(Date.UTC(2026, 11, 17) - i * 1000).toISOString() },
    }));
    invoke.mockImplementation(async (_, { limit, cursor }) => {
      const start = Number(cursor ?? 0);
      return { ok: true, data: { feed: entries.slice(start, start + limit), cursor: String(start + limit) } };
    });
    await timeline.fetchInitialPosts();
    await bluesky.fetchOlderPosts("bluesky:homeTimeline");
    expect(root.timelines[0].posts.map(({ post }) => post.uri)).toEqual(
      entries.slice(0, limit + 20).map(({ post }) => post.uri),
    );
  });

  it.each(["bluesky:homeTimeline", "bluesky:notifications"] as const)(
    "keeps the current %s page when a poll finishes during readmore",
    async (channel) => {
      const { root, timeline } = setup();
      const active = root.timelines[0];
      active.channel = channel;
      const old = deferred();
      invoke.mockReturnValueOnce(old.promise);
      const pending = timeline.fetchInitialPosts();
      timeline.startReadmore();
      active.bluesky = { cursor: "older" };
      old.resolve({ ok: true, data: { feed: [], notifications: [], cursor: "newer" } });
      await pending;
      await timeline.fetchInitialPosts();
      expect(active.bluesky.cursor).toBe("older");
      expect(invoke).toHaveBeenCalledOnce();
      timeline.applyPendingNewPosts();
      invoke.mockResolvedValueOnce({ ok: true, data: { feed: [], notifications: [], cursor: "fresh" } });
      await timeline.fetchInitialPosts();
      expect(active.bluesky.cursor).toBe("fresh");
    },
  );

  it("ignores an older home response even if it arrives last", async () => {
    const { root, timeline } = setup();
    const old = deferred();
    invoke
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ ok: true, data: { feed: [feed()], cursor: "new" } });
    const pending = timeline.fetchInitialPosts();
    await timeline.fetchInitialPosts();
    old.resolve({ ok: true, data: { feed: [], cursor: "old" } });
    await pending;
    expect(root.timelines[0].posts).toHaveLength(1);
    expect(root.timelines[0].bluesky?.cursor).toBe("new");
  });
});

describe("Bluesky custom and search timelines", () => {
  const feedUri = "at://did:plc:author/app.bsky.feed.generator/picks";
  const numberedPost = (number: number) => ({ post: { ...post(), uri: `${postUri}-${number}` } });

  it.each(["bluesky:customFeed", "bluesky:search"] as const)(
    "loads post 11 next when %s displays only 10 posts initially",
    async (channel) => {
      const { root, bluesky, timeline } = setup();
      root.settings.maxPostCount = 10;
      root.timelines[0].channel = channel;
      root.timelines[0].options = channel === "bluesky:customFeed" ? { feedUri } : { query: "散歩" };
      const posts = Array.from({ length: 45 }, (_, index) => numberedPost(index + 1));
      invoke.mockImplementation(async (_channel, { limit, cursor }) => {
        const offset = Number(cursor ?? 0);
        const end = offset + limit;
        return {
          ok: true,
          data: { feed: posts.slice(offset, end), cursor: end < posts.length ? String(end) : undefined },
        };
      });

      await timeline.fetchInitialPosts();
      expect(root.timelines[0].posts.map(({ post }) => post.uri)).toEqual(
        posts.slice(0, 10).map(({ post }) => post.uri),
      );

      await bluesky.fetchOlderPosts(channel);
      expect(root.timelines[0].posts.map(({ post }) => post.uri)).toEqual(
        posts.slice(0, 30).map(({ post }) => post.uri),
      );
    },
  );

  it("keeps polling a paginated custom feed and preserves its posts and cursor through the final page", async () => {
    const { root } = setup();
    const target = root.timelines[0];
    target.channel = "bluesky:customFeed";
    target.options = { feedUri };
    const [newest, newer, first, second, third, last] = [6, 5, 1, 2, 3, 4].map(numberedPost);
    invoke
      .mockResolvedValueOnce({ ok: true, data: { feed: [first, second], cursor: "older" } })
      .mockResolvedValueOnce({ ok: true, data: { feed: [third], cursor: "last" } })
      .mockResolvedValueOnce({ ok: true, data: { feed: [newer, second, first], cursor: "new-head" } })
      .mockResolvedValueOnce({ ok: true, data: { feed: [last] } })
      .mockResolvedValueOnce({ ok: true, data: { feed: [newest, newer, first], cursor: "newer-head" } });

    vi.useFakeTimers();
    vi.stubGlobal("window", { setInterval });
    const scope = effectScope();
    try {
      const stream = scope.run(useStream)!;
      const pagination = scope.run(useTimelineReadmore)!;
      stream.initStream();
      await vi.advanceTimersByTimeAsync(0);
      await pagination.readmore();

      await vi.advanceTimersByTimeAsync(target.updateInterval);
      expect(target.posts.map(({ post }) => post.uri)).toEqual(
        [newer, first, second, third].map(({ post }) => post.uri),
      );
      expect(target.bluesky?.cursor).toBe("last");

      await pagination.readmore();
      expect(pagination.canReadmore.value).toBe(false);
      await vi.advanceTimersByTimeAsync(target.updateInterval);
      expect(target.posts.map(({ post }) => post.uri)).toEqual(
        [newest, newer, first, second, third, last].map(({ post }) => post.uri),
      );
      expect(pagination.canReadmore.value).toBe(false);
    } finally {
      scope.stop();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("starts a saved search without scheduling automatic updates", async () => {
    const { root, timeline } = setup();
    const target = root.timelines[0];
    target.channel = "bluesky:search";
    target.options = { query: "散歩" };
    const [first, refreshed] = [1, 2].map(numberedPost);
    invoke
      .mockResolvedValueOnce({ ok: true, data: { feed: [first] } })
      .mockResolvedValueOnce({ ok: true, data: { feed: [refreshed] } });

    const schedule = vi.fn();
    vi.stubGlobal("window", { setInterval: schedule });
    const scope = effectScope();
    try {
      scope.run(useStream)!.initStream();
      await vi.waitFor(() => expect(target.posts[0].id).toBe(first.post.uri));
      expect(schedule).not.toHaveBeenCalled();

      await timeline.fetchInitialPosts();
      expect(target.posts[0].id).toBe(refreshed.post.uri);
    } finally {
      scope.stop();
      vi.unstubAllGlobals();
    }
  });

  it("keeps the generator's order and appends unique items using the current cursor", async () => {
    const { root, bluesky, timeline } = setup();
    const feedUri = "at://did:plc:creator/app.bsky.feed.generator/photos";
    root.timelines[0].channel = "bluesky:customFeed";
    root.timelines[0].options = { feedUri };
    const rankedFirst = feed();
    const rankedSecond = { post: { ...post(), uri: postUri + "2", indexedAt: "2026-11-03T00:00:00.000Z" } };
    const next = { post: { ...post(), uri: postUri + "3" } };
    invoke
      .mockResolvedValueOnce({ ok: true, data: { feed: [rankedFirst, rankedSecond], cursor: "next-page" } })
      .mockResolvedValueOnce({ ok: true, data: { feed: [rankedSecond, next], cursor: "next-page" } });

    await timeline.fetchInitialPosts();
    await bluesky.fetchOlderPosts("bluesky:customFeed");
    await bluesky.fetchOlderPosts("bluesky:customFeed");

    expect(root.timelines[0].posts.map((item) => item.post.uri)).toEqual([postUri, postUri + "2", postUri + "3"]);
    expect(root.timelines[0].bluesky?.cursor).toBeUndefined();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenNthCalledWith(2, "api", {
      method: "bluesky:getCustomFeed",
      feed: feedUri,
      did: "did:plc:alice",
      limit: 20,
      cursor: "next-page",
    });
  });

  it("preserves the results and cursor when a saved search's next page fails", async () => {
    const { root, bluesky, timeline } = setup();
    root.timelines[0].channel = "bluesky:search";
    root.timelines[0].options = { query: "散歩", searchSort: "top" };
    invoke
      .mockResolvedValueOnce({ ok: true, data: { feed: [feed()], cursor: "next-page" } })
      .mockResolvedValueOnce(failure);

    await timeline.fetchInitialPosts();
    await bluesky.fetchOlderPosts("bluesky:search");

    expect(root.timelines[0].posts).toHaveLength(1);
    expect(root.timelines[0].bluesky).toEqual({
      cursor: "next-page",
      discoveryLoaded: true,
      discoveryError: "次の投稿を取得できませんでした",
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "api", {
      method: "bluesky:searchPosts",
      query: "散歩",
      sort: "top",
      did: "did:plc:alice",
      limit: 20,
      cursor: "next-page",
    });
  });

  it("saves the same account's search once without clearing the current timeline", async () => {
    const { root, bluesky } = setup();
    const saved = deferred();
    invoke.mockReturnValueOnce(saved.promise);
    const search = { query: "散歩", sort: "top" } as const;
    const first = bluesky.saveDiscoveryTimeline("alice", search);
    const second = bluesky.saveDiscoveryTimeline("alice", search);
    expect(invoke).toHaveBeenCalledTimes(1);
    saved.resolve({
      id: "search",
      userId: "alice",
      channel: "bluesky:search",
      options: { query: "散歩", searchSort: "top" },
      updateInterval: 0,
      available: false,
    });
    await expect(Promise.all([first, second])).resolves.toEqual(["search", "search"]);
    await expect(bluesky.saveDiscoveryTimeline("alice", search)).resolves.toBe("search");
    expect(root.timelines[0].posts).toHaveLength(1);
    expect(root.timelines.filter((timeline) => timeline.id === "search")).toHaveLength(1);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe("Bluesky reconnection", () => {
  const expired = { ok: false, error: { type: "http", status: 401, code: BLUESKY_RECONNECT_REQUIRED } };

  it("marks only the timeline account for reconnect and stops polling it until reauthorized", async () => {
    const { root, bluesky, timeline } = setup();
    invoke.mockResolvedValueOnce(expired);

    await timeline.fetchInitialPosts();
    await timeline.fetchInitialPosts();

    expect(bluesky.needsReconnect(root.users[0])).toBe(true);
    expect(bluesky.needsReconnect(root.users[1])).toBe(false);
    expect(root.errors).toEqual([]);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("api", {
      method: "bluesky:getTimeline",
      did: "did:plc:alice",
      limit: 40,
    });
  });

  it("preserves generic timeline errors and leaves connectivity failures eligible for retry", async () => {
    const { root, bluesky, timeline } = setup();
    invoke.mockResolvedValueOnce(failure);

    await timeline.fetchInitialPosts();

    expect(bluesky.needsReconnect(root.users[0])).toBe(false);
    expect(root.errors).toEqual([{ message: "Blueskyのタイムラインを取得できませんでした" }]);
  });

  it("detects a disconnected account from settings and updates the same account after retry", async () => {
    const { root, bluesky } = setup();
    const alice = root.users[0];
    invoke.mockResolvedValueOnce(expired);
    await bluesky.checkSession(alice);
    expect(bluesky.needsReconnect(alice)).toBe(true);

    invoke.mockResolvedValueOnce(failure);
    expect(await bluesky.reconnect(alice.id)).toBe(false);
    expect(bluesky.needsReconnect(alice)).toBe(true);
    expect(bluesky.reconnectFailed(alice.id)).toBe(true);

    const newSession = { ...alice.blueskySession!, expiresAt: "2026-12-02T00:00:00.000Z" };
    const authorization = deferred();
    invoke.mockReturnValueOnce(authorization.promise);
    const pending = bluesky.reconnect(alice.id);
    expect(bluesky.reconnectingUserId).toBe(alice.id);
    expect(await bluesky.reconnect(alice.id)).toBe(false);
    authorization.resolve({ ok: true, data: newSession });
    expect(await pending).toBe(true);

    expect(invoke.mock.calls).toEqual([
      ["api", { method: "bluesky:checkSession", did: "did:plc:alice" }],
      ["api", { method: "bluesky:reconnect", userId: "alice" }],
      ["api", { method: "bluesky:reconnect", userId: "alice" }],
    ]);
    expect(root.users.map((user) => user.id)).toEqual(["alice", "bob"]);
    expect(root.timelines.map((entry) => entry.userId)).toEqual(["alice", "alice", "bob"]);
    expect(alice.blueskySession).toEqual(newSession);
    expect(bluesky.needsReconnect(alice)).toBe(false);
    expect(bluesky.reconnectFailed(alice.id)).toBe(false);
    expect(bluesky.reconnectingUserId).toBeUndefined();
  });

  it("ignores a delayed session check that predated successful reauthorization", async () => {
    const { root, bluesky } = setup();
    const check = deferred();
    invoke
      .mockReturnValueOnce(check.promise)
      .mockResolvedValueOnce({ ok: true, data: { ...root.users[0].blueskySession } });
    const checking = bluesky.checkSession(root.users[0]);

    expect(await bluesky.reconnect("alice")).toBe(true);
    check.resolve(expired);
    await checking;
    expect(bluesky.needsReconnect(root.users[0])).toBe(false);
  });
});

describe("Bluesky native repost actions", () => {
  it("reposts immediately, updates every copy for the account, and inserts one activity", async () => {
    const { root, bluesky } = setup();
    const pendingCopy = feed();
    root.timelines[1].pendingNewPosts.push(pendingCopy);
    expect(await bluesky.createRepost({ userId: "alice", timelineId: "alice-home", post: post() })).toBe(true);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("api", {
      method: "bluesky:createRepost",
      did: "did:plc:alice",
      uri: postUri,
      cid: "post-cid",
    });
    for (const timeline of root.timelines.slice(0, 2)) {
      const original = timeline.posts.find((entry) => entry.id === postUri)!;
      expect(original.post.viewer).toEqual({ repost: repostUri, like: "like-record" });
      expect(original.post.repostCount).toBe(3);
    }
    expect(pendingCopy.post.repostCount).toBe(3);
    expect(root.timelines[0].posts).toHaveLength(2);
    expect(root.timelines[0].posts[0].reason).toMatchObject({ uri: repostUri, by: { did: "did:plc:alice" } });
    expect(root.timelines[0].posts[0].post.repostCount).toBe(3);
    expect(root.timelines[2].posts[0].post.viewer?.repost).toBeUndefined();
    expect(bluesky.repostUriFor(target)).toBe(repostUri);
    expect(bluesky.isRepostPending(target)).toBe(false);
  });

  it("does not increment shared PostView objects more than once", async () => {
    const { root, bluesky } = setup();
    const sharedPost = post();
    root.timelines[0].posts = [withBlueskyFeedItemId({ post: sharedPost })];
    root.timelines[1].posts = [withBlueskyFeedItemId({ post: sharedPost })];
    await bluesky.createRepost({ userId: "alice", post: sharedPost });
    expect(sharedPost.repostCount).toBe(3);
    expect(root.timelines[0].posts[0].post.repostCount).toBe(3);
  });

  it.each([undefined, repostUri])(
    "uses refreshed counts and avoids double-counting a server-confirmed repost while awaiting success (%s)",
    async (serverRepost) => {
      const { root, bluesky } = setup();
      const request = deferred();
      invoke.mockReturnValueOnce(request.promise);
      const action = bluesky.createRepost({ userId: "alice", timelineId: "alice-home", post: post() });
      const refreshedPost = post(serverRepost);
      refreshedPost.repostCount = 5;
      root.timelines[0].posts = [withBlueskyFeedItemId({ post: refreshedPost })];
      request.resolve(success);
      await action;
      const expectedCount = serverRepost ? 5 : 6;
      for (const timeline of root.timelines.slice(0, 2)) {
        expect(timeline.posts.every((entry) => entry.post.repostCount === expectedCount)).toBe(true);
      }
    },
  );

  it("keeps delayed success bound to the account and timeline selected before the request", async () => {
    const { root, bluesky, timeline } = setup();
    const request = deferred();
    invoke.mockReturnValueOnce(request.promise);
    const action = bluesky.createRepost({ userId: "alice", timelineId: "alice-home", post: post() });
    root.timelines[0].available = false;
    root.timelines[2].available = true;
    expect(timeline.currentUser?.id).toBe("bob");
    request.resolve(success);
    expect(await action).toBe(true);
    expect(root.timelines[0].posts).toHaveLength(2);
    expect(root.timelines[2].posts).toEqual([feed()]);
    expect(invoke.mock.calls[0][1].did).toBe("did:plc:alice");
  });

  it("does not apply an old account's response after its stored DID has changed", async () => {
    const { root, bluesky } = setup();
    const request = deferred();
    invoke.mockReturnValueOnce(request.promise);
    const action = bluesky.createRepost({ userId: "alice", post: post() });
    root.users[0].blueskySession!.did = "did:plc:replacement";
    request.resolve(success);
    await action;
    expect(root.timelines[0].posts).toEqual([feed()]);
    expect(bluesky.repostUriFor(target)).toBeUndefined();
    expect(bluesky.isRepostPending(target)).toBe(false);
  });

  it("suppresses duplicate and opposite actions during an in-flight request", async () => {
    const { bluesky } = setup();
    const request = deferred();
    invoke.mockReturnValueOnce(request.promise);
    const action = bluesky.createRepost({ userId: "alice", post: post() });
    expect(bluesky.isRepostPending(target)).toBe(true);
    expect(await bluesky.createRepost({ userId: "alice", post: post() })).toBe(false);
    expect(await bluesky.deleteRepost({ ...target, repostUri })).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(1);
    request.resolve(success);
    await action;
    expect(bluesky.isRepostPending(target)).toBe(false);
  });

  it("allows the same post to be reposted independently by a second account", async () => {
    const { root, bluesky } = setup();
    const request = deferred();
    invoke.mockReturnValueOnce(request.promise);
    const action = bluesky.createRepost({ userId: "alice", post: post() });
    invoke.mockResolvedValueOnce({ ok: true, data: { uri: "bob-repost", cid: "bob-cid" } });
    expect(await bluesky.createRepost({ userId: "bob", post: post() })).toBe(true);
    expect(root.timelines[2].posts[0].post.viewer?.repost).toBe("bob-repost");
    request.resolve(success);
    await action;
    expect(root.timelines[0].posts[0].post.viewer?.repost).toBe(repostUri);
  });

  it("queues the local repost when the original timeline is locked for readmore", async () => {
    const { root, bluesky } = setup();
    root.timelines[0].readmoreLocked = true;
    await bluesky.createRepost({ userId: "alice", timelineId: "alice-home", post: post() });
    expect(root.timelines[0].posts).toHaveLength(1);
    expect(root.timelines[0].pendingNewPosts).toHaveLength(1);
    expect(root.timelines[0].pendingNewPosts[0].reason).toMatchObject({ uri: repostUri });
  });

  it.each([failure, { ok: true, data: {} }])("preserves posts on a failed or malformed response", async (response) => {
    const { root, bluesky } = setup();
    const before = JSON.stringify(root.timelines);
    invoke.mockResolvedValueOnce(response);
    expect(await bluesky.createRepost({ userId: "alice", post: post() })).toBe(false);
    expect(JSON.stringify(root.timelines)).toBe(before);
    expect(root.errors).toHaveLength(1);
    expect(bluesky.repostUriFor(target)).toBeUndefined();
    expect(bluesky.isRepostPending(target)).toBe(false);
  });

  it("releases the guard on bridge rejection and allows retry", async () => {
    const { root, bluesky } = setup();
    invoke.mockRejectedValueOnce(new Error("bridge failed"));
    expect(await bluesky.createRepost({ userId: "alice", post: post() })).toBe(false);
    expect(root.timelines[0].posts).toEqual([feed()]);
    expect(bluesky.isRepostPending(target)).toBe(false);
    expect(await bluesky.createRepost({ userId: "alice", post: post() })).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("does not create a second record for an already reposted post", async () => {
    const { root, bluesky } = setup();
    root.timelines[0].posts = [feed(repostUri)];
    expect(await bluesky.createRepost({ userId: "alice", post: post(repostUri) })).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
    expect(root.timelines[0].posts[0].post.repostCount).toBe(2);
  });

  it("hydrates notification records before creating a repost", async () => {
    const { bluesky } = setup();
    const notificationPost = post();
    delete notificationPost.viewer;
    invoke.mockResolvedValueOnce({ ok: true, data: { posts: [post()] } });
    expect(await bluesky.createRepost({ userId: "alice", post: notificationPost })).toBe(true);
    expect(invoke.mock.calls.map(([, args]) => args.method)).toEqual(["bluesky:getPosts", "bluesky:createRepost"]);
    expect(invoke.mock.calls[0][1]).toEqual({ method: "bluesky:getPosts", did: "did:plc:alice", uris: [postUri] });
  });

  it.each([undefined, "at://did:plc:alice/app.bsky.feed.repost/other-client"])(
    "rehydrates notification counts and viewer state after unreposting (%s)",
    async (serverRepost) => {
      const { root, bluesky } = setup();
      root.timelines.push({
        ...home("alice-notifications", "alice"),
        channel: "bluesky:notifications",
        posts: [],
        pendingNewPosts: [],
      });
      const notificationPost = { ...post(), repostCount: 0 };
      delete notificationPost.viewer;
      const action = { userId: "alice", timelineId: "alice-notifications", post: notificationPost };
      invoke.mockResolvedValueOnce({ ok: true, data: { posts: [post()] } });
      expect(await bluesky.createRepost(action)).toBe(true);
      expect(await bluesky.deleteRepost({ ...target, repostUri })).toBe(true);
      expect(bluesky.repostUriFor(target)).toBeNull();

      invoke
        .mockClear()
        .mockImplementation(async (_event, args) =>
          args.method === "bluesky:getPosts"
            ? { ok: true, data: { posts: [{ ...post(serverRepost), repostCount: 12 }] } }
            : success,
        );
      expect(await bluesky.createRepost(action)).toBe(true);
      expect(invoke.mock.calls.map(([, args]) => args.method)).toEqual(
        serverRepost ? ["bluesky:getPosts"] : ["bluesky:getPosts", "bluesky:createRepost"],
      );
      const expectedCount = serverRepost ? 12 : 13;
      for (const timeline of root.timelines.slice(0, 2)) {
        expect(timeline.posts.every((entry) => entry.post.repostCount === expectedCount)).toBe(true);
      }
      expect(bluesky.repostUriFor(target)).toBe(serverRepost ?? repostUri);
      expect(root.timelines[2].posts).toEqual([feed()]);
    },
  );

  it("preserves the cached unreposted state when notification rehydration fails", async () => {
    const { root, bluesky } = setup();
    root.timelines[0].posts = [feed(repostUri)];
    expect(await bluesky.deleteRepost({ ...target, repostUri })).toBe(true);
    const before = JSON.stringify(root.timelines);
    const notificationPost = { ...post(), repostCount: 0 };
    delete notificationPost.viewer;
    invoke.mockClear().mockResolvedValueOnce(failure);

    expect(await bluesky.createRepost({ userId: "alice", post: notificationPost })).toBe(false);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("api", {
      method: "bluesky:getPosts",
      did: "did:plc:alice",
      uris: [postUri],
    });
    expect(JSON.stringify(root.timelines)).toBe(before);
    expect(bluesky.repostUriFor(target)).toBeNull();
    expect(bluesky.isRepostPending(target)).toBe(false);
  });

  it("exposes the existing repost record found while hydrating a notification without reposting again", async () => {
    const { root, bluesky } = setup();
    const notificationPost = post();
    delete notificationPost.viewer;
    invoke.mockResolvedValueOnce({ ok: true, data: { posts: [{ ...post(repostUri), repostCount: 9 }] } });
    expect(await bluesky.createRepost({ userId: "alice", post: notificationPost })).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(root.timelines[0].posts[0].post.repostCount).toBe(9);
    expect(bluesky.repostUriFor(target)).toBe(repostUri);
  });

  it.each([failure, { ok: true, data: { posts: [] } }])(
    "does not repost when notification hydration fails",
    async (response) => {
      const { root, bluesky } = setup();
      const notificationPost = post();
      delete notificationPost.viewer;
      invoke.mockResolvedValueOnce(response);
      expect(await bluesky.createRepost({ userId: "alice", post: notificationPost })).toBe(false);
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(root.timelines[0].posts).toEqual([feed()]);
      expect(root.errors).toHaveLength(1);
      expect(bluesky.isRepostPending(target)).toBe(false);
    },
  );

  it("does not send an API request without the target account", async () => {
    const { root, bluesky } = setup();
    expect(await bluesky.createRepost({ userId: "missing", post: post() })).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
    expect(root.errors).toHaveLength(1);
  });

  it("removes only the target repost activity and decrements each copy once", async () => {
    const { root, bluesky } = setup();
    root.timelines[0].posts = [feed(repostUri), repostFeed(), repostFeed("another-repost", "did:plc:other")];
    root.timelines[1].posts = [feed(repostUri)];
    root.timelines[1].pendingNewPosts = [repostFeed()];
    expect(await bluesky.deleteRepost({ ...target, repostUri })).toBe(true);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("api", {
      method: "bluesky:deleteRepost",
      did: "did:plc:alice",
      uri: repostUri,
    });
    expect(root.timelines[0].posts).toHaveLength(2);
    expect(root.timelines[0].posts.map((entry) => entry.id)).toEqual([postUri, `${postUri}#another-repost`]);
    for (const item of root.timelines[0].posts) {
      expect(item.post.viewer).toEqual({ like: "like-record" });
      expect(item.post.repostCount).toBe(1);
    }
    expect(root.timelines[1].pendingNewPosts).toEqual([]);
    expect(bluesky.repostUriFor(target)).toBeNull();
    expect(root.timelines[2].posts).toEqual([feed()]);
  });

  it("shares the action guard with deleting my repost activity from the delete menu", async () => {
    const { root, bluesky } = setup();
    root.timelines[0].posts = [repostFeed()];
    const request = deferred();
    invoke.mockReturnValueOnce(request.promise);
    const action = bluesky.deleteRepost({ ...target, repostUri });
    expect(
      await bluesky.deletePost({
        userId: "alice",
        uri: repostUri,
        feedItemId: resolveBlueskyFeedItemId(repostFeed()),
        isRepost: true,
      }),
    ).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(1);
    request.resolve({ ok: true, data: undefined });
    await action;
    expect(root.timelines[0].posts).toEqual([]);
  });

  it("keeps a failed unrepost unchanged and clamps successful zero counts", async () => {
    const { root, bluesky } = setup();
    root.timelines[0].posts = [feed(repostUri)];
    root.timelines[0].posts[0].post.repostCount = 0;
    invoke.mockResolvedValueOnce(failure);
    expect(await bluesky.deleteRepost({ ...target, repostUri })).toBe(false);
    expect(root.timelines[0].posts[0].post.viewer?.repost).toBe(repostUri);
    expect(bluesky.isRepostPending(target)).toBe(false);
    expect(await bluesky.deleteRepost({ ...target, repostUri })).toBe(true);
    expect(root.timelines[0].posts[0].post.repostCount).toBe(0);
  });

  it("deduplicates the local activity when the server later returns the same repost", async () => {
    const { root, bluesky } = setup();
    await bluesky.createRepost({ userId: "alice", timelineId: "alice-home", post: post() });
    bluesky.setPosts([repostFeed(), feed(repostUri)]);
    expect(root.timelines[0].posts).toHaveLength(2);
    expect(new Set(root.timelines[0].posts.map((entry) => entry.id)).size).toBe(2);
    bluesky.setPosts([feed()]);
    expect(bluesky.repostUriFor(target)).toBeNull();
  });
});
