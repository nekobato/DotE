export type MastodonSearchType = "accounts" | "statuses";
/** Mastodon audiences ordered from the widest to the narrowest. */
export const mastodonVisibilities = ["public", "unlisted", "private", "direct"] as const;
export type MastodonVisibility = (typeof mastodonVisibilities)[number];
export const MASTODON_SEARCH_PAGE_SIZE = 20;

export const mastodonRelationshipActions = ["follow", "unfollow", "mute", "unmute", "block", "unblock"] as const;
export type MastodonRelationshipAction = (typeof mastodonRelationshipActions)[number];
