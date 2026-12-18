import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { effectScope, ref, type EffectScope } from "vue";
import { useStream } from "@/composables/useStream";
import type { MisskeyNote } from "@shared/types/misskey";
import type { MisskeyReaction } from "@shared/types/ipc";
import type { InstanceStore } from "@shared/types/store";
import { useStore } from ".";
import { useMisskeyStore } from "./misskey";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/utils/ipc", () => ({ ipcInvoke: invoke, ipcSend: vi.fn() }));
vi.mock("./bluesky", () => ({ useBlueskyStore: () => ({}) }));
vi.mock("./mastodon", () => ({ useMastodonStore: () => ({}) }));
vi.mock("@/utils/misskeyStream", () => ({ useMisskeyStream: () => ({ state: ref("closed") }) }));
vi.mock("@/utils/mastodonStream", () => ({ useMastodonStream: () => ({}) }));
vi.mock("@/utils/polling", () => ({
  useMisskeyPolling: () => ({}),
  useMastodonPolling: () => ({}),
  useBlueskyPolling: () => ({}),
}));
vi.mock("./misskeyTimelineConnection", () => ({ useMisskeyTimelineConnectionStore: () => ({ isWebSocket: false }) }));
vi.mock("@/utils/text2Speech", () => ({ text2Speech: vi.fn() }));

let streamScope: EffectScope | undefined;
afterEach(() => {
  streamScope?.stop();
  streamScope = undefined;
  vi.unstubAllGlobals();
});

function setup(content: Partial<MisskeyNote>, reacted = false) {
  const root = useStore();
  root.instances = [
    { id: "instance", type: "misskey", url: "https://misskey.example", name: "Misskey" },
  ] as InstanceStore[];
  root.users = [{ id: "user", instanceId: "instance", token: "test", name: "test", avatarUrl: "" }];
  const reactions: MisskeyNote["reactions"] = reacted ? { "👍": 1 } : {};
  const note = {
    createdAt: "2026-10-01T00:00:00.000Z",
    userId: "author",
    user: { id: "author", username: "author", name: "Author" } as MisskeyNote["user"],
    visibility: "public" as const,
    reactionAcceptance: null,
    reactionCount: reacted ? 1 : 0,
    repliesCount: 0,
    renoteCount: 0,
    text: null,
    cw: null,
    replyId: null,
    fileIds: [],
    poll: null,
    reactions,
    reactionEmojis: {},
    myReaction: reacted ? "👍" : null,
  };
  const original = {
    ...note,
    reactions: { ...reactions },
    id: "original",
    renoteId: null,
    text: "Original",
  } as MisskeyNote;
  const post = {
    ...note,
    reactions: { ...reactions },
    id: "shared",
    renoteId: "original",
    renote: original,
    ...content,
  } as MisskeyNote;
  root.timelines = [
    {
      id: "home",
      userId: "user",
      channel: "misskey:homeTimeline",
      options: {},
      available: true,
      updateInterval: 60000,
      posts: [post],
      notifications: [],
      pendingNewPosts: [],
      readmoreLocked: false,
    },
  ];
  return { root, store: useMisskeyStore(), post: root.timelines[0].posts[0] as MisskeyNote };
}

beforeEach(() => {
  setActivePinia(createPinia());
  invoke.mockReset().mockResolvedValue({ ok: true });
});

const cases: [string, Partial<MisskeyNote>, string][] = [
  ["pure Renote", {}, "original"],
  ["text quote", { text: "Comment" }, "shared"],
  ["CW-only quote", { cw: "Spoiler" }, "shared"],
  ["attachment-only quote", { fileIds: ["image"] }, "shared"],
  ["poll-only quote", { poll: { multiple: false, choices: [{ text: "Yes", votes: 0, isVoted: false }] } }, "shared"],
];

