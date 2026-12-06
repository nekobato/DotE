import type { AppBskyFeedDefs } from "@atproto/api";
import type { MisskeyNote } from "@shared/types/misskey";
import type { InstanceType } from "@shared/types/store";
import type { InjectionKey } from "vue";
import type { MastodonToot } from "./mastodon";

export type ThreadPost =
  | { platform: "misskey"; data: MisskeyNote }
  | { platform: "mastodon"; data: MastodonToot }
  | { platform: "bluesky"; data: AppBskyFeedDefs.PostView };

export type ThreadTarget = {
  platform: InstanceType;
  id: string;
  preview?: ThreadPost;
  initialTab?: ThreadTab;
};

export type ThreadTab = "replies" | "renotes";
export type ThreadItem = { id: string; post?: ThreadPost };
export type ThreadReply = ThreadItem & { replies?: ThreadReply[]; hasMoreReplies?: boolean };
export type ThreadReplyPage = { items: ThreadReply[]; cursor?: string };
export type ThreadRenotePage = { items: MisskeyNote[]; cursor?: string };

export type ThreadResult<T> = { status: "ready"; data: T } | { status: "error" | "unavailable" };
export type ThreadConversation = {
  post: ThreadResult<ThreadPost>;
  parents: ThreadResult<ThreadItem[]>;
  replies: ThreadResult<ThreadReplyPage>;
};

export type OpenPostThread = (target: ThreadTarget, trigger: HTMLElement | null) => void;
export const openPostThreadKey: InjectionKey<OpenPostThread | null> = Symbol("openPostThread");
