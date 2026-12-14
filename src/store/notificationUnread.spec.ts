import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InstanceStore, InstanceType } from "@shared/types/store";
import { toTimelineStore, useStore } from ".";
import { useNotificationUnreadStore } from "./notificationUnread";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/utils/ipc", () => ({ ipcInvoke: invoke }));

/** Add a connected account with a home timeline and no loaded notifications. */
const addAccount = (type: InstanceType) => {
  const store = useStore();
  store.instances.push({ id: type, name: type, type, url: `https://${type}.example`, iconUrl: "" } as InstanceStore);
  store.users.push({
    id: type,
    name: type,
    instanceId: type,
    avatarUrl: "",
    token: `token-${type}`,
    ...(type === "bluesky" && {
      blueskySession: {
        did: "did:plc:bluesky",
        handle: "example.bsky.social",
        pdsUrl: "https://pds.example",
        authorizationServer: "https://auth.example",
        scope: "atproto",
        tokenType: "DPoP",
        active: true,
      },
    }),
  });
  store.timelines.push(
    toTimelineStore({
      id: `${type}-home`,
      userId: type,
      channel: `${type}:homeTimeline`,
      options: {},
      updateInterval: 60_000,
      available: store.timelines.length === 0,
    }),
  );
  return store;
};

/** Control the order in which an unread count request completes. */
const deferCount = () => {
  let resolve!: (result: { ok: true; data: number }) => void;
  const promise = new Promise<{ ok: true; data: number }>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

beforeEach(() => {
  setActivePinia(createPinia());
  invoke.mockReset();
});

describe("account notification counts", () => {
  it("refreshes all three services once while a home timeline is open", async () => {
    const root = addAccount("misskey");
    addAccount("mastodon");
    addAccount("bluesky");
    root.timelines.push(
      toTimelineStore({
        id: "misskey-notifications",
        userId: "misskey",
        channel: "misskey:notifications",
        options: {},
        updateInterval: 60_000,
        available: false,
      }),
    );
    invoke
      .mockResolvedValueOnce({ ok: true, data: 3 })
      .mockResolvedValueOnce({ ok: true, data: 0 })
      .mockResolvedValueOnce({ ok: true, data: 2 });
    const unread = useNotificationUnreadStore();

    await unread.refresh();

    expect(invoke.mock.calls).toEqual([
      [
        "api",
        {
          method: "misskey:getNotificationUnreadCount",
          instanceUrl: "https://misskey.example",
          token: "token-misskey",
        },
      ],
      [
        "api",
        {
          method: "mastodon:getNotificationUnreadCount",
          instanceUrl: "https://mastodon.example",
          token: "token-mastodon",
        },
      ],
      ["api", { method: "bluesky:getNotificationUnreadCount", did: "did:plc:bluesky" }],
    ]);
    expect(unread.hasUnread).toBe(true);
    expect(unread.getUnreadCount("mastodon")).toBe(0);
    // Switching timelines resets the loaded lists, independent of these counts.
    root.timelines = root.timelines.map((timeline) => toTimelineStore(timeline));
    expect(unread.getUnreadCount("misskey")).toBe(3);
    expect(unread.getUnreadCount("bluesky")).toBe(2);
  });

  it("ignores a pre-read response after refreshing the account's count", async () => {
    addAccount("misskey");
    const unread = useNotificationUnreadStore();
    const stale = deferCount();
    invoke.mockReturnValueOnce(stale.promise).mockResolvedValueOnce({ ok: true, data: 1 });
    const pending = unread.refresh();

    unread.refreshAfterRead("misskey");
    await unread.refresh();
    stale.resolve({ ok: true, data: 8 });
    await pending;

    expect(invoke).toHaveBeenCalledTimes(2);
    expect(unread.getUnreadCount("misskey")).toBe(1);
  });

  it("does not reuse a removed account's count or a response for old credentials", async () => {
    const root = addAccount("mastodon");
    const unread = useNotificationUnreadStore();
    const stale = deferCount();
    invoke.mockReturnValueOnce(stale.promise).mockResolvedValueOnce({ ok: true, data: 2 });
    const pending = unread.refresh();
    root.users[0].token = "replacement";
    await unread.refresh();
    stale.resolve({ ok: true, data: 9 });
    await pending;
    expect(unread.getUnreadCount("mastodon")).toBe(2);

    root.users = [];
    expect(unread.getUnreadCount("mastodon")).toBeUndefined();
    expect(unread.hasUnread).toBe(false);
  });

  it("keeps confirmed counts on errors and hides the dot after a confirmed zero", async () => {
    addAccount("bluesky");
    const unread = useNotificationUnreadStore();
    invoke
      .mockResolvedValueOnce({ ok: true, data: 3 })
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, data: 0 });
    await unread.refresh();
    await unread.refresh();
    expect(unread.getUnreadCount("bluesky")).toBe(3);
    expect(unread.hasUnread).toBe(true);

    await unread.refresh();
    expect(unread.getUnreadCount("bluesky")).toBe(0);
    expect(unread.hasUnread).toBe(false);
  });
});