describe("Misskey reaction API targets for Renotes and quotes", () => {
  it.each(cases)("creates a reaction on the displayed %s", async (_label, content, targetId) => {
    const { root, store, post } = setup(content);
    expect(await store.toggleMyReaction({ ...owner, postId: post.id, reaction: "👍" })).toBe(true);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("api", {
      method: "misskey:createReaction",
      instanceUrl: "https://misskey.example",
      token: "test",
      noteId: targetId,
      reaction: "👍",
    });
    const target = targetId === "original" ? post.renote! : post;
    const other = targetId === "original" ? post : post.renote!;
    expect(target.myReaction).toBe("👍");
    expect(target.reactions["👍"]).toBe(1);
    expect(other.myReaction).toBeNull();
    expect(other.reactions["👍"]).toBeUndefined();
    expect(root.errors).toEqual([]);
  });

  it.each(cases)("deletes a reaction from the displayed %s", async (_label, content, targetId) => {
    const { store, post } = setup(content, true);
    expect(await store.toggleMyReaction({ ...owner, postId: post.id, reaction: "👍" })).toBe(true);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("api", {
      method: "misskey:deleteReaction",
      instanceUrl: "https://misskey.example",
      token: "test",
      noteId: targetId,
    });
    const target = targetId === "original" ? post.renote! : post;
    const other = targetId === "original" ? post : post.renote!;
    expect(target.myReaction).toBeUndefined();
    expect(target.reactions["👍"]).toBeUndefined();
    expect(other.myReaction).toBe("👍");
    expect(other.reactions["👍"]).toBe(1);
  });
});

const owner = { userId: "user", instanceUrl: "https://misskey.example" };

