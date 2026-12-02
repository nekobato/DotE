import type { AppBskyFeedDefs } from "@atproto/api";

export type BlueskySearchSort = "latest" | "top";

export type BlueskyFeedEntry = {
  uri: string;
  name: string;
};

export type BlueskyPostPage = {
  feed: AppBskyFeedDefs.FeedViewPost[];
  cursor?: string;
};
