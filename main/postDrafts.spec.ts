import { readdir, readFile, rm, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PostDraft,
  PostDraftContent,
  PostDraftContext,
  PostDraftSummary,
  PublishedPost,
} from "../shared/types/postDraft";
import type { InstanceType } from "../shared/types/store";
import { ApiError } from "./api/helpers";
import { createPostDraftService } from "./postDrafts";
import { createPostDraftStore } from "./postDraftStore";
import type { MisskeyNote } from "../shared/types/misskey";
import type { MastodonToot } from "../src/types/mastodon";

const endpoints = vi.hoisted(() => ({
  misskey: vi.fn(),
  mastodon: vi.fn(),
  prepare: vi.fn(),
  create: vi.fn(),
  read: vi.fn(),
}));
vi.mock("./api/misskey", () => ({ misskeyCreateNote: endpoints.misskey }));
vi.mock("./api/mastodon", () => ({ mastodonPostStatus: endpoints.mastodon }));
vi.mock("./api/bluesky", () => ({
  prepareBlueskyPost: endpoints.prepare,
  publishBlueskyPost: endpoints.create,
  readPublishedBlueskyRecord: endpoints.read,
}));

const context: PostDraftContext = { userId: "first", instanceId: "instance", mode: "post" };
const otherContext = { ...context, userId: "second" };
const readError = () => new Error("connection lost");
const denied = () => new ApiError("Unprocessable", { type: "http", status: 422, message: "invalid" });
const onPublished = vi.fn<(post: PublishedPost) => void>();
const bytes = Buffer.from("image");
let directory: string;

const content = (text = "下書きの本文"): PostDraftContent => ({
  text,
  cw: "内容の注意",
  misskey: {
    visibility: "followers",
    localOnly: true,
    noExtractMentions: true,
    noExtractHashtags: false,
    noExtractEmojis: false,
    noExtractLinks: false,
    poll: { choices: ["A", "B"], multiple: false, expiredAfter: null },
  },
  mastodon: { visibility: "unlisted", sensitive: true, language: "ja" },
  blueskyLanguages: "ja, en",
  attachments: [
    {
      id: "image-one",
      name: "image.png",
      type: "image/png",
      size: bytes.length,
      altText: "画像の説明",
      fileDataBase64: bytes.toString("base64"),
    },
  ],
});

