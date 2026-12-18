/** Exercise the real VueUse transport and note registry with in-memory IPC and sockets. */
import { EventEmitter } from "node:events";
import type { BrowserWindow, WebContents } from "electron";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, type EffectScope } from "vue";
import { createMisskeyNoteSubscriptions } from "../../main/misskeyNoteSubscriptions";
import type { MisskeyEntities, MisskeyNote } from "@shared/types/misskey";
import type { InstanceStore } from "@shared/types/store";
import { toTimelineStore, useStore } from "@/store";
import { useTimelineStore } from "@/store/timeline";
import { useMisskeyNote } from "./useMisskeyNote";
import { useStream } from "./useStream";

// Enable VueUse's DOM-free WebSocket path before the module detects its environment.
vi.hoisted(() => vi.stubGlobal("WorkerGlobalScope", Object));

let scope: EffectScope;
afterEach(() => {
  scope.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Collect frames without opening a network connection. */
function memorySocket(url: string) {
  const frames: { type: string; body: { id: string } }[] = [];
  return {
    url,
    frames,
    send: (message: string) => frames.push(JSON.parse(message)),
    close: vi.fn(),
    onopen: () => {},
    onclose: () => {},
    onmessage: (_event: { data: string }) => {},
  };
}

/** Start a real timeline with mocked Electron windows and two accounts sharing a note ID. */
function setup() {
  vi.useFakeTimers();
  scope = effectScope();
  const sockets: ReturnType<typeof memorySocket>[] = [];
  vi.stubGlobal("WebSocket", function WebSocket(url: string) {
    const socket = memorySocket(url);
    sockets.push(socket);
    return socket;
  });
  const events = new EventEmitter();
  const main = Object.assign(new EventEmitter(), {
    send: (channel: string, payload: unknown) => events.emit(channel, undefined, payload),
    isDestroyed: () => false,
  }) as unknown as WebContents;
  const composer = Object.assign(new EventEmitter(), { webContents: new EventEmitter(), isVisible: () => false });
  const dispatch = createMisskeyNoteSubscriptions(main, composer as unknown as BrowserWindow);
  const send = vi.fn((name: string, payload: string) => dispatch(main, name, payload));
  vi.stubGlobal("window", {
    setInterval,
    clearInterval,
    ipc: {
      send,
      on: (name: string, handler: () => void) => {
        events.on(name, handler);
        return () => events.off(name, handler);
      },
    },
  });
  setActivePinia(createPinia());
  const root = useStore();
  const instanceUrl = "https://misskey.example";
  root.instances = [{ id: "server", type: "misskey", url: instanceUrl }] as InstanceStore[];
  root.users = ["alice", "bob"].map((id) => ({ id, name: id, instanceId: "server", token: "private", avatarUrl: "" }));
  root.timelines = root.users.map(({ id }) =>
    toTimelineStore({
      id,
      userId: id,
      available: id === "alice",
      channel: "misskey:homeTimeline",
      options: {},
      updateInterval: 60000,
    }),
  );
  const timeline = useTimelineStore();
  vi.spyOn(timeline, "fetchInitialPosts").mockResolvedValue(undefined);
  const diff = vi.spyOn(timeline, "fetchDiffPosts").mockResolvedValue(undefined);
  const stream = scope.run(useStream)!;
  stream.setupIpcHandlers();
  stream.initStream();
  /** A component scope owns exactly one request and can disappear while offline. */
  const mount = (id: string, userId = "alice") => {
    const view = scope.run(() => effectScope())!;
    view.run(() =>
      useMisskeyNote({ id, renoteId: null } as MisskeyNote).setupStreamSubscription({
        subscribeToUpdates: true,
        currentUserId: userId,
        currentInstanceUrl: instanceUrl,
      }),
    );
    return () => view.stop();
  };
  return { sockets, events, send, mount, stream, root, diff };
}

describe("timeline subscriptions", () => {
  it("maps Misskey social and notification channels and deduplicates incoming notifications", async () => {
    const { sockets, stream, root } = setup();
    const active = root.timelines[0];
    active.channel = "misskey:socialTimeline";
    stream.initStream();
    sockets[1].onopen();
    expect(sockets[1].frames[0].body).toMatchObject({ channel: "hybridTimeline" });
    active.channel = "misskey:notifications";
    stream.initStream();
    await nextTick();
    const socket = sockets[2];
    socket.onopen();
    expect(socket.frames[0].body).toMatchObject({ channel: "main" });
    const message = {
      data: JSON.stringify({
        type: "channel",
        body: { id: socket.frames[0].body.id, type: "notification", body: { type: "follow", id: "101" } },
      }),
    };
    sockets[1].onmessage(message);
    expect(active.notifications).toHaveLength(0);
    socket.onmessage(message);
    socket.onmessage(message);
    expect(active.notifications).toHaveLength(1);
    expect(active.posts).toHaveLength(0);
    stream.disconnectAllStreams();
  });

  it("connects Mastodon with list and hashtag filters and displays notification events", async () => {
    const { sockets, stream, root } = setup();
    root.instances = [{ id: "server", type: "mastodon", url: "https://mastodon.example" }] as InstanceStore[];
    const active = root.timelines[0];
    active.channel = "mastodon:list";
    active.options = { listId: "42" };
    stream.initStream();
    expect(new URL(sockets[1].url).searchParams.get("list")).toBe("42");
    active.channel = "mastodon:hashtag";
    active.options = { tag: "猫" };
    stream.initStream();
    const params = new URL(sockets[2].url).searchParams;
    expect(params.get("stream")).toBe("hashtag");
    expect(params.get("tag")).toBe("猫");
    active.channel = "mastodon:notifications";
    active.options = {};
    stream.initStream();
    await nextTick();
    sockets[3].onopen();
    sockets[3].onmessage({
      data: JSON.stringify({ event: "notification", payload: JSON.stringify({ id: "101", type: "follow" }) }),
    });
    expect(active.notifications).toHaveLength(1);
    expect(active.posts).toHaveLength(0);
    stream.disconnectAllStreams();
  });
});

describe("Misskey socket lifecycle", () => {
  it("restores only live views on automatic retry without requiring a channel acknowledgement", async () => {
    const { sockets, mount, send, diff, stream } = setup();
    const remove = mount("a");
    const first = sockets[0];
    first.onopen();
    expect(first.frames.map((frame) => frame.type)).toEqual(["connect", "subNote"]);
    first.onmessage({ data: JSON.stringify({ type: "connected" }) });
    expect(first.frames).toHaveLength(2);
    first.onclose();
    remove();
    mount("b");
    mount("b");
    await vi.advanceTimersByTimeAsync(500);
    const retry = sockets[1];
    retry.onopen();
    expect(retry.frames[0].body.id).not.toBe(first.frames[0].body.id);
    expect(retry.frames.slice(1)).toEqual([{ type: "subNote", body: { id: "b" } }]);
    expect(diff).toHaveBeenCalledOnce();
    expect(JSON.stringify(send.mock.calls)).not.toContain("private");
    stream.disconnectAllStreams();
    retry.onclose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(2);
  });

  it("ignores delayed commands and close events after resume and account changes", async () => {
    const { sockets, mount, events, root, stream } = setup();
    mount("alice-note");
    mount("bob-note", "bob");
    const first = sockets[0];
    first.onopen();
    events.emit("resume-timeline");
    const resumed = sockets[1];
    resumed.onopen();
    first.onclose();
    const release = mount("another");
    release();
    expect(resumed.frames.slice(1)).toEqual([
      { type: "subNote", body: { id: "alice-note" } },
      { type: "subNote", body: { id: "another" } },
      { type: "unsubNote", body: { id: "another" } },
    ]);
    root.timelines[0].available = false;
    root.timelines[1].available = true;
    stream.initStream();
    await nextTick();
    const bob = sockets[2];
    bob.onopen();
    events.emit("stream:note-command", undefined, {
      connectionId: resumed.frames[0].body.id,
      type: "subNote",
      postId: "stale",
    });
    expect(bob.frames.slice(1)).toEqual([{ type: "subNote", body: { id: "bob-note" } }]);
    stream.disposeIpcHandlers();
    expect(events.listenerCount("stream:note-command")).toBe(0);
    stream.disconnectAllStreams();
  });

  it("restores a retained note when switching to a hashtag and keeps search polling socket-free", async () => {
    const { sockets, mount, root, stream, events } = setup();
    mount("n");
    sockets[0].onopen();
    const current = root.timelines[0];
    current.channel = "misskey:hashtag";
    current.options = { tag: "cats" };
    stream.initStream();
    await nextTick();
    expect(sockets).toHaveLength(2);
    sockets[1].onopen();
    expect(sockets[1].frames).toMatchObject([
      { type: "connect", body: { channel: "hashtag", params: { q: [["cats"]] } } },
      { type: "subNote", body: { id: "n" } },
    ]);
    current.channel = "misskey:search";
    current.options = { query: "cats" };
    stream.initStream();
    await nextTick();
    events.emit("resume-timeline");
    expect(sockets[1].close).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(2);
    stream.disconnectAllStreams();
  });

  it("updates reactions and notification copies only for the socket's account", async () => {
    const { sockets, mount, root, stream } = setup();
    await nextTick();
    const [alice, bob] = root.timelines;
    const note = () => ({ id: "n", reactions: {}, reactionEmojis: {} }) as MisskeyNote;
    alice.posts = [note()];
    bob.posts = [note()];
    const notificationNote = note();
    alice.notifications = [{ type: "mention", note: notificationNote } as MisskeyEntities.Notification];
    mount("n");
    const socket = sockets[0];
    socket.onopen();
    const emoji = "https://misskey.example/emoji.png";
    const update = (type: string) =>
      socket.onmessage({
        data: JSON.stringify({ type: "noteUpdated", body: { id: "n", type, body: { reaction: ":cat:", emoji } } }),
      });
    update("reacted");
    expect(alice.posts[0]).toMatchObject({ reactions: { ":cat:": 1 }, reactionEmojis: { cat: emoji } });
    expect(notificationNote.reactions).toEqual({ ":cat:": 1 });
    expect(bob.posts[0]).toMatchObject({ reactions: {}, reactionEmojis: {} });
    update("unreacted");
    expect(notificationNote.reactions).toEqual({});
    alice.available = false;
    bob.available = true;
    update("reacted");
    expect(bob.posts[0]).toMatchObject({ reactions: {}, reactionEmojis: {} });
    stream.disconnectAllStreams();
  });
});
