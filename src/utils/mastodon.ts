import type { MastodonChannelName } from "@shared/types/store";
import type { ApiErrorPayload } from "@shared/types/ipc";
import type { MastodonAccount, MastodonToot } from "@/types/mastodon";

export const mastodonChannelsMap: Record<MastodonChannelName, string> = {
  "mastodon:homeTimeline": "ホーム",
  "mastodon:localTimeline": "ローカル",
  "mastodon:publicTimeline": "公共",
  "mastodon:hashtag": "ハッシュタグ",
  "mastodon:list": "リスト",
  "mastodon:notifications": "通知",
  "mastodon:bookmarks": "ブックマーク",
};

export const mastodonChannels: MastodonChannelName[] = Object.keys(mastodonChannelsMap) as MastodonChannelName[];

export const needsMastodonAccountSettings = (error: ApiErrorPayload) =>
  error.status === 401 || error.status === 403 || error.code === "MASTODON_ACCOUNT_REQUIRED";

export const mastodonErrorMessage = (error: ApiErrorPayload, action: string) => {
  if (error.status === 403) return `${action}の権限がありません`;
  if (needsMastodonAccountSettings(error)) return `${action}にはMastodonアカウントの認証が必要です`;
  return `${action}できませんでした`;
};

export const mastodonAccountAddress = (account: MastodonAccount, instanceUrl: string) => {
  const acct = (account.acct || account.username).replace(/^@/, "");
  if (acct.includes("@")) return `@${acct}`;
  return `@${acct}@${new URL(instanceUrl).host}`;
};

/** Update the original list's matching statuses and preserve their boost wrappers. */
export const replaceRefreshedMastodonStatus = (
  posts: MastodonToot[],
  source: MastodonToot,
  updated: MastodonToot,
): MastodonToot[] => {
  if (!posts.includes(source)) return posts;
  return posts.map((post) => {
    if (post.id === updated.id) return updated;
    if (post.reblog?.id === updated.id) return { ...post, reblog: updated };
    return post;
  });
};

export const parseMastodonText = (text: string | null, emojis: { shortcode: string; url: string }[]): string => {
  return (
    text
      // emojiをimgに変換
      ?.replace(/:(\w+):/g, (match: any, p1: string) => {
        const emoji = emojis.find((emoji) => emoji.shortcode === p1);
        if (emoji) {
          return `<img src="${emoji.url}" alt="${emoji.shortcode}" class="emoji" />`;
        } else {
          return match;
        }
      }) ?? ""
  );
};