/** Simulate the handoff from the picker to the main timeline. */
function listenForReaction() {
  type Listener = (event: unknown, data: MisskeyReaction) => void;
  const handlers = new Map<string, Listener>();
  vi.stubGlobal("window", {
    ipc: {
      on: (channel: string, handler: Listener) => {
        handlers.set(channel, handler);
        return () => handlers.delete(channel);
      },
    },
  });
  streamScope = effectScope();
  streamScope.run(() => useStream().setupIpcHandlers());
  return async (data: MisskeyReaction) => {
    handlers.get("main:reaction")!(undefined, data);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
}

/** Switch accounts without changing the displayed note ID. */
function switchAccount(root: ReturnType<typeof useStore>) {
  root.users.push({ ...root.users[0], id: "other", token: "other-token" });
  root.timelines[0].available = false;
  root.timelines.push({
    ...root.timelines[0],
    id: "other-home",
    available: true,
    userId: "other",
    posts: JSON.parse(JSON.stringify(root.timelines[0].posts)),
  });
}

/** Leave the next mutation pending so a different user action can run first. */
function pauseMutation() {
  let complete!: () => void;
  invoke.mockReturnValueOnce(
    new Promise((resolve) => {
      complete = () => resolve({ ok: true });
    }),
  );
  return async () => {
    complete();
    await new Promise<void>((done) => setImmediate(done));
  };
}

describe("Misskey reactions dispatched through the timeline IPC handler", () => {
  it.each([false, true])("cancels a stale picker without touching B's reaction (reacted %s)", async (reacted) => {
    const { root, post } = setup({}, reacted);
    const select = listenForReaction();
    const choice = { ...owner, postId: post.id, reaction: "👍" };
    switchAccount(root);
    await select(choice);
    expect(invoke).not.toHaveBeenCalled();
    expect(root.errors).toHaveLength(1);
    expect((root.timelines[1].posts[0] as MisskeyNote).renote?.myReaction).toBe(reacted ? "👍" : null);
  });

  it("rejects a server mismatch even when the local user and note IDs match", async () => {
    const { root, post } = setup({});
    await listenForReaction()({ ...owner, instanceUrl: "https://other.example", postId: post.id, reaction: "👍" });
    expect(invoke).not.toHaveBeenCalled();
    expect(root.errors).toHaveLength(1);
  });

  it("keeps the original credentials through a replacement and its verification", async () => {
    const { root, post } = setup({}, true);
    const select = listenForReaction();
    const complete = pauseMutation();
    invoke
      .mockResolvedValueOnce({ ok: false, error: { message: "ambiguous result" } })
      .mockResolvedValueOnce({ ok: true, data: { ...post.renote, myReaction: "😎" } });
    await select({ ...owner, postId: post.id, reaction: "😎" });
    switchAccount(root);
    await complete();
    expect(invoke.mock.calls.map(([, p]) => [p.method, p.token])).toEqual([
      ["misskey:deleteReaction", "test"],
      ["misskey:createReaction", "test"],
      ["misskey:getNote", "test"],
    ]);
    // B copied the last confirmed state while A's deletion was still pending.
    expect((root.timelines[1].posts[0] as MisskeyNote).renote?.myReaction).toBe("👍");
    expect((root.timelines[0].posts[0] as MisskeyNote).renote?.myReaction).toBe("😎");
  });

  it.each([true, false])("does not present an unverified change as successful (existing: %s)", async (reacted) => {
    const { store, post } = setup({}, reacted);
    const choice = { ...owner, postId: post.id, reaction: "👍" };
    invoke.mockResolvedValue({ ok: false, error: { message: "offline" } });
    expect(await store.toggleMyReaction(choice)).toBe(false);
    expect(post.renote?.myReaction).toBe(reacted ? "👍" : null);
    expect(post.renote?.reactions).toEqual(reacted ? { "👍": 1 } : {});
    expect(store.isReactionUnconfirmed("user", "original")).toBe(true);
    expect(store.isReactionUnconfirmed("other", "original")).toBe(false);
    await store.toggleMyReaction(choice);
    expect(invoke.mock.calls.map(([, payload]) => payload.method)).toEqual([
      reacted ? "misskey:deleteReaction" : "misskey:createReaction",
      "misskey:getNote",
      "misskey:getNote",
    ]);
    invoke.mockResolvedValueOnce({ ok: true, data: { ...post.renote, myReaction: reacted ? null : "👍" } });
    await store.refreshUnconfirmedReactions();
    expect(store.isReactionUnconfirmed("user", "original")).toBe(false);
    expect(post.renote?.myReaction).toBe(reacted ? null : "👍");
  });

  it("keeps consecutive clicks in order without blocking another account's copy of the same note", async () => {
    const { root, post } = setup({});
    const select = listenForReaction();
    const complete = pauseMutation();
    const choice = { ...owner, postId: post.id, reaction: "👍" };
    await select(choice);
    await select(choice);
    expect(invoke).toHaveBeenCalledOnce();
    switchAccount(root);
    await select({ ...choice, userId: "other" });
    expect(invoke.mock.calls.map(([, payload]) => payload.token)).toEqual(["test", "other-token"]);
    await complete();
    // The queued click must be revalidated after the switch, not sent as either user.
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(root.errors).toHaveLength(1);
  });

  it("stops a replacement if the original credentials are removed before the create step", async () => {
    const { root, post } = setup({}, true);
    const complete = pauseMutation();
    await listenForReaction()({ ...owner, postId: post.id, reaction: "😎" });
    root.users = [];
    await complete();
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke.mock.calls[0][1].method).toBe("misskey:deleteReaction");
    expect(root.errors).toHaveLength(1);
  });

  const clickCases = cases.flatMap(([label, content, targetId]) =>
    (["create", "delete", "replace"] as const).map((operation) => ({ label, content, targetId, operation })),
  );

  it.each(clickCases)(
    "$operation on $label affects only the displayed note",
    async ({ content, targetId, operation }) => {
      const { post } = setup(content, operation !== "create");
      const target = targetId === "original" ? post.renote! : post;
      const other = targetId === "original" ? post : post.renote!;
      const reactionState = (note: Pick<MisskeyNote, "myReaction" | "reactions">) => ({
        myReaction: note.myReaction,
        reactions: { ...note.reactions },
      });
      const otherBefore = reactionState(other);
      await listenForReaction()({ ...owner, postId: post.id, reaction: operation === "replace" ? "😎" : "👍" });

      const methods =
        operation === "replace"
          ? ["misskey:deleteReaction", "misskey:createReaction"]
          : [operation === "delete" ? "misskey:deleteReaction" : "misskey:createReaction"];
      expect(invoke.mock.calls.map(([, payload]) => payload.method)).toEqual(methods);
      expect(invoke.mock.calls.every(([, payload]) => payload.noteId === targetId)).toBe(true);
      expect(target.myReaction).toBe(operation === "delete" ? undefined : operation === "replace" ? "😎" : "👍");
      expect(reactionState(other)).toEqual(otherBefore);
    },
  );
});
