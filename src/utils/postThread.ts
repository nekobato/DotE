import { AppBskyEmbedRecord, AppBskyEmbedRecordWithMedia, AppBskyFeedDefs, AppBskyFeedPost } from "@atproto/api";
import type { AppBskyFeedGetPostThread } from "@atproto/api";
import { note as misskeyNote } from "misskey-js";
import type { MisskeyNote } from "@shared/types/misskey";
import type { MastodonToot } from "@/types/mastodon";
import type { ThreadItem, ThreadPost, ThreadReply, ThreadTarget } from "@/types/post-thread";
import { extractPrimaryRecord, extractQuotedRecord } from "./bluesky";
import { resolveBlueskyPostUrl } from "./blueskyWebUrl";

export const misskeyThreadItem = (data: MisskeyNote): ThreadItem => ({
  id: data.id,
  post: data.isHidden || data.deletedAt ? undefined : { platform: "misskey", data },
});

export const misskeyThreadTarget = (data: MisskeyNote): ThreadTarget => {
  if (data.renoteId && misskeyNote.isPureRenote(data)) {
    return {
      platform: "misskey",
      id: data.renoteId,
      preview: data.renote ? misskeyThreadItem(data.renote as MisskeyNote).post : undefined,
    };
  }
  return { platform: "misskey", id: data.id, preview: misskeyThreadItem(data).post };
};

export const mastodonThreadTarget = (status: MastodonToot): ThreadTarget => {
  const data = status.reblog || status;
  return { platform: "mastodon", id: data.id, preview: { platform: "mastodon", data } };
};

export const blueskyThreadTarget = (uri: string, data?: AppBskyFeedDefs.PostView): ThreadTarget | undefined =>
  resolveBlueskyPostUrl(uri)
    ? { platform: "bluesky", id: uri, preview: data?.uri === uri ? { platform: "bluesky", data } : undefined }
    : undefined;

type ThreadQuote = {
  target?: ThreadTarget;
  author?: string;
  text?: string;
  html?: string;
};

/** Resolve only native quote references on the viewer's own service. */
export const getThreadQuote = (post: ThreadPost): ThreadQuote | undefined => {
  if (post.platform === "misskey") {
    const data = post.data;
    if (!data.renoteId || misskeyNote.isPureRenote(data)) return;
    const source = data.renote;
    if (source?.isHidden || source?.deletedAt) return {};
    return {
      target: {
        platform: "misskey",
        id: data.renoteId,
        preview: source ? misskeyThreadItem(source as MisskeyNote).post : undefined,
      },
      author: source?.user.name || source?.user.username,
      text: source?.cw ?? source?.text ?? undefined,
    };
  }

  if (post.platform === "mastodon") {
    const quote = post.data.quote;
    if (!quote) return;
    if (quote.state !== "accepted") return {};
    const source = quote.quoted_status;
    return {
      target: source
        ? mastodonThreadTarget(source)
        : quote.quoted_status_id
          ? { platform: "mastodon", id: quote.quoted_status_id }
          : undefined,
      author: source?.account.display_name || source?.account.username,
      text: source?.spoiler_text || undefined,
      html: source?.spoiler_text ? undefined : source?.content,
    };
  }

  const entry = { post: post.data };
  const source = extractQuotedRecord(entry);
  if (source && AppBskyFeedPost.isRecord(source.value)) {
    const { uri, cid, author, indexedAt, value: record } = source;
    return {
      target: blueskyThreadTarget(uri, { uri, cid, author, indexedAt, record }),
      author: author.displayName || author.handle,
      text: typeof record.text === "string" ? record.text : undefined,
    };
  }
  const embed = post.data.embed;
  const recordView = AppBskyEmbedRecordWithMedia.isView(embed) ? embed.record : embed;
  if (AppBskyEmbedRecord.isView(recordView)) {
    const record = recordView.record;
    if (
      AppBskyEmbedRecord.isViewNotFound(record) ||
      AppBskyEmbedRecord.isViewBlocked(record) ||
      AppBskyEmbedRecord.isViewDetached(record)
    ) {
      return resolveBlueskyPostUrl(record.uri) ? {} : undefined;
    }
  }

  const rawEmbed = extractPrimaryRecord(entry)?.embed;
  const rawRecord = AppBskyEmbedRecordWithMedia.isMain(rawEmbed) ? rawEmbed.record : rawEmbed;
  if (AppBskyEmbedRecord.isMain(rawRecord)) {
    const target = blueskyThreadTarget(rawRecord.record.uri);
    if (target) return { target };
  }
};

/** Preserve the reply tree even when a server omits an intermediate parent. */
export const mastodonThreadReplies = (id: string, statuses: MastodonToot[]): ThreadReply[] => {
  const nodes = new Map<string, { node: ThreadReply; parentId?: string }>();
  for (const data of statuses) {
    if (data.id === id || nodes.has(data.id)) continue;
    nodes.set(data.id, {
      node: { id: data.id, post: { platform: "mastodon", data }, replies: [] },
      parentId: typeof data.in_reply_to_id === "string" ? data.in_reply_to_id : undefined,
    });
  }
  const roots: ThreadReply[] = [];
  const missingParents = new Map<string, ThreadReply>();
  for (const { node, parentId } of nodes.values()) {
    if (!parentId || parentId === id) {
      roots.push(node);
      continue;
    }
    if (parentId === node.id) continue;
    let parent = nodes.get(parentId)?.node ?? missingParents.get(parentId);
    if (!parent) {
      parent = { id: parentId, replies: [] };
      missingParents.set(parentId, parent);
      roots.push(parent);
    }
    parent.replies?.push(node);
  }
  return roots;
};

type BlueskyThread = AppBskyFeedGetPostThread.OutputSchema["thread"];

export const blueskyThreadItem = (thread: BlueskyThread): ThreadItem | undefined => {
  if (AppBskyFeedDefs.isThreadViewPost(thread) && thread.post?.uri) {
    return { id: thread.post.uri, post: { platform: "bluesky", data: thread.post } };
  }
  if (AppBskyFeedDefs.isNotFoundPost(thread) || AppBskyFeedDefs.isBlockedPost(thread)) return { id: thread.uri };
};

export const blueskyThreadParents = (root: AppBskyFeedDefs.ThreadViewPost): ThreadItem[] => {
  const parents: ThreadItem[] = [];
  const seen = new Set([root.post.uri]);
  let parent = root.parent;
  while (parent) {
    const item = blueskyThreadItem(parent);
    if (!item || seen.has(item.id)) break;
    parents.push(item);
    seen.add(item.id);
    parent = AppBskyFeedDefs.isThreadViewPost(parent) ? parent.parent : undefined;
  }
  return parents.reverse();
};

export const blueskyThreadReplies = (root: AppBskyFeedDefs.ThreadViewPost, depth: number): ThreadReply[] => {
  const seen = new Set([root.post.uri]);
  const children = (node: AppBskyFeedDefs.ThreadViewPost, remainingDepth: number): ThreadReply[] =>
    (node.replies ?? []).flatMap((reply) => {
      const item = blueskyThreadItem(reply);
      if (!item || seen.has(item.id)) return [];
      seen.add(item.id);
      if (!AppBskyFeedDefs.isThreadViewPost(reply)) return [item];
      return [
        {
          ...item,
          replies: remainingDepth > 1 ? children(reply, remainingDepth - 1) : undefined,
          hasMoreReplies: remainingDepth === 1 && Boolean(reply.post.replyCount),
        },
      ];
    });
  return children(root, depth);
};
