export type MastodonSearchType = "accounts" | "statuses";
export const MASTODON_SEARCH_PAGE_SIZE = 20;

export const mastodonRelationshipActions = ["follow", "unfollow", "mute", "unmute", "block", "unblock"] as const;
export type MastodonRelationshipAction = (typeof mastodonRelationshipActions)[number];
