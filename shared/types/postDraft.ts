import type { AppBskyFeedDefs } from "@atproto/api";
import type { BlueskyReplyRef } from "./bluesky";
import type { MastodonVisibility } from "./mastodon";
import type { MastodonToot } from "../../src/types/mastodon";
import type { MisskeyPollDraft, MisskeyPollInput } from "../misskey-poll";
import type { MisskeyEntities, MisskeyNote } from "./misskey";
import type { InstanceType } from "./store";

export type PostComposerPayload = {
  post?: MisskeyNote | MastodonToot | AppBskyFeedDefs.PostView;
  emojis?: MisskeyEntities.EmojiSimple[];
  mode?: "boost" | "reply" | "quote";
  replyToId?: string;
  blueskyReplyTo?: BlueskyReplyRef;
  timelineId?: string;
  userId?: string;
};

export type PostDraftContext = {
  userId: string;
  instanceId: string;
  mode: "post" | "reply" | "quote";
  targetId?: string;
};

export type DraftAttachment = {
  id: string;
  name: string;
  type: string;
  size: number;
  altText?: string;
  aspectRatio?: { width: number; height: number };
  fileDataBase64?: string;
};

export type PostDraftContent = {
  text: string;
  cw: string;
  misskey: {
    visibility: "public" | "home" | "followers" | null;
    localOnly: boolean;
    noExtractMentions: boolean;
    noExtractHashtags: boolean;
    noExtractEmojis: boolean;
    noExtractLinks: boolean;
    poll: MisskeyPollDraft | null;
  };
  mastodon: {
    visibility: MastodonVisibility | "";
    sensitive: boolean;
    language: string;
  };
  blueskyLanguages: string;
  attachments: DraftAttachment[];
};

export type PostDraftStatus = "editing" | "failed" | "pending" | "retrying" | "unknown" | "unposted";
export type PostFailure = "auth" | "validation" | "media" | "rate-limit" | "rejected" | "preparation";

export type PostDraftSummary = {
  context: PostDraftContext;
  platform: InstanceType;
  revision: string;
  updatedAt: number;
  excerpt: string;
  status: PostDraftStatus;
  source: Omit<PostComposerPayload, "emojis" | "mode" | "userId">;
};

export type PostDraft = PostDraftSummary & {
  content: PostDraftContent;
  failure?: PostFailure;
  /** An earlier request cannot safely be replayed verbatim. */
  retryBlockedReason?: string;
};

export type PostRequest =
  | {
      platform: "misskey";
      text: string | null;
      cw: string | null;
      visibility?: string;
      visibleUserIds?: string[];
      localOnly: boolean;
      noExtractMentions: boolean;
      noExtractHashtags: boolean;
      noExtractEmojis: boolean;
      noExtractLinks: boolean;
      replyId?: string | null;
      renoteId?: string | null;
      poll?: MisskeyPollInput;
      fileIds?: string[];
    }
  | {
      platform: "mastodon";
      status: string;
      inReplyToId?: string;
      mediaIds?: string[];
      sensitive: boolean;
      spoilerText: string;
      visibility?: MastodonVisibility;
      language?: string;
    }
  | {
      platform: "bluesky";
      text: string;
      replyTo?: BlueskyReplyRef;
      quote?: BlueskyReplyRef["parent"];
      images?: { blob: unknown; alt?: string; aspectRatio?: DraftAttachment["aspectRatio"] }[];
      langs?: string[];
    };

export type PublishedPost = {
  context: PostDraftContext;
  timelineId?: string;
  id: string;
  url?: string;
} & (
  { platform: "misskey"; post: MisskeyNote } | { platform: "mastodon"; post: MastodonToot } | { platform: "bluesky" }
);

export type PostDraftResult =
  | { status: "succeeded"; id: string }
  | { status: "failed"; failure: PostFailure }
  | { status: "unknown" | "unposted" | "pending" | "retrying" };

type DraftVersion = { context: PostDraftContext; revision: string };

export type PostDraftCommand =
  | { action: "list" }
  | { action: "load"; context: PostDraftContext }
  | {
      action: "save";
      context: PostDraftContext;
      revision: string | null;
      source: PostDraft["source"];
      content: PostDraftContent;
    }
  | (DraftVersion &
      (
        | { action: "publish"; request: PostRequest }
        | { action: "fail"; failure: PostFailure }
        | { action: "retry" }
        | { action: "check" }
        | { action: "discard"; confirmUnknown?: boolean }
      ));

export type PostDraftReplies = {
  list: PostDraftSummary[];
  load: PostDraft | null;
  save: PostDraftSummary;
  publish: PostDraftResult;
  fail: PostDraftResult;
  retry: PostDraftResult;
  check: PostDraftResult;
  discard: null;
};

export type PostDraftCommandResult = PostDraftReplies[keyof PostDraftReplies];

export const isPostResultUnresolved = (status?: PostDraftStatus) =>
  status === "pending" || status === "retrying" || status === "unknown" || status === "unposted";

export const postDraftContextKey = ({ instanceId, userId, mode, targetId }: PostDraftContext): string =>
  JSON.stringify([instanceId, userId, mode, targetId ?? null]);
