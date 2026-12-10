import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { MastodonNotification, MastodonToot } from "@/types/mastodon";
import type { InstanceStore } from "@shared/types/store";
import { useNotificationReadSync } from "@/composables/useNotificationReadSync";
import { useStore, type TimelineStore } from ".";
import { useMastodonStore } from "./mastodon";
import { useTimelineStore } from "./timeline";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/utils/ipc", () => ({ ipcInvoke: invoke }));
vi.mock("./bluesky", () => ({ useBlueskyStore: () => ({}) }));
vi.mock("./misskey", () => ({ useMisskeyStore: () => ({}) }));

const notification = (id: string): MastodonNotification =>
  ({
    id,
    created_at: "2026-09-18T00:00:00.000Z",
    type: "mention",
    account: {},
  }) as MastodonNotification;

function setup() {
  const root = useStore();
  root.instances = [
    { id: "instance", type: "mastodon", url: "https://mastodon.example", name: "Mastodon" },
  ] as InstanceStore[];
  root.users = [{ id: "user", instanceId: "instance", token: "test", name: "test", avatarUrl: "" }];
  root.timelines = [
    {
      id: "notifications",
      userId: "user",
      channel: "mastodon:notifications",
      options: {},
      available: true,
      updateInterval: 60000,
      posts: [],
      notifications: [],
      pendingNewPosts: [],
      readmoreLocked: false,
    },
  ];
  invoke.mockImplementation((event, payload) =>
    Promise.resolve(
      event === "api"
        ? {
            ok: true,
            data:
              payload.method === "mastodon:getNotificationMarker"
                ? { notifications: { last_read_id: "10", updated_at: "2026-10-01T00:00:00.000Z" } }
                : [notification("10"), notification("9")],
          }
        : undefined,
    ),
  );
  return { root, timeline: useTimelineStore(), mastodon: useMastodonStore() };
}