function service(type: InstanceType) {
  return createPostDraftService({
    directory,
    onPublished,
    getAccount: async ({ userId, instanceId }) => ({
      instance: { id: instanceId, type, url: "https://example.test", name: "test", iconUrl: "" },
      user: {
        id: userId,
        instanceId,
        name: userId,
        token: "test-token",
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
    }),
  });
}

async function save(
  handler: ReturnType<typeof service>,
  target = context,
  draft = content(),
  revision: string | null = null,
) {
  return (await handler({
    action: "save",
    context: target,
    revision,
    source: { timelineId: "home" },
    content: draft,
  })) as PostDraftSummary;
}

const mastodonRequest = {
  platform: "mastodon",
  status: "下書きの本文",
  sensitive: true,
  spoilerText: "内容の注意",
} as const;
const blueskyRequest = { platform: "bluesky", text: "下書きの本文" } as const;

beforeEach(async () => {
  vi.resetAllMocks();
  directory = await mkdtemp(join(tmpdir(), "dote-post-drafts-"));
  endpoints.prepare.mockResolvedValue({
    $type: "app.bsky.feed.post",
    text: blueskyRequest.text,
    createdAt: "2026-12-07T00:00:00Z",
  });
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("post draft persistence", () => {
  it("excludes drafts whose account is no longer available after the lookup completes", async () => {
    await save(service("misskey"));
    const reopened = createPostDraftService({ directory, onPublished, getAccount: async () => undefined });
    expect(await reopened({ action: "list" })).toEqual([]);
    await expect(reopened({ action: "load", context })).rejects.toThrow("アカウント");
  });

  it("restores fields and attachment bytes across sessions in only the matching account and context", async () => {
    const first = service("misskey");
    const reply = { ...context, mode: "reply", targetId: "reply-target" } as const;
    await save(first, reply);
    await save(first, otherContext, content("another account"));
    const reopened = service("misskey");
    expect(await reopened({ action: "load", context })).toBeNull();
    expect(await reopened({ action: "load", context: reply })).toMatchObject({ context: reply, content: content() });
    expect(await reopened({ action: "load", context: otherContext })).toMatchObject({
      content: { text: "another account" },
    });
    for (const name of await readdir(directory)) {
      const manifest = await readFile(join(directory, name, "draft.json"), "utf8");
      expect(manifest).not.toContain("test-token");
      expect(manifest).not.toContain("fileDataBase64");
      expect(await readFile(join(directory, name, "attachment-image-one"))).toEqual(bytes);
    }
  });

  it("returns the remaining draft when a stored attachment is missing", async () => {
    const handler = service("misskey");
    await save(handler);
    const [name] = await readdir(directory);
    await rm(join(directory, name, "attachment-image-one"));
    const draft = (await handler({ action: "load", context })) as PostDraft;
    expect(draft.content.text).toBe(content().text);
    expect(draft.content.attachments[0].altText).toBe("画像の説明");
    expect(draft.content.attachments[0].fileDataBase64).toBeUndefined();
  });
});

describe("post draft publication", () => {
  it("checks the author and visibility of specified replies before publishing or replaying a draft", async () => {
    const handler = service("misskey");
    const reply = { ...context, mode: "reply", targetId: "parent" } as const;
    const { revision } = await save(handler, reply);
    const store = createPostDraftStore(directory);
    const draft = (await store.read(reply))!;
    draft.source.post = {
      id: "parent",
      visibility: "specified",
      userId: "alice",
      user: { id: "alice" },
    } as MisskeyNote;
    await store.write(draft);
    const request = {
      platform: "misskey" as const,
      text: "返信",
      cw: null,
      replyId: "parent",
      localOnly: false,
      noExtractMentions: false,
      noExtractHashtags: false,
      noExtractEmojis: false,
      noExtractLinks: false,
    };
    for (const invalid of [request, { ...request, visibility: "specified", visibleUserIds: ["other"] }]) {
      await expect(handler({ action: "publish", context: reply, revision, request: invalid })).rejects.toThrow(
        "宛先指定",
      );
    }
    await store.write({
      ...draft,
      status: "unknown",
      attempt: { id: "legacy", instanceUrl: "https://example.test", request },
    });
    await expect(handler({ action: "retry", context: reply, revision })).rejects.toThrow("宛先指定");
    expect(endpoints.misskey).not.toHaveBeenCalled();
    await store.write(draft);
    endpoints.misskey.mockResolvedValueOnce({ createdNote: { id: "new" } });
    await handler({
      action: "publish",
      context: reply,
      revision,
      request: { ...request, visibility: "specified", visibleUserIds: ["alice"] },
    });
    expect(endpoints.misskey).toHaveBeenCalledWith(
      expect.objectContaining({ replyId: "parent", visibility: "specified", visibleUserIds: ["alice"] }),
    );
  });

  it.each(["private", "direct", "unlisted"])("does not publish or replay an implicit %s reply", async (visibility) => {
    const handler = service("mastodon");
    const reply = { ...context, mode: "reply", targetId: "parent" } as const;
    const { revision } = await save(handler, reply);
    const store = createPostDraftStore(directory);
    const draft = (await store.read(reply))!;
    draft.source.post = { id: "parent", visibility } as MastodonToot;
    await store.write(draft);
    const request = { ...mastodonRequest, inReplyToId: "parent" };
    await expect(handler({ action: "publish", context: reply, revision, request })).rejects.toThrow("公開範囲");

    await store.write({
      ...draft,
      status: "unknown",
      attempt: { id: "legacy", instanceUrl: "https://example.test", request },
    });
    expect(await handler({ action: "load", context: reply })).toMatchObject({
      status: "unknown",
      retryBlockedReason: expect.stringContaining("公開範囲"),
    });
    await expect(handler({ action: "retry", context: reply, revision })).rejects.toThrow("公開範囲");
    expect(endpoints.mastodon).not.toHaveBeenCalled();
  });

  it("keeps the audience on a restricted reply across a restart and a confirmed retry", async () => {
    const handler = service("mastodon");
    const reply = { ...context, mode: "reply", targetId: "parent" } as const;
    const { revision } = await save(handler, reply);
    const request = { ...mastodonRequest, inReplyToId: "parent", visibility: "direct" } as const;
    endpoints.mastodon.mockRejectedValueOnce(readError()).mockResolvedValueOnce({ id: "sent" });
    expect(await handler({ action: "publish", context: reply, revision, request })).toEqual({ status: "unknown" });
    const reopened = service("mastodon");
    expect(await reopened({ action: "load", context: reply })).toMatchObject({
      status: "unknown",
      content: { mastodon: { visibility: "direct" } },
    });
    expect(await reopened({ action: "retry", context: reply, revision })).toMatchObject({ status: "succeeded" });
    expect(endpoints.mastodon.mock.calls[0][0]).toMatchObject({ visibility: "direct" });
    expect(endpoints.mastodon.mock.calls[1][0]).toEqual(endpoints.mastodon.mock.calls[0][0]);
  });

  it("keeps a failed Mastodon draft and sends an unchanged retry with the same idempotency key", async () => {
    const handler = service("mastodon");
    const { revision } = await save(handler);
    const request = { action: "publish", context, revision, request: mastodonRequest } as const;
    endpoints.mastodon
      .mockRejectedValueOnce(denied())
      .mockResolvedValueOnce({ id: "status", url: "https://example.test/@first/status" });
    expect(await handler(request)).toEqual({ status: "failed", failure: "validation" });
    expect(await handler({ action: "load", context })).toMatchObject({ status: "failed", content: content() });
    expect(await handler(request)).toEqual({ status: "succeeded", id: "status" });
    expect(endpoints.mastodon.mock.calls[0][0].idempotencyKey).toBeTruthy();
    expect(endpoints.mastodon.mock.calls[0][0]).toEqual(endpoints.mastodon.mock.calls[1][0]);
    expect(onPublished).toHaveBeenCalledWith(expect.objectContaining({ id: "status", context }));
    expect(await handler({ action: "load", context })).toBeNull();
  });

  it("requires explicit retry after a lost response and never turns that outcome into an editable failure", async () => {
    const handler = service("mastodon");
    const { revision } = await save(handler);
    const publish = { action: "publish", context, revision, request: mastodonRequest } as const;
    endpoints.mastodon.mockRejectedValueOnce(readError()).mockRejectedValueOnce(denied());
    expect(await handler(publish)).toEqual({ status: "unknown" });
    const reopened = service("mastodon");
    expect(await reopened({ action: "load", context })).toMatchObject({ status: "unknown", content: content() });
    expect(endpoints.mastodon).toHaveBeenCalledTimes(1);
    await expect(reopened(publish)).rejects.toThrow("投稿結果");
    await expect(save(reopened, context, content("edited"), revision)).rejects.toThrow("投稿結果");
    expect(await reopened({ action: "retry", context, revision })).toEqual({ status: "unknown" });
    expect(endpoints.mastodon.mock.calls[1][0]).toEqual(endpoints.mastodon.mock.calls[0][0]);
    expect(onPublished).not.toHaveBeenCalled();
  });

  it("protects a pending revision against double dispatch and preserves other drafts", async () => {
    const handler = service("mastodon");
    const { revision } = await save(handler);
    const other = await save(handler, otherContext);
    let complete!: (data: { id: string }) => void;
    let onDispatch!: () => void;
    const dispatched = new Promise<void>((resolve) => {
      onDispatch = resolve;
    });
    endpoints.mastodon.mockImplementation(() => {
      onDispatch();
      return new Promise((resolve) => {
        complete = resolve;
      });
    });
    const publish = { action: "publish", context, revision, request: mastodonRequest } as const;
    const sending = handler(publish);
    await dispatched;
    expect(await handler(publish)).toEqual({ status: "pending" });
    const restarted = service("mastodon");
    expect(await restarted({ action: "load", context })).toMatchObject({ status: "unknown" });
    complete({ id: "status" });
    await sending;
    expect(endpoints.mastodon).toHaveBeenCalledTimes(1);
    expect(await handler({ action: "load", context: otherContext })).toMatchObject({ revision: other.revision });
    await expect(save(handler, context, content("stale write"), revision)).rejects.toThrow("下書きが更新");
    expect(await handler({ action: "load", context })).toBeNull();
  });

  it("confirms Bluesky publication by matching the record after an interrupted response", async () => {
    const handler = service("bluesky");
    const { revision } = await save(handler);
    endpoints.create.mockRejectedValueOnce(readError());
    expect(await handler({ action: "publish", context, revision, request: blueskyRequest })).toEqual({
      status: "unknown",
    });
    const [, key, record] = endpoints.create.mock.calls[0];
    expect(key).toMatch(/^[234567a-j][234567a-z]{12}$/);
    const uri = "at://did:plc:test/app.bsky.feed.post/" + key;
    endpoints.read
      .mockResolvedValueOnce({ uri, cid: "cid", value: { ...record, text: "different post" } })
      .mockResolvedValueOnce({ uri, cid: "cid", value: record });
    const restarted = service("bluesky");
    const check = { action: "check", context, revision } as const;
    expect(await restarted(check)).toEqual({ status: "unknown" });
    expect(await restarted(check)).toEqual({ status: "succeeded", id: uri });
    expect(onPublished).toHaveBeenCalledWith(expect.objectContaining({ platform: "bluesky", context, id: uri }));
    expect(endpoints.create).toHaveBeenCalledTimes(1);
    expect(await restarted({ action: "load", context })).toBeNull();
  });

  it("resends the exact Bluesky record only after confirming absence", async () => {
    const handler = service("bluesky");
    const { revision } = await save(handler);
    endpoints.create.mockRejectedValueOnce(readError());
    await handler({ action: "publish", context, revision, request: blueskyRequest });
    const firstAttempt = endpoints.create.mock.calls[0];
    const retry = { action: "retry", context, revision } as const;
    await expect(handler(retry)).rejects.toThrow("先に投稿結果");
    const check = { action: "check", context, revision } as const;
    endpoints.read.mockRejectedValueOnce(readError()).mockResolvedValueOnce(null);
    expect(await handler(check)).toEqual({ status: "unknown" });
    expect(await handler(check)).toEqual({ status: "unposted" });
    const uri = "at://did:plc:test/app.bsky.feed.post/" + firstAttempt[1];
    endpoints.create.mockResolvedValueOnce({ uri, cid: "cid" });
    expect(await handler(retry)).toEqual({ status: "succeeded", id: uri });
    expect(endpoints.create.mock.calls[1]).toEqual(firstAttempt);
    expect(endpoints.prepare).toHaveBeenCalledTimes(1);
  });
});
