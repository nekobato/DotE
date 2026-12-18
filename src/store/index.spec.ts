/** Verify startup against the real stores with controlled Electron responses. */
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from ".";
import { useTimelineStore } from "./timeline";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/utils/ipc", () => ({ ipcInvoke: invoke }));

/** Load a saved Mastodon timeline alongside an unrelated Misskey server. */
function setup(request: (method: string) => Promise<unknown>) {
  const store = useStore();
  invoke.mockImplementation(async (event: string, payload?: { method: string }) => {
    switch (event) {
      case "db:get-users":
        return [{ id: "u", instanceId: "m", name: "test", token: "test", avatarUrl: "" }];
      case "db:get-instance-all":
        return [
          { id: "k", type: "misskey", name: "K", url: "https://k.example", iconUrl: "" },
          { id: "m", type: "mastodon", name: "M", url: "https://m.example", iconUrl: "" },
        ];
      case "settings:all":
        return { ...store.settings, maxPostCount: 42 };
      case "db:get-timeline-all":
        return [{ id: "saved", userId: "u", channel: "mastodon:bookmarks", options: {}, available: true }];
      case "api":
        return request(payload!.method);
      default:
        throw new Error(event);
    }
  });
  return store;
}

beforeEach(() => {
  setActivePinia(createPinia());
  invoke.mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe("main window startup", () => {
  it("backfills legacy Misskey identities after startup and skips already identified accounts", async () => {
    const store = setup(async () => ({}));
    let complete!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      complete = resolve;
    });
    const legacy = { id: "local", instanceId: "k", token: "original", name: "Nickname", avatarUrl: "" };
    const known = { ...legacy, id: "known", misskey: { id: "verified", username: "bob", name: null } };
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (event, data) => {
      if (event === "db:get-users") return [legacy, known];
      if (event === "api" && data.method === "misskey:getI") return pending;
      if (event === "db:upsert-user") return { ...legacy, ...data };
      return original(event, data);
    });
    await store.init();
    expect(store.users[0].misskey).toBeUndefined();
    expect(invoke.mock.calls.filter(([, data]) => data?.method === "misskey:getI")).toHaveLength(1);
    const misskey = { id: "author", username: "alice", name: null };
    complete({ ok: true, data: { ...misskey, avatarUrl: "https://k.example/avatar" } });
    await vi.waitFor(() => expect(store.users[0].misskey).toEqual(misskey));
    expect(invoke).toHaveBeenCalledWith("db:upsert-user", {
      id: "local",
      instanceId: "k",
      name: "alice",
      avatarUrl: "https://k.example/avatar",
      misskey,
    });
    expect(store.users[1]).toEqual(known);
  });

  it("leaves legacy credentials intact on lookup failure and ignores a reply after reconnection", async () => {
    const store = setup(async () => ({}));
    await store.initInstances();
    const legacy = { id: "local", instanceId: "k", token: "old", name: "Name", avatarUrl: "" };
    store.users = [{ ...legacy }];
    invoke.mockRejectedValueOnce(new Error("offline"));
    await store.refreshMisskeyProfile(store.users[0]);
    expect(store.users[0]).toEqual(legacy);
    invoke.mockResolvedValueOnce({ ok: true, data: { id: "stale", username: "alice", name: null } });
    const pending = store.refreshMisskeyProfile(store.users[0]);
    store.users[0].token = "other";
    await pending;
    expect(invoke.mock.calls.some(([name]) => name === "db:upsert-user")).toBe(false);
    expect(store.users[0].misskey).toBeUndefined();
  });

  it("opens the saved timeline before remote emoji and metadata requests settle, then applies their results", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => (release = resolve));
    const request = vi.fn(async (method: string) => {
      await pending;
      return { ok: true, data: method === "misskey:getEmojis" ? { emojis: [{ name: "wave" }] } : { name: method } };
    });
    const store = setup(request);
    const timeline = useTimelineStore();
    const ready = vi.fn();
    const startup = store.init().then(ready);
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(ready).toHaveBeenCalledOnce();
      expect(timeline.isTimelineAvailable).toBe(true);
      expect(timeline.current?.channel).toBe("mastodon:bookmarks");
      expect(timeline.currentUser?.id).toBe("u");
      expect(store.settings.maxPostCount).toBe(42);
      expect(request).toHaveBeenCalledTimes(3);
    } finally {
      release();
      await startup;
    }
    await vi.waitFor(() => {
      expect(store.instances[0]).toMatchObject({
        misskey: { emojis: [{ name: "wave" }], meta: { name: "misskey:getMeta" } },
      });
      expect(store.instances[1]).toMatchObject({ mastodon: { meta: { name: "mastodon:getInstance" } } });
    });
  });

  it("keeps the timeline available when the background IPC requests reject", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = setup(async () => {
      throw new Error("offline");
    });
    await store.init();
    await vi.waitFor(() => expect(store.errors.length).toBeGreaterThan(0));
    expect(useTimelineStore().current?.id).toBe("saved");
  });

  it("does not treat a failed local account read as an empty account list", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = setup(async () => ({ ok: true, data: {} }));
    invoke.mockRejectedValueOnce(new Error("locked"));
    await expect(store.init()).rejects.toThrow("locked");
    expect(store.timelines).toEqual([]);
    await store.init();
    expect(useTimelineStore().current?.id).toBe("saved");
  });
});
