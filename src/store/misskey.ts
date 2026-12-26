import { captureTimelineRequest } from "./timelineRequest";
import { defineStore } from "pinia";
import { reactive } from "vue";
import { DotEPost, methodOfChannel, useStore, type TimelineStore } from ".";
import { useTimelineStore } from "./timeline";
import { ipcInvoke } from "@/utils/ipc";
import { MisskeyNote } from "@shared/types/misskey";
import type { ApiInvokeResult, MisskeyReaction } from "@shared/types/ipc";
import { updatePostAcrossTimelines } from "@/utils/updatePostAcrossTimelines";
import { removePostAcrossTimelines } from "@/utils/removePostAcrossTimelines";
import { resolveMisskeyNote } from "@/utils/misskey";
import { canVoteMisskeyPoll, type MisskeyPoll } from "@shared/misskey-poll";

type FetchNoteParams = {
  postId: string;
  instanceUrl: string;
  token: string;
  userId: string;
};

export const useMisskeyStore = defineStore("misskey", () => {
  const store = useStore();
  let timelineStore: ReturnType<typeof useTimelineStore>;
  const reactionEmojiRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const reactionEmojiRefreshInFlight = new Set<string>();
  const reactionEmojiRefreshPending = new Set<string>();
  const reactionEmojiRefreshDelay = 500;
  const pollVotesInFlight = reactive(new Set<string>());

  const isVotingInPoll = (userId: string, noteId: string) => pollVotesInFlight.has(`${userId}:${noteId}`);

  // 初期化時に循環参照を避けるため、遅延初期化
  const getTimelineStore = () => {
    if (!timelineStore) {
      timelineStore = useTimelineStore();
    }
    return timelineStore;
  };

  const reportApiError = (result: ApiInvokeResult<unknown>, message: string) => {
    if (result.ok) return;
    store.$state.errors.push({
      message,
    });
    console.error(message, result.error);
  };

  const unwrapApiResult = <T>(result: ApiInvokeResult<T>, message: string): T | undefined => {
    if (!result.ok) {
      reportApiError(result, message);
      return undefined;
    }
    return result.data;
  };

  const isMisskeyNotePost = (post: DotEPost): post is MisskeyNote => {
    return (post as MisskeyNote).reactionEmojis !== undefined;
  };

  const forEachMisskeyNote = (callback: (note: MisskeyNote) => void, options?: { userId?: string }) => {
    const visited = new WeakSet<MisskeyNote>();
    const traverse = (note?: MisskeyNote) => {
      if (!note || visited.has(note)) return;
      visited.add(note);
      callback(note);
      const renote = note.renote as MisskeyNote | undefined;
      if (renote) {
        traverse(renote);
      }
    };

    store.timelines.forEach((timeline: TimelineStore) => {
      if (options?.userId && timeline.userId !== options.userId) return;
      timeline.posts.forEach((post: DotEPost) => {
        if (!isMisskeyNotePost(post)) return;
        traverse(post);
      });
      timeline.pendingNewPosts?.forEach((post) => {
        if (isMisskeyNotePost(post)) traverse(post);
      });
      timeline.notifications?.forEach((notification) => {
        if ("note" in notification) traverse(notification.note as MisskeyNote);
      });
    });
  };

  const updateNotesById = (noteId: string, updater: (note: MisskeyNote) => void, options?: { userId?: string }) => {
    forEachMisskeyNote((note) => {
      if (note.id === noteId) {
        updater(note);
      }
    }, options);
  };

  const findNoteById = (noteId: string, options?: { userId?: string }): MisskeyNote | undefined => {
    let found: MisskeyNote | undefined;
    forEachMisskeyNote((note) => {
      if (!found && note.id === noteId) {
        found = note;
      }
    }, options);
    return found;
  };

  const incrementReaction = (note: MisskeyNote, reaction: string, value = 1) => {
    const current = note.reactions[reaction] ?? 0;
    note.reactions[reaction] = current + value;
  };

  const decrementReaction = (note: MisskeyNote, reaction: string) => {
    const current = note.reactions[reaction];
    if (!current) return;
    if (current <= 1) {
      delete note.reactions[reaction];
    } else {
      note.reactions[reaction] = current - 1;
    }
  };

  const addEmoji = async ({ postId, name }: { postId: string; name: string }) => {
    updateNotesById(postId, (note) => {
      incrementReaction(note, name);
    });
  };

  /**
   * Fetch one Misskey note without reporting UI errors.
   */
  const fetchNoteResult = async ({
    postId,
    instanceUrl,
    token,
  }: Omit<FetchNoteParams, "userId">): Promise<ApiInvokeResult<MisskeyNote>> => {
    return await ipcInvoke("api", {
      method: "misskey:getNote",
      instanceUrl,
      token,
      noteId: postId,
    });
  };

  /**
   * Fetch one Misskey note and apply it to all timelines for the same user.
   */
  const fetchNoteById = async ({ postId, instanceUrl, token, userId }: FetchNoteParams) => {
    const result = await fetchNoteResult({ postId, instanceUrl, token });
    const res = unwrapApiResult(result, `${postId}の取得失敗`);
    if (!res) return;
    uncertainReactions.delete(reactionKey(userId, res.id));
    updatePostAcrossTimelines(store.timelines, res, userId);
  };

  /** Bind each vote and refresh to the account that started it, even after a timeline switch. */
  const voteInPoll = async ({
    note,
    choice,
    userId,
    instanceUrl,
  }: {
    note: MisskeyNote;
    choice: number;
    userId: string;
    instanceUrl: string;
  }): Promise<boolean> => {
    const user = store.users.find((item) => item.id === userId);
    const instance = store.instances.find((item) => item.id === user?.instanceId);
    const target = findNoteById(note.id, { userId }) ?? note;
    const key = `${userId}:${note.id}`;
    if (
      !user ||
      instance?.type !== "misskey" ||
      instance.url !== instanceUrl ||
      !target.poll ||
      !canVoteMisskeyPoll(target.poll, choice) ||
      pollVotesInFlight.has(key)
    )
      return false;

    const token = user.token;
    const instanceId = user.instanceId;
    const previousVotes = target.poll.choices[choice].votes;
    pollVotesInFlight.add(key);
    const applyPoll = (poll: MisskeyPoll) => {
      const clone = () => ({ ...poll, choices: poll.choices.map((item) => ({ ...item })) });
      updateNotesById(
        note.id,
        (item) => {
          item.poll = clone();
        },
        { userId },
      );
      // Notifications and composer-independent views may not be cached in posts.
      note.poll = clone();
    };
    try {
      const result = await ipcInvoke("api", {
        method: "misskey:voteInPoll",
        instanceUrl,
        token,
        noteId: note.id,
        choice,
      });
      const refreshed = await fetchNoteResult({ postId: note.id, instanceUrl, token }).catch(() => undefined);
      const currentUser = store.users.find((item) => item.id === userId);
      if (
        currentUser?.token !== token ||
        currentUser.instanceId !== instanceId ||
        store.instances.find((item) => item.id === instanceId)?.url !== instanceUrl
      )
        return false;
      if (refreshed?.ok && refreshed.data?.poll) {
        applyPoll(refreshed.data.poll);
        if (refreshed.data.poll.choices[choice]?.isVoted) return true;
      }
      if (result.ok) {
        // A successful 204 is definitive even when the follow-up read is stale or unavailable.
        const poll = target.poll ?? note.poll;
        if (poll)
          applyPoll({
            ...poll,
            choices: poll.choices.map((item, index) =>
              index === choice && !item.isVoted
                ? { ...item, votes: Math.max(item.votes, previousVotes + 1), isVoted: true }
                : { ...item },
            ),
          });
        return true;
      }
      reportApiError(result, "投票に失敗しました。投稿を更新してからもう一度お試しください");
      return false;
    } catch {
      return false;
    } finally {
      pollVotesInFlight.delete(key);
    }
  };

  // Remember uncertain results without retaining credentials or retrying a mutation.
  const uncertainReactions = reactive(new Map<string, { userId: string; instanceUrl: string; postId: string }>());
  /** Keep reaction status scoped to the selected account and server. */
  const reactionKey = (userId: string, postId: string) => JSON.stringify([userId, postId]);
  /** Show a pending confirmation on every copy of this note for this account. */
  const isReactionUnconfirmed = (userId: string, postId: string) => uncertainReactions.has(reactionKey(userId, postId));

  /** Verify ambiguous results using the same account, never the newly selected one. */
  const confirmReaction = async (target: FetchNoteParams) => {
    const { userId, instanceUrl, postId } = target;
    const key = reactionKey(userId, postId);
    const pending = uncertainReactions.get(key);
    const result = await fetchNoteResult(target).catch(() => undefined);
    if (uncertainReactions.get(key) !== pending) return;
    if (!result?.ok || result.data?.id !== postId) {
      uncertainReactions.set(key, { userId, instanceUrl, postId });
      return;
    }
    uncertainReactions.delete(key);
    updatePostAcrossTimelines(store.timelines, result.data, userId);
    return result.data;
  };

  /** Recheck only this active account's uncertain reactions after reconnecting. */
  const refreshUnconfirmedReactions = async () => {
    const { currentUser, currentInstance } = getTimelineStore();
    if (!currentUser || !currentInstance) return;
    for (const target of [...uncertainReactions.values()]) {
      if (target.userId === currentUser.id && target.instanceUrl === currentInstance.url) {
        await confirmReaction({ ...target, token: currentUser.token });
      }
    }
  };

  /** Display a change only after the server accepts it or a note lookup confirms it. */
  const setMyReaction = async (target: FetchNoteParams, reaction?: string): Promise<boolean> => {
    const { postId, userId, token, instanceUrl } = target;
    const result = await ipcInvoke("api", {
      method: reaction ? "misskey:createReaction" : "misskey:deleteReaction",
      instanceUrl,
      token,
      noteId: postId,
      ...(reaction ? { reaction } : {}),
    }).catch(() => undefined);
    if (!result?.ok) {
      const confirmed = await confirmReaction(target);
      if (!confirmed) {
        store.errors.push({ message: "リアクションの送信結果を確認できません。再接続後に投稿を確認してください" });
        return false;
      }
      if (reaction ? confirmed.myReaction === reaction : !confirmed.myReaction) return true;
      store.errors.push({
        message: reaction ? "リアクションの追加に失敗しました" : "リアクションの削除に失敗しました",
      });
      return false;
    }

    updateNotesById(
      postId,
      (note) => {
        if (note.myReaction) decrementReaction(note, note.myReaction);
        note.myReaction = reaction;
        if (reaction) incrementReaction(note, reaction);
      },
      { userId },
    );
    return true;
  };

  /** Check the picker owner before starting and pin the destination through both steps of a replacement. */
  const toggleMyReaction = async ({ userId, instanceUrl, postId, reaction }: MisskeyReaction): Promise<boolean> => {
    const timeline = getTimelineStore();
    const user = timeline.currentUser;
    const instance = timeline.currentInstance;
    if (!user?.token || user.id !== userId || instance?.type !== "misskey" || instance.url !== instanceUrl) {
      store.errors.push({ message: "アカウントが切り替わったため、リアクションを中止しました" });
      return false;
    }
    const post = timeline.current?.posts.find((item) => item.id === postId);
    if (!post || !isMisskeyNotePost(post)) {
      store.errors.push({ message: "リアクション先のノートが見つかりません。タイムラインで開き直してください" });
      return false;
    }
    if (!reaction) return false;
    const note = resolveMisskeyNote(post);
    const target = { userId, instanceUrl, postId: note.id, token: user.token };
    if (isReactionUnconfirmed(userId, note.id)) {
      // A repeat click must not undo a reaction that may already have succeeded.
      const confirmed = await confirmReaction(target);
      if (!confirmed) store.errors.push({ message: "リアクションの状態を確認できません" });
      return false;
    }
    if (note.myReaction === reaction) return setMyReaction(target);
    if (note.myReaction) {
      if (!(await setMyReaction(target))) return false;
      if (
        !store.users.some(
          (item) => item.id === userId && item.token === target.token && item.instanceId === instance.id,
        ) ||
        !store.instances.some((item) => item.id === instance.id && item.url === instanceUrl && item.type === "misskey")
      ) {
        store.errors.push({ message: "アカウント情報が変更されたため、リアクションの追加を中止しました" });
        return false;
      }
    }
    return setMyReaction(target, reaction);
  };

  const updatePost = async ({ postId }: { postId: string }) => {
    const timeline = getTimelineStore();
    if (!store.timelines[timeline.currentIndex] || !timeline.currentUser) return;

    const instanceUrl = timeline.currentInstance?.url;
    if (!instanceUrl) return;
    await fetchNoteById({
      postId,
      instanceUrl,
      token: timeline.currentUser.token,
      userId: timeline.currentUser.id,
    });
  };

  /**
   * Delete my Misskey note and remove it from every local timeline for that account.
   */
  const deleteNote = async ({ postId, userId }: { postId: string; userId: string }): Promise<boolean> => {
    const user = store.$state.users.find((user) => user.id === userId);
    const instance = store.$state.instances.find((instance) => instance.id === user?.instanceId);
    if (!user || instance?.type !== "misskey") {
      store.$state.errors.push({ message: "Misskeyの削除対象アカウントが見つかりませんでした" });
      return false;
    }

    const result = await ipcInvoke("api", {
      method: "misskey:deleteNote",
      instanceUrl: instance.url,
      token: user.token,
      noteId: postId,
    });
    if (!result.ok) {
      reportApiError(result, `${postId}の投稿削除失敗`);
      return false;
    }

    removePostAcrossTimelines(store.timelines, userId, postId);
    return true;
  };

  /** Apply a captured reaction only to the account that received it. */
  const addReaction = ({ postId, reaction, userId }: { postId: string; reaction: string; userId: string }) => {
    updateNotesById(postId, (note) => incrementReaction(note, reaction), { userId });
  };

  /** Remove a captured reaction without changing another account's copy. */
  const removeReaction = ({ postId, reaction, userId }: { postId: string; reaction: string; userId: string }) => {
    updateNotesById(postId, (note) => decrementReaction(note, reaction), { userId });
  };

  const normalizeReactionEmojiKey = (reaction: string) => {
    return reaction.replace(/:|@\./g, "");
  };

  type StreamEmoji = { url?: unknown } | string | null | undefined;

  const isEmojiUrl = (emoji: unknown): emoji is string => {
    return typeof emoji === "string" && (/^https?:\/\//.test(emoji) || emoji.startsWith("data:"));
  };

  const extractEmojiUrl = (emoji: StreamEmoji): string | undefined => {
    if (!emoji) return undefined;
    if (isEmojiUrl(emoji)) return emoji;
    if (typeof emoji === "object") {
      const url = (emoji as { url?: unknown }).url;
      if (typeof url === "string" && url.length > 0) return url;
    }
    return undefined;
  };

  const getLocalEmojiUrl = (reactionKey: string) => {
    const timeline = getTimelineStore();
    const instance = timeline.currentInstance;
    if (!instance || instance.type !== "misskey") return undefined;
    return instance.misskey?.emojis?.find((emoji) => emoji.name === reactionKey)?.url;
  };

  const applyReactionEmojiFromStream = ({
    postId,
    userId,
    reaction,
    emoji,
  }: {
    postId: string;
    userId: string;
    reaction: string;
    emoji?: StreamEmoji;
  }) => {
    if (!emoji) return false;
    if (!reaction.startsWith(":")) return false;
    const reactionKey = normalizeReactionEmojiKey(reaction);
    if (!reactionKey) return false;

    const url = extractEmojiUrl(emoji) ?? getLocalEmojiUrl(reactionKey);
    if (!url) return false;

    updateNotesById(
      postId,
      (note) => {
        note.reactionEmojis[reactionKey] = url;
      },
      { userId },
    );
    return true;
  };

  const hasReactionEmoji = (note: MisskeyNote, reactionKey: string) => {
    if (note.reactionEmojis?.[reactionKey]) return true;
    const renote = note.renote as MisskeyNote | undefined;
    return Boolean(renote?.reactionEmojis?.[reactionKey]);
  };

  const shouldRefreshReactionEmoji = (postId: string, reaction: string, userId: string) => {
    if (!reaction.startsWith(":")) return false;
    const note = findNoteById(postId, { userId });
    if (!note) return false;
    if (!note.reactions?.[reaction]) return false;
    const reactionKey = normalizeReactionEmojiKey(reaction);
    if (!reactionKey) return false;
    return !hasReactionEmoji(note, reactionKey);
  };

  const scheduleReactionEmojiRefresh = (params: FetchNoteParams) => {
    const timerKey = `${params.userId}:${params.postId}`;
    if (reactionEmojiRefreshInFlight.has(timerKey)) {
      reactionEmojiRefreshPending.add(timerKey);
      return;
    }
    const existingTimer = reactionEmojiRefreshTimers.get(timerKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(async () => {
      reactionEmojiRefreshTimers.delete(timerKey);
      if (reactionEmojiRefreshInFlight.has(timerKey)) {
        reactionEmojiRefreshPending.add(timerKey);
        return;
      }
      reactionEmojiRefreshInFlight.add(timerKey);
      try {
        await fetchNoteById(params);
      } finally {
        reactionEmojiRefreshInFlight.delete(timerKey);
        if (reactionEmojiRefreshPending.has(timerKey)) {
          reactionEmojiRefreshPending.delete(timerKey);
          scheduleReactionEmojiRefresh(params);
        }
      }
    }, reactionEmojiRefreshDelay);
    reactionEmojiRefreshTimers.set(timerKey, timer);
  };

  const ensureReactionEmoji = ({
    postId,
    reaction,
    emoji,
  }: {
    postId: string;
    reaction: string;
    emoji?: StreamEmoji;
  }) => {
    const timeline = getTimelineStore();
    const currentUser = timeline.currentUser;
    const instanceUrl = timeline.currentInstance?.url;
    if (!currentUser || !instanceUrl) return;

    if (!reaction.startsWith(":")) return;
    const reactionKey = normalizeReactionEmojiKey(reaction);
    if (!reactionKey) return;

    if (applyReactionEmojiFromStream({ postId, reaction, emoji, userId: currentUser.id })) return;

    if (getLocalEmojiUrl(reactionKey)) return;

    if (!shouldRefreshReactionEmoji(postId, reaction, currentUser.id)) return;

    scheduleReactionEmojiRefresh({
      postId,
      instanceUrl,
      token: currentUser.token,
      userId: currentUser.id,
    });
  };

  /** Only use credentials belonging to the account edited in this settings row. */
  const selectionAccess = (userId: string) => {
    const user = store.users.find((item) => item.id === userId);
    const instance = store.instances.find((item) => item.id === user?.instanceId);
    if (user?.token && instance?.type === "misskey") return { instanceUrl: instance.url, token: user.token };
  };

  /** Load followed channels for the selected account. */
  const getFollowedChannels = async (userId: string) => {
    const access = selectionAccess(userId);
    if (!access) return [];
    const result = await ipcInvoke("api", { method: "misskey:getFollowedChannels", ...access });
    return unwrapApiResult(result, "チャンネルの取得に失敗しました") ?? [];
  };

  /** Load antennas for the selected account. */
  const getMyAntennas = async (userId: string) => {
    const access = selectionAccess(userId);
    if (!access) return [];
    const result = await ipcInvoke("api", { method: "misskey:getMyAntennas", ...access });
    return unwrapApiResult(result, "アンテナの取得に失敗しました") ?? [];
  };

  /** Load lists for the selected account. */
  const getUserLists = async (userId: string) => {
    const access = selectionAccess(userId);
    if (!access) return [];
    const result = await ipcInvoke("api", { method: "misskey:getUserLists", ...access, userId });
    return unwrapApiResult(result, "リストの取得に失敗しました") ?? [];
  };

  const fetchPosts = async (isLatest = () => true) => {
    const timeline = getTimelineStore();
    const request = captureTimelineRequest(store, timeline);
    if (!timeline.current || !timeline.currentUser || !timeline.currentInstance) {
      throw new Error("ユーザーが見つかりませんでした");
    }
    const target = timeline.current;
    const previousIds = new Set(target.posts.map(({ id }) => id));

    const result = await ipcInvoke("api", {
      method: methodOfChannel[timeline.current.channel],
      instanceUrl: timeline.currentInstance.url,
      channelId: timeline.current.options?.channelId, // option
      antennaId: timeline.current.options?.antennaId, // option
      listId: timeline.current.options?.listId, // option
      query: timeline.current.options?.query, // option
      tag: timeline.current.options?.tag, // option
      token: timeline.currentUser.token,
      limit: 40,
    });

    if (!isLatest() || !request.isValid()) return;
    const data = unwrapApiResult(result, `${timeline.currentInstance?.name}のタイムラインを取得できませんでした`);
    if (!Array.isArray(data)) return false;

    if (target.channel === "misskey:notifications") {
      timeline.mergeNotificationPage(target, data);
    } else if (timeline.current?.id === target.id && timeline.current.channel === target.channel) {
      timeline.setPosts(data, previousIds);
    }
    return true;
  };

  const fetchDiffPosts = async () => {
    const timeline = getTimelineStore();
    const request = captureTimelineRequest(store, timeline);
    const sinceId = timeline.newestServerPostId();
    if (!sinceId) return timeline.fetchInitialPosts();
    if (timeline.current && timeline.currentUser && timeline.currentInstance) {
      try {
        const result = await ipcInvoke("api", {
          method: methodOfChannel[timeline.current.channel],
          instanceUrl: timeline.currentInstance.url,
          token: timeline.currentUser.token,
          channelId: timeline.current.options?.channelId, // option
          antennaId: timeline.current.options?.antennaId, // option
          listId: timeline.current.options?.listId, // option
          query: timeline.current.options?.query, // option
          tag: timeline.current.options?.tag, // option
          sinceId,
          limit: 40,
        });
        if (!request.isCurrent()) return;
        const data = unwrapApiResult(
          result,
          `${timeline.currentInstance?.name}の追加タイムラインを取得できませんでした`,
        );
        if (!Array.isArray(data) || data.length === 0) return;
        timeline.mergeFetchedPosts(data, sinceId);
      } catch (e) {
        if (!request.isCurrent()) return;
        store.$state.errors.push({
          message: `${timeline.currentInstance?.name}の追加タイムラインを取得できませんでした`,
        });
      }
    } else {
      throw new Error("user not found");
    }
  };

  return {
    addEmoji,
    toggleMyReaction,
    isReactionUnconfirmed,
    refreshUnconfirmedReactions,
    voteInPoll,
    isVotingInPoll,
    deleteNote,
    updatePost,
    ensureReactionEmoji,
    addReaction,
    removeReaction,
    getFollowedChannels,
    getMyAntennas,
    getUserLists,
    fetchPosts,
    fetchDiffPosts,
  };
});