beforeEach(() => {
  setActivePinia(createPinia());
  useStore().settings.notifications.markAsRead = "manual";
  invoke.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("Mastodon server notification read state", () => {
  it.each(["manual", "onOpen"] as const)(
    "loads already-read notifications without issuing a read request in %s mode",
    async (mode) => {
      const { root, timeline, mastodon } = setup();
      root.settings.notifications.markAsRead = mode;
      const stop = useNotificationReadSync();
      try {
        await mastodon.fetchPosts();
        expect(timeline.currentNotificationUnreadCount).toBe(0);
        expect(timeline.current?.notifications).toHaveLength(2);
        expect(root.timelines[0].lastReadNotificationId).toBeUndefined();
        expect(invoke.mock.calls.map(([, payload]) => payload.method)).toEqual([
          "mastodon:getNotifications",
          "mastodon:getNotificationMarker",
        ]);
      } finally {
        stop();
      }
    },
  );

  it("retains newer unread entries without using marker.updated_at as a read cutoff", async () => {
    const { timeline, mastodon } = setup();
    invoke.mockResolvedValueOnce({ ok: true, data: [notification("11"), notification("10"), notification("9")] });
    await mastodon.fetchPosts();
    expect(timeline.currentNotificationUnreadCount).toBe(1);
    expect(timeline.isCurrentNotificationUnread(notification("11"))).toBe(true);
    expect(timeline.isCurrentNotificationUnread(notification("9"))).toBe(false);
  });

  it("keeps a newer locally confirmed marker when the server returns an older one", async () => {
    const { root, timeline, mastodon } = setup();
    root.timelines[0].lastReadNotificationId = "11";
    invoke.mockResolvedValueOnce({ ok: true, data: [notification("11"), notification("10")] });
    await mastodon.fetchPosts();
    expect(timeline.currentNotificationUnreadCount).toBe(0);
  });

  it("loads notifications and retains the local marker when fetching the server marker fails", async () => {
    const { root, timeline, mastodon } = setup();
    root.timelines[0].lastReadNotificationId = "9";
    invoke
      .mockResolvedValueOnce({ ok: true, data: [notification("10"), notification("9")] })
      .mockResolvedValueOnce({ ok: false, error: { message: "offline" } });
    await mastodon.fetchPosts();
    expect(timeline.currentNotificationUnreadCount).toBe(1);
    expect(timeline.current?.notifications).toHaveLength(2);
    expect(root.errors).toEqual([{ message: "通知の既読位置を取得できませんでした" }]);
  });

  it("keeps delayed notification and marker responses bound to the original timeline", async () => {
    const { root, timeline, mastodon } = setup();
    let resolve!: (value: unknown) => void;
    invoke.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = mastodon.fetchPosts();
    root.timelines[0].available = false;
    root.timelines.push({ ...root.timelines[0], id: "destination", available: true } as TimelineStore);
    resolve({ ok: true, data: [notification("10"), notification("9")] });
    await pending;
    expect(root.timelines[0].notifications).toHaveLength(2);
    expect(root.timelines[0].mastodonNotificationReadId).toBe("10");
    expect(timeline.current?.notifications).toEqual([]);
    expect(timeline.current?.mastodonNotificationReadId).toBeUndefined();
  });
});

const toot = (id: string, bookmarked = false): MastodonToot =>
  ({ id, bookmarked, favourites_count: 0, reblogs_count: 0, reblogged: false }) as MastodonToot;

describe("Mastodon status refresh", () => {
  it("returns the refreshed status and updates the requesting account after switching timelines", async () => {
    const { root, timeline, mastodon } = setup();
    const original = { ...toot("100"), content: "Before", favourites_count: 2 };
    const updated = { ...original, content: "After", favourites_count: 9, favourited: true };
    const otherPost = { ...original, content: "Another timeline", favourited: false };
    const source = root.timelines[0];
    source.posts = [original];
    root.users.push({ ...root.users[0], id: "another", token: "other-token" });
    root.timelines.push({
      ...source,
      id: "other-timeline",
      userId: "another",
      available: false,
      posts: [otherPost],
    });

    let reply!: (value: unknown) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    );
    const refresh = mastodon.updatePost({ id: original.id });
    expect(invoke).toHaveBeenCalledWith("api", {
      method: "mastodon:getStatus",
      id: original.id,
      instanceUrl: "https://mastodon.example",
      token: "test",
    });

    source.available = false;
    root.timelines[1].available = true;
    expect(timeline.currentUser?.id).toBe("another");
    reply({ ok: true, data: updated });

    await expect(refresh).resolves.toEqual(updated);
    expect(source.posts).toEqual([updated]);
    expect(root.timelines[1].posts).toEqual([otherPost]);
  });

  it("shares overlapping requests for the explicit account and allows a later refresh", async () => {
    const { root, mastodon } = setup();
    root.users.push({ ...root.users[0], id: "another", token: "other-token" });
    const first = { ...toot("100"), content: "First", favourites_count: 2 };
    const second = { ...first, content: "Second", favourites_count: 9 };
    invoke.mockResolvedValueOnce({ ok: true, data: first }).mockResolvedValueOnce({ ok: true, data: second });

    const request = { id: first.id, userId: "another" };
    await expect(Promise.all([mastodon.updatePost(request), mastodon.updatePost(request)])).resolves.toEqual([
      first,
      first,
    ]);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("api", {
      method: "mastodon:getStatus",
      id: first.id,
      instanceUrl: "https://mastodon.example",
      token: "other-token",
    });
    await expect(mastodon.updatePost(request)).resolves.toEqual(second);
  });

  it("ignores a response from before the account's credentials changed", async () => {
    const { root, mastodon } = setup();
    const original = toot("100");
    root.timelines[0].posts = [original];
    invoke.mockResolvedValueOnce({ ok: true, data: { ...original, favourites_count: 9 } });

    const refresh = mastodon.updatePost({ id: original.id });
    root.users[0].token = "new-token";

    await expect(refresh).resolves.toBeUndefined();
    expect(root.timelines[0].posts).toEqual([original]);
  });
});

describe("Mastodon bookmark timelines", () => {
  it("starts and continues the timeline using the server's bookmark cursor", async () => {
    const { root, mastodon } = setup();
    const target = root.timelines[0];
    target.channel = "mastodon:bookmarks";
    invoke
      .mockResolvedValueOnce({ ok: true, data: { posts: [toot("100")], nextCursor: "9000" } })
      .mockResolvedValueOnce({ ok: true, data: { posts: [toot("100"), toot("90")] } });

    await mastodon.fetchPosts();
    expect(target.posts).toEqual([toot("100", true)]);
    expect(target.mastodonBookmarks?.nextCursor).toBe("9000");

    await mastodon.fetchBookmarks(true);
    expect(invoke.mock.calls[1][1]).toMatchObject({ method: "mastodon:getBookmarks", cursor: "9000" });
    expect(target.posts).toEqual([toot("100", true), toot("90", true)]);
    expect(target.mastodonBookmarks?.nextCursor).toBeUndefined();
  });

  it("uses the chosen account and synchronizes direct posts, boosts and its bookmark timelines", async () => {
    const { root, mastodon } = setup();
    const current = root.timelines[0];
    current.channel = "mastodon:homeTimeline";
    const saved = toot("100");
    current.posts = [saved, { ...toot("200"), reblog: saved }];
    root.users.push({ ...root.users[0], id: "another", token: "another-test" });
    root.timelines.push(
      { ...current, id: "bookmarks", channel: "mastodon:bookmarks", available: false, posts: [] },
      {
        ...current,
        id: "another-bookmarks",
        userId: "another",
        channel: "mastodon:bookmarks",
        available: false,
        posts: [],
      },
    );
    invoke.mockResolvedValueOnce({ ok: true, data: toot("100", true) });

    await mastodon.toggleBookmark("user", saved);

    expect(invoke.mock.calls[0][1]).toMatchObject({
      method: "mastodon:setBookmark",
      id: "100",
      bookmarked: true,
      token: "test",
    });
    expect(current.posts).toEqual([toot("100", true), { ...toot("200"), reblog: toot("100", true) }]);
    expect(root.timelines[1].posts).toEqual([toot("100", true)]);
    expect(root.timelines[2].posts).toEqual([]);
    expect(mastodon.isBookmarked("another", saved)).toBe(false);
  });

  it("does not reintroduce a bookmark removed while another page is loading", async () => {
    const { root, mastodon } = setup();
    const target = root.timelines[0];
    target.channel = "mastodon:bookmarks";
    invoke.mockResolvedValueOnce({ ok: true, data: { posts: [toot("100", true)], nextCursor: "9000" } });
    await mastodon.fetchBookmarks();

    let reply!: (value: unknown) => void;
    invoke
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            reply = resolve;
          }),
      )
      .mockResolvedValueOnce({ ok: true, data: toot("100") });
    const page = mastodon.fetchBookmarks(true);
    await mastodon.toggleBookmark("user", toot("100", true));
    reply({ ok: true, data: { posts: [toot("100", true), toot("90", true)] } });
    await page;

    expect(target.posts).toEqual([toot("90", true)]);
    expect(mastodon.isBookmarked("user", toot("100", true))).toBe(false);
  });

  it("retains the bookmark and the reason when the API denies an update", async () => {
    const { root, mastodon } = setup();
    const target = root.timelines[0];
    target.channel = "mastodon:bookmarks";
    target.posts = [toot("100", true)];
    const failure = { ok: false, error: { type: "http", status: 403, message: "Forbidden" } };
    invoke.mockResolvedValueOnce(failure);

    await expect(mastodon.toggleBookmark("user", toot("100", true))).resolves.toEqual(failure);
    expect(target.posts).toEqual([toot("100", true)]);
    expect(mastodon.isBookmarkPending("user", "100")).toBe(false);
  });

  it("accepts a newer server read after the same bookmark was changed in another client", async () => {
    const { root, mastodon } = setup();
    root.timelines[0].channel = "mastodon:homeTimeline";
    const post = toot("100");
    invoke.mockResolvedValueOnce({ ok: true, data: toot("100", true) });
    await mastodon.toggleBookmark("user", post);
    expect(mastodon.isBookmarked("user", post)).toBe(true);

    invoke.mockResolvedValueOnce({ ok: true, data: [post] });
    await mastodon.fetchPosts();
    expect(mastodon.isBookmarked("user", post)).toBe(false);
  });
});
