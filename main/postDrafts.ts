import { randomInt, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { XRPCError } from "@atproto/api";
import type { MastodonToot } from "../src/types/mastodon";
import type { MisskeyNote } from "../shared/types/misskey";
import type { Instance, User } from "../shared/types/store";
import {
  isPostResultUnresolved,
  postDraftContextKey,
  type PostDraftCommand,
  type PostDraftCommandResult,
  type PostDraftContext,
  type PostDraftResult,
  type PostFailure,
  type PostRequest,
  type PublishedPost,
} from "../shared/types/postDraft";
import { prepareBlueskyPost, publishBlueskyPost, readPublishedBlueskyRecord } from "./api/bluesky";
import { ApiError } from "./api/helpers";
import { mastodonPostStatus } from "./api/mastodon";
import { misskeyCreateNote } from "./api/misskey";
import { createPostDraftStore, summarizePostDraft, type PostAttempt, type StoredPostDraft } from "./postDraftStore";

type Account = { user: User; instance: Instance };

const postCollection = "app.bsky.feed.post";
const tidAlphabet = "234567abcdefghijklmnopqrstuvwxyz";
const clockId = BigInt(randomInt(1024));
let lastTimestamp = 0n;

/** AT Protocol TID: 53 bits of microsecond time followed by a 10-bit clock ID. */
function createTid() {
  const timestamp = BigInt(Date.now()) * 1000n;
  lastTimestamp = timestamp > lastTimestamp ? timestamp : lastTimestamp + 1n;
  let value = (lastTimestamp << 10n) | clockId;
  let encoded = "";
  for (let digit = 0; digit < 13; digit += 1) {
    encoded = tidAlphabet[Number(value & 31n)] + encoded;
    value >>= 5n;
  }
  return encoded;
}

function rejection(error: unknown): PostFailure | undefined {
  const status =
    error instanceof ApiError && error.details.type === "http"
      ? error.details.status
      : error instanceof XRPCError
        ? error.status
        : undefined;
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate-limit";
  if (status === 413 || status === 415) return "media";
  if (status === 404 || status === 405) return "rejected";
  if (status === 422) return "validation";
  if (status === 400) {
    // A rejected create against an existing Bluesky key does not establish that the first request failed.
    if (error instanceof XRPCError && /already.exists|duplicate|conflict/i.test(error.message + " " + error.error)) {
      return undefined;
    }
    return "validation";
  }
  return undefined;
}

/** A legacy attempt must not be replayed with an unspecified audience for a restricted reply. */
function replyAudienceError(draft: StoredPostDraft, request: PostRequest) {
  const parent = draft.source.post;
  if (
    request.platform === "misskey" &&
    request.replyId &&
    parent &&
    "visibility" in parent &&
    parent.visibility === "specified"
  ) {
    if (
      !("userId" in parent) ||
      parent.id !== request.replyId ||
      !parent.userId ||
      parent.user?.id !== parent.userId ||
      request.visibility !== "specified" ||
      request.visibleUserIds?.length !== 1 ||
      request.visibleUserIds[0] !== parent.userId
    ) {
      return "宛先指定の返信先を確認できません。元の投稿から返信を作成し直してください。";
    }
    return;
  }
  if (request.platform !== "mastodon" || !request.inReplyToId || request.visibility) return;
  if (parent && "visibility" in parent && parent.id === request.inReplyToId && parent.visibility === "public") return;
  return "返信の公開範囲が未指定です。投稿先を確認し、未投稿の場合は公開範囲を選んで返信を作成し直してください。";
}

/** Reject a changed destination or an unsafe implicit reply before making a request. */
function validateRequest(draft: StoredPostDraft, request: PostRequest) {
  if (request.platform !== draft.platform) throw new Error("下書きの投稿先が一致しません");
  const { mode, targetId } = draft.context;
  const expectedReply = mode === "reply" ? targetId : undefined;
  const expectedQuote = mode === "quote" ? targetId : undefined;
  const replyId =
    request.platform === "bluesky"
      ? request.replyTo?.parent.uri
      : request.platform === "misskey"
        ? (request.replyId ?? undefined)
        : request.inReplyToId;
  const quoteId =
    request.platform === "bluesky"
      ? request.quote?.uri
      : request.platform === "misskey"
        ? (request.renoteId ?? undefined)
        : undefined;
  if (replyId !== expectedReply || quoteId !== expectedQuote) throw new Error("下書きの返信・引用先が一致しません");
  const audienceError = replyAudienceError(draft, request);
  if (audienceError) throw new Error(audienceError);
}

function matchesDestination(attempt: PostAttempt, { instance, user }: Account) {
  return (
    attempt.request.platform === instance.type &&
    attempt.instanceUrl === instance.url &&
    (!("did" in attempt) || attempt.did === user.blueskySession?.did)
  );
}

async function prepareAttempt(draft: StoredPostDraft, request: PostRequest, account: Account): Promise<PostAttempt> {
  const { instance, user } = account;
  if (
    draft.attempt &&
    matchesDestination(draft.attempt, account) &&
    isDeepStrictEqual(draft.attempt.request, request)
  ) {
    return draft.attempt;
  }
  if (request.platform !== "bluesky") return { id: randomUUID(), instanceUrl: instance.url, request };
  const did = user.blueskySession?.did;
  if (!did) throw new Error("Blueskyアカウントの再接続が必要です");
  const record = await prepareBlueskyPost(did, request);
  return { id: createTid(), did, instanceUrl: instance.url, request, record: JSON.parse(JSON.stringify(record)) };
}

function blueskyReceipt(draft: StoredPostDraft, did: string, id: string): PublishedPost {
  const url = new URL("/profile/" + encodeURIComponent(did) + "/post/" + id, "https://bsky.app").href;
  return {
    context: draft.context,
    timelineId: draft.source.timelineId,
    platform: "bluesky",
    id: "at://" + did + "/" + postCollection + "/" + id,
    url,
  };
}

async function publish(
  draft: StoredPostDraft,
  attempt: PostAttempt,
  { user, instance }: Account,
): Promise<PublishedPost | undefined> {
  const { request } = attempt;
  const destination = { instanceUrl: instance.url, token: user.token };
  const source = { context: draft.context, timelineId: draft.source.timelineId };
  if ("record" in attempt) {
    const did = user.blueskySession?.did;
    if (!did) return;
    const receipt = blueskyReceipt(draft, did, attempt.id);
    const result = await publishBlueskyPost(did, attempt.id, attempt.record);
    return result.uri === receipt.id && result.cid ? receipt : undefined;
  }
  if (request.platform === "misskey") {
    const result = (await misskeyCreateNote({ ...request, ...destination, timeout: 30_000 })) as {
      createdNote?: MisskeyNote;
    } | null;
    const post = result?.createdNote;
    if (typeof post?.id === "string" && post.id) {
      return {
        ...source,
        id: post.id,
        post,
        platform: "misskey",
        url: new URL("/notes/" + encodeURIComponent(post.id), instance.url).href,
      };
    }
  } else if (request.platform === "mastodon") {
    const post = (await mastodonPostStatus({
      ...request,
      ...destination,
      idempotencyKey: attempt.id,
    })) as MastodonToot | null;
    if (typeof post?.id === "string" && post.id) {
      return { ...source, id: post.id, post, platform: "mastodon", url: post.url || post.uri };
    }
  }
}

export function createPostDraftService({
  directory,
  getAccount,
  onPublished,
}: {
  directory: string;
  getAccount: (context: PostDraftContext) => Promise<Account | undefined>;
  onPublished: (post: PublishedPost) => void;
}) {
  const store = createPostDraftStore(directory);
  const mutations = new Map<string, Promise<unknown>>();
  const active = new Set<string>();
  // A filesystem error during cleanup must not make a confirmed publication eligible for a second send.
  const completed = new Map<string, { id: string; revision: string }>();

  const statusOf = (draft: StoredPostDraft) =>
    (draft.status === "pending" || draft.status === "retrying") && !active.has(postDraftContextKey(draft.context))
      ? ("unknown" as const)
      : draft.status;

  const writeStatus = async (draft: StoredPostDraft, status: StoredPostDraft["status"], failure?: PostFailure) => {
    await store.write({ ...draft, status, failure, updatedAt: Date.now() });
  };

  const finish = async (draft: StoredPostDraft, receipt: PublishedPost): Promise<PostDraftResult> => {
    const key = postDraftContextKey(draft.context);
    completed.set(key, { id: receipt.id, revision: draft.revision });
    try {
      await store.erase(draft.context);
      completed.delete(key);
    } catch {
      // The pending manifest remains protected if the app exits before cleanup can be retried.
    }
    onPublished(receipt);
    return { status: "succeeded", id: receipt.id };
  };

  const dispatch = async (
    draft: StoredPostDraft,
    attempt: PostAttempt,
    account: Account,
    key: string,
    hadUnknownResult: boolean,
  ): Promise<PostDraftResult> => {
    const status = hadUnknownResult || draft.status === "failed" ? "retrying" : "pending";
    await writeStatus({ ...draft, attempt }, status);
    active.add(key);
    try {
      let receipt: PublishedPost | undefined;
      let failure: PostFailure | undefined;
      try {
        receipt = await publish(draft, attempt, account);
      } catch (error) {
        if (!hadUnknownResult) failure = rejection(error);
      }
      if (receipt) return await finish(draft, receipt);
      if (failure) {
        await writeStatus({ ...draft, attempt }, "failed", failure);
        return { status: "failed", failure };
      }
      await writeStatus({ ...draft, attempt }, "unknown");
      return { status: "unknown" };
    } finally {
      active.delete(key);
    }
  };

  const execute = async (
    command: Exclude<PostDraftCommand, { action: "list" }>,
    key: string,
  ): Promise<PostDraftCommandResult> => {
    const account = await getAccount(command.context);
    if (!account) throw new Error("下書きの投稿先アカウントが見つかりません");
    let draft = await store.read(command.context);
    const confirmed = completed.get(key);
    if (confirmed) {
      if (command.action !== "save" && command.action !== "load" && command.revision === confirmed.revision) {
        return { status: "succeeded", id: confirmed.id };
      }
      await store.erase(command.context);
      completed.delete(key);
      draft = null;
    }

    if (command.action === "load") {
      if (!draft) return null;
      const { attempt, ...form } = draft;
      const status = statusOf(draft);
      const request = isPostResultUnresolved(status) ? attempt?.request : undefined;
      const retryBlockedReason = request && replyAudienceError(draft, request);
      const content = { ...form.content, attachments: await store.loadAttachments(draft) };
      // A retry replays the original request, even if account preferences have changed since then.
      if (request?.platform === "mastodon" && request.inReplyToId) {
        content.mastodon = { ...content.mastodon, visibility: request.visibility ?? "" };
      }
      return {
        ...form,
        ...(retryBlockedReason && { retryBlockedReason }),
        status,
        content,
      };
    }

    if (command.revision !== (draft?.revision ?? null)) throw new Error("下書きが更新されました。再度開いてください");
    if (command.action === "save") {
      const status = draft ? statusOf(draft) : "editing";
      if (isPostResultUnresolved(status)) throw new Error("投稿結果が未確認の下書きです");
      const { content, source, context } = command;
      const comparable = {
        ...content,
        attachments: content.attachments.map(({ fileDataBase64, ...attachment }) => attachment),
      };
      const next: StoredPostDraft = {
        context,
        platform: account.instance.type,
        source,
        content,
        revision: randomUUID(),
        updatedAt: Date.now(),
        excerpt: content.text.trim().slice(0, 80),
        status,
        failure: draft?.failure,
        attempt: isDeepStrictEqual(comparable, draft?.content) ? draft?.attempt : undefined,
      };
      await store.write(next);
      return summarizePostDraft(next);
    }

    if (!draft) throw new Error("下書きが見つかりません");
    const status = statusOf(draft);
    switch (command.action) {
      case "discard":
        if (isPostResultUnresolved(status) && !command.confirmUnknown) throw new Error("投稿結果を確認してください");
        await store.erase(draft.context);
        return null;
      case "fail":
        if (isPostResultUnresolved(status)) throw new Error("投稿結果が未確認の下書きです");
        await writeStatus(draft, "failed", command.failure);
        return { status: "failed", failure: command.failure };
      case "publish": {
        if (isPostResultUnresolved(status)) throw new Error("投稿結果を確認してください");
        validateRequest(draft, command.request);
        let attempt: PostAttempt;
        try {
          attempt = await prepareAttempt(draft, command.request, account);
        } catch (error) {
          const failure = rejection(error) ?? "preparation";
          await writeStatus(draft, "failed", failure);
          return { status: "failed", failure };
        }
        return dispatch(draft, attempt, account, key, false);
      }
      case "retry": {
        const attempt = draft.attempt;
        if (!attempt || (status !== "unknown" && status !== "unposted"))
          throw new Error("再送できる投稿が見つかりません");
        if (!matchesDestination(attempt, account)) throw new Error("投稿先の接続先が変更されました");
        validateRequest(draft, attempt.request);
        if ("record" in attempt && status !== "unposted") throw new Error("先に投稿結果を確認してください");
        return dispatch(draft, attempt, account, key, true);
      }
      case "check": {
        const attempt = draft.attempt;
        const did = account.user.blueskySession?.did;
        if (
          !attempt ||
          !("record" in attempt) ||
          !did ||
          !matchesDestination(attempt, account) ||
          (status !== "unknown" && status !== "unposted")
        ) {
          throw new Error("投稿結果を確認できません");
        }
        const receipt = blueskyReceipt(draft, did, attempt.id);
        let record: Awaited<ReturnType<typeof readPublishedBlueskyRecord>>;
        try {
          record = await readPublishedBlueskyRecord(did, attempt.id);
        } catch {
          return { status };
        }
        if (
          record?.uri === receipt.id &&
          record.cid &&
          isDeepStrictEqual(JSON.parse(JSON.stringify(record.value)), attempt.record)
        ) {
          return finish(draft, receipt);
        }
        const nextStatus = record === null ? "unposted" : "unknown";
        await writeStatus(draft, nextStatus);
        return { status: nextStatus };
      }
    }
  };

  return async (command: PostDraftCommand): Promise<PostDraftCommandResult> => {
    if (command.action === "list") {
      const drafts = await store.list();
      const available = await Promise.all(drafts.map(async ({ context }) => Boolean(await getAccount(context))));
      return drafts
        .filter((draft, index) => available[index] && !completed.has(postDraftContextKey(draft.context)))
        .map((draft) => ({ ...summarizePostDraft(draft), status: statusOf(draft) }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    }
    const { context } = command;
    if (
      typeof context?.instanceId !== "string" ||
      typeof context.userId !== "string" ||
      (context.mode !== "post" && context.mode !== "reply" && context.mode !== "quote") ||
      (context.mode !== "post" && (!context.targetId || typeof context.targetId !== "string")) ||
      (context.mode === "post" && context.targetId !== undefined)
    ) {
      throw new Error("下書きの投稿先が無効です");
    }
    const key = postDraftContextKey(context);

    // Keep mutation requests from waiting behind a dispatched create.
    if (active.has(key) && command.action !== "load") {
      if (command.action === "publish" || command.action === "retry" || command.action === "check") {
        return { status: "pending" };
      }
      throw new Error("投稿処理が進行中です");
    }
    const previous = mutations.get(key);
    const work = (previous ? previous.catch(() => {}) : Promise.resolve()).then(() => execute(command, key));
    mutations.set(key, work);
    try {
      return await work;
    } finally {
      if (mutations.get(key) === work) mutations.delete(key);
    }
  };
}
