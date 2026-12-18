/** Required settings shared by the editor, timeline and stream. @module */
import type { Timeline } from "@shared/types/store";

/** Identify the feed independently of read markers and the order of saved option keys. */
export const timelineSourceKey = ({ id, userId, channel, updateInterval, options }: Timeline): string =>
  JSON.stringify([
    id,
    userId,
    channel,
    updateInterval,
    options?.channelId,
    options?.antennaId,
    options?.listId,
    options?.tag,
    options?.query,
    options?.feedUri,
    options?.searchSort,
  ]);

/** Identify the missing selection before any request is started. */
export const timelineSettingError = (timeline?: Timeline): string | undefined => {
  const options = timeline?.options;
  switch (timeline?.channel) {
    case "misskey:channel":
      if (!options?.channelId?.trim()) return "チャンネルを選択してください";
      break;
    case "misskey:antenna":
      if (!options?.antennaId?.trim()) return "アンテナを選択してください";
      break;
    case "misskey:userList":
    case "mastodon:list":
      if (!options?.listId?.trim()) return "リストを選択してください";
      break;
    case "misskey:hashtag":
    case "mastodon:hashtag":
      if (!options?.tag?.trim()) return "ハッシュタグを入力してください";
      break;
    case "misskey:search":
      if (!options?.query?.trim()) return "検索語を入力してください";
      break;
  }
};
