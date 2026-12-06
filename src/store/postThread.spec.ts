import type { AppBskyFeedDefs } from "@atproto/api";
import type { MisskeyNote } from "@shared/types/misskey";
import type { InstanceStore, InstanceType } from "@shared/types/store";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MastodonToot } from "@/types/mastodon";
import { getThreadQuote, misskeyThreadTarget } from "@/utils/postThread";
import { useStore } from ".";
import { usePostThreadStore } from "./postThread";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/utils/ipc", () => ({ ipcInvoke: invoke }));

const note = (id: string, fields: Partial<MisskeyNote> = {}) => ({ id, text: id, ...fields }) as MisskeyNote;
const status = (id: string, parent: string | null = null) => ({ id, in_reply_to_id: parent }) as MastodonToot;
const atUri = (id: string) => "at://did:plc:account/app.bsky.feed.post/" + id;
const ready = (data: unknown) => ({ ok: true, data });

const useAccount = (type: InstanceType) => {
  const root = useStore();
  root.instances = [{ id: "instance", type, url: "https://example.test" }] as InstanceStore[];
  root.users = [
    {
      id: "user",
      instanceId: "instance",
      token: "fixture",
      name: "example",
      avatarUrl: "",
      blueskySession: {
        did: "did:plc:account",
        handle: "example.test",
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
      id: "timeline",
      userId: "user",
      channel: `${type}:homeTimeline`,
      options: {},
      updateInterval: 60000,
      available: true,
      posts: [],
      notifications: [],
      pendingNewPosts: [],
      readmoreLocked: false,
    },
  ];
  return root;
};

beforeEach(() => {
  setActivePinia(createPinia());
  invoke.mockReset();
});

describe("post conversation", () => {
  it("orders Misskey ancestors, maintains a missing immediate parent and loads child pages by ID", async () => {
    const root = useAccount("misskey");
    const focus = note("focus", { replyId: "missing" });
    const children = Array.from({ length: 16 }, (_, index) =>
      note("reply-" + index, { replyId: "focus", repliesCount: index === 0 ? 2 : 0 }),
    );
    invoke
      .mockResolvedValueOnce(ready(focus))
      .mockResolvedValueOnce(ready([note("near"), note("old")]))
      .mockResolvedValueOnce(ready(children))
      .mockResolvedValueOnce(ready([note("nested", { replyId: "reply-0" })]));

    const thread = usePostThreadStore();
    const result = await thread.fetchConversation(misskeyThreadTarget(focus));
    expect(result.parents).toMatchObject({ status: "ready", data: [{ id: "old" }, { id: "near" }, { id: "missing" }] });
    expect(result.replies).toMatchObject({ status: "ready", data: { cursor: "reply-15" } });
    if (result.replies.status !== "ready") throw new Error("Expected replies");
    expect(result.replies.data.items[0]).toMatchObject({ id: "reply-0", hasMoreReplies: true });
    expect(root.timelines[0].posts).toEqual([]);

    expect(await thread.fetchReplies("misskey", "reply-0", "cursor")).toMatchObject({
      status: "ready",
      data: { items: [{ id: "nested" }] },
    });
    expect(invoke).toHaveBeenLastCalledWith(
      "api",
      expect.objectContaining({
        method: "misskey:getNoteReplies",
        noteId: "reply-0",
        untilId: "cursor",
        token: "fixture",
      }),
    );
  });

  it("distinguishes a deleted Misskey note from a failed section", async () => {
    useAccount("misskey");
    invoke
      .mockResolvedValueOnce({ ok: false, error: { status: 400, bodyPreview: '{"error":{"code":"NO_SUCH_NOTE"}}' } })
      .mockResolvedValueOnce({ ok: false, error: { status: 503 } })
      .mockResolvedValueOnce(ready([]));

    const result = await usePostThreadStore().fetchConversation({ platform: "misskey", id: "deleted" });
    expect(result.post.status).toBe("unavailable");
    expect(result.parents.status).toBe("error");
    expect(result.replies.status).toBe("ready");
  });

  it("builds Mastodon reply branches from local status IDs even when descendants arrive out of order", async () => {
    useAccount("mastodon");
    invoke.mockResolvedValueOnce(ready(status("focus", "parent"))).mockResolvedValueOnce(
      ready({
        ancestors: [status("parent")],
        descendants: [status("nested", "direct"), status("direct", "focus"), status("orphan", "missing")],
      }),
    );

    const result = await usePostThreadStore().fetchConversation({ platform: "mastodon", id: "focus" });
    expect(result.parents).toMatchObject({ status: "ready", data: [{ id: "parent" }] });
    expect(result.replies).toMatchObject({
      status: "ready",
      data: {
        items: [
          { id: "direct", replies: [{ id: "nested" }] },
          { id: "missing", replies: [{ id: "orphan" }] },
        ],
      },
    });
    expect(invoke).toHaveBeenCalledWith("api", {
      method: "mastodon:getStatusContext",
      instanceUrl: "https://example.test",
      token: "fixture",
      id: "focus",
    });
  });

  it("opens hydrated Bluesky branches and recognizes blocked posts", async () => {
    useAccount("bluesky");
    const node = (id: string, replyCount = 0) => ({
      $type: "app.bsky.feed.defs#threadViewPost",
      post: { uri: atUri(id), replyCount },
    });
    const blocked = { $type: "app.bsky.feed.defs#blockedPost", uri: atUri("blocked"), blocked: true };
    invoke
      .mockResolvedValueOnce(
        ready({
          thread: { ...node("focus"), parent: blocked, replies: [{ ...node("direct"), replies: [node("nested", 2)] }] },
        }),
      )
      .mockResolvedValueOnce(ready({ thread: blocked }));

    const thread = usePostThreadStore();
    const result = await thread.fetchConversation({ platform: "bluesky", id: atUri("focus") });
    expect(result.parents).toEqual({ status: "ready", data: [{ id: atUri("blocked") }] });
    expect(result.replies).toMatchObject({
      status: "ready",
      data: { items: [{ replies: [{ id: atUri("nested"), hasMoreReplies: true }] }] },
    });
    expect((await thread.fetchConversation({ platform: "bluesky", id: atUri("blocked") })).post.status).toBe(
      "unavailable",
    );
    expect(invoke).toHaveBeenCalledWith(
      "api",
      expect.objectContaining({
        method: "bluesky:getPostThread",
        did: "did:plc:account",
        uri: atUri("focus"),
        depth: 2,
      }),
    );
  });
});

describe("Misskey Renote pages", () => {
  it("paginates from the last returned note while excluding hidden, deleted, and unrelated notes", async () => {
    useAccount("misskey");
    const renotes = Array.from({ length: 16 }, (_, index) => note("renote-" + index, { renoteId: "original" }));
    renotes[0].renoteId = "unrelated";
    renotes[1].deletedAt = "2026-12-06T00:00:00.000Z";
    renotes[15].isHidden = true;
    invoke.mockResolvedValueOnce(ready(renotes)).mockResolvedValueOnce(ready(renotes));

    const thread = usePostThreadStore();
    expect(await thread.fetchRenotes("original")).toEqual({
      status: "ready",
      data: { items: renotes.slice(2, 15), cursor: "renote-15" },
    });
    expect(await thread.fetchRenotes("original", "renote-15")).toEqual({
      status: "ready",
      data: { items: renotes.slice(2, 15) },
    });
    expect(invoke).toHaveBeenLastCalledWith("api", {
      method: "misskey:getNoteRenotes",
      instanceUrl: "https://example.test",
      token: "fixture",
      noteId: "original",
      limit: 16,
      untilId: "renote-15",
    });
  });

  it("uses the existing error states, and requires a selected Misskey account", async () => {
    useAccount("mastodon");
    const thread = usePostThreadStore();
    expect(await thread.fetchRenotes("original")).toEqual({ status: "unavailable" });
    expect(invoke).not.toHaveBeenCalled();

    useAccount("misskey");
    invoke
      .mockResolvedValueOnce({ ok: false, error: { status: 503 } })
      .mockResolvedValueOnce({ ok: false, error: { status: 400, bodyPreview: '{"error":{"code":"NO_SUCH_NOTE"}}' } });
    expect(await thread.fetchRenotes("original")).toEqual({ status: "error" });
    expect(await thread.fetchRenotes("original")).toEqual({ status: "unavailable" });
  });
});

describe("quote targets", () => {
  it("opens a pure Misskey Renote at the original, and a reply with a quote at the reply", () => {
    const source = note("source");
    const repost = note("repost", { text: null, renoteId: source.id, renote: source });
    const reply = note("reply", { renoteId: source.id, renote: source, replyId: "parent" });
    expect(misskeyThreadTarget(repost)).toMatchObject({ id: source.id });
    expect(misskeyThreadTarget(reply)).toMatchObject({ id: reply.id });
  });

  it("accepts Mastodon shallow quotes while respecting author and viewer restrictions", () => {
    const data = status("focus");
    data.quote = { state: "accepted", quoted_status_id: "source" };
    expect(getThreadQuote({ platform: "mastodon", data })?.target).toEqual({ platform: "mastodon", id: "source" });
    data.quote.state = "muted_account";
    expect(getThreadQuote({ platform: "mastodon", data })).toEqual({});
  });

  it("resolves a Bluesky quote even in a reply, but does not fall back to a blocked embed URI", () => {
    const data: AppBskyFeedDefs.PostView = {
      uri: atUri("reply"),
      cid: "fixture-cid",
      author: { did: "did:plc:account", handle: "example.test" },
      indexedAt: "2026-12-01T00:00:00.000Z",
      record: {
        $type: "app.bsky.feed.post",
        reply: { parent: { uri: atUri("parent") } },
        embed: { $type: "app.bsky.embed.record", record: { uri: atUri("source") } },
      },
    };
    expect(getThreadQuote({ platform: "bluesky", data })?.target?.id).toBe(atUri("source"));
    data.embed = {
      $type: "app.bsky.embed.record#view",
      record: { $type: "app.bsky.embed.record#viewBlocked", uri: atUri("source"), blocked: true },
    };
    expect(getThreadQuote({ platform: "bluesky", data })).toEqual({});
  });
});
