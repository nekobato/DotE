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
