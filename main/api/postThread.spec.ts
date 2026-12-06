import { beforeEach, describe, expect, it, vi } from "vitest";
import { blueskyGetPostThread } from "./bluesky";
import { mastodonGetStatusContext } from "./mastodon";
import { misskeyGetNoteConversation, misskeyGetNoteRenotes, misskeyGetNoteReplies } from "./misskey";

const { fetch, restore, getPostThread } = vi.hoisted(() => ({
  fetch: vi.fn(),
  restore: vi.fn(),
  getPostThread: vi.fn(),
}));
vi.mock("electron-fetch", () => ({ default: fetch }));
vi.mock("../db", () => ({ getInstanceMetaCache: vi.fn(), setInstanceMetaCache: vi.fn() }));
vi.mock("../oauth/client", () => ({ getBlueskyOAuthClient: async () => ({ restore }) }));
vi.mock("../oauth/agent", () => ({ createBlueskyAgent: () => ({ getPostThread }) }));

beforeEach(() => {
  fetch.mockReset().mockImplementation(async () => Response.json([]));
  restore.mockReset().mockResolvedValue({});
  getPostThread.mockReset().mockResolvedValue({ data: { thread: { $type: "app.bsky.feed.defs#notFoundPost" } } });
});

describe("conversation API requests", () => {
  it("requests Misskey ancestors and direct replies using the account and page cursor", async () => {
    const access = { instanceUrl: "https://misskey.example", token: "fixture", noteId: "note", limit: 12 };
    await misskeyGetNoteConversation(access);
    await misskeyGetNoteReplies({ ...access, untilId: "older" });

    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://misskey.example/api/notes/conversation",
      "https://misskey.example/api/notes/replies",
    ]);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ i: "fixture", noteId: "note", limit: 12 });
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      i: "fixture",
      noteId: "note",
      limit: 12,
      untilId: "older",
    });
  });

  it("requests the Mastodon context at the viewer's instance", async () => {
    await mastodonGetStatusContext({ instanceUrl: "https://mastodon.example", token: "fixture", id: "123" });
    expect(fetch).toHaveBeenCalledWith("https://mastodon.example/api/v1/statuses/123/context", {
      headers: { "content-type": "application/json", Authorization: "Bearer fixture" },
    });
  });

  it("requests the next Misskey Renote page with the selected account", async () => {
    await misskeyGetNoteRenotes({
      instanceUrl: "https://misskey.example",
      token: "fixture",
      noteId: "original",
      limit: 16,
      untilId: "older",
    });

    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe("https://misskey.example/api/notes/renotes");
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      i: "fixture",
      noteId: "original",
      limit: 16,
      untilId: "older",
    });
  });

  it("requests the Bluesky thread under the selected OAuth session", async () => {
    const did = "did:plc:fixture";
    const uri = "at://" + did + "/app.bsky.feed.post/sample";
    const result = await blueskyGetPostThread({ did, uri, depth: 2, parentHeight: 10 });
    expect(restore).toHaveBeenCalledWith(did, "auto");
    expect(getPostThread).toHaveBeenCalledWith({ uri, depth: 2, parentHeight: 10 });
    expect(result).toHaveProperty("thread.$type", "app.bsky.feed.defs#notFoundPost");
  });
});
