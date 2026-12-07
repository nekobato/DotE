import type { AppBskyFeedDefs } from "@atproto/api";
import type { PublishedPost } from "@shared/types/postDraft";
import { defineStore } from "pinia";
import { computed, reactive } from "vue";
import { ipcInvoke } from "@/utils/ipc";
import { useStore } from ".";
import { useBlueskyStore } from "./bluesky";
import { useTimelineStore } from "./timeline";

type Notice = {
  post: PublishedPost;
  reflecting: boolean;
  checking: boolean;
};

const blueskyReadDelays = [0, 500, 1_000, 1_500, 2_500, 4_000];
const noticeDurationMs = 8_000;

export const usePublishedPostStore = defineStore("publishedPost", () => {
  const store = useStore();
  const timeline = useTimelineStore();
  const bluesky = useBlueskyStore();
  const notices = reactive(new Map<string, Notice>());
  const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const current = computed(() => {
    const user = timeline.currentUser;
    const notice = user && notices.get(user.id);
    if (notice?.post.context.instanceId === user?.instanceId) return notice;
  });

  const dismiss = (userId: string) => {
    clearTimeout(expiryTimers.get(userId));
    expiryTimers.delete(userId);
    notices.delete(userId);
  };

  const expire = (notice: Notice) => {
    const { userId } = notice.post.context;
    clearTimeout(expiryTimers.get(userId));
    expiryTimers.set(
      userId,
      setTimeout(() => dismiss(userId), noticeDurationMs),
    );
  };

  const readBlueskyPost = async (notice: Notice, delays: number[]) => {
    const { context, id, timelineId } = notice.post;
    const { instanceId, userId } = context;
    if (notice.checking) return;
    notice.checking = true;
    try {
      for (const delay of delays) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        if (notices.get(userId) !== notice) return;

        const owner = store.users.find((user) => user.id === userId && user.instanceId === instanceId);
        const did = owner?.blueskySession?.did;
        if (!did || !id.startsWith("at://" + did + "/app.bsky.feed.post/")) return;
        const parentUri = context.mode === "reply" ? context.targetId : undefined;
        try {
          const result = await ipcInvoke("api", {
            method: "bluesky:getPosts",
            did,
            uris: parentUri ? [id, parentUri] : [id],
          });
          if (notices.get(userId) !== notice || !result.ok) continue;
          const posts: AppBskyFeedDefs.PostView[] = result.data?.posts ?? [];
          const post = posts.find((candidate) => candidate.uri === id && candidate.author.did === did);
          if (!post) continue;
          // getPosts returns PostView without the feed's hydrated reply context.
          if (
            !parentUri ||
            posts.some((candidate) => candidate.uri === parentUri && candidate.author.viewer?.following)
          ) {
            bluesky.insertLocalPosts([{ post }], { timelineId, userId });
          }
          notice.reflecting = false;
          expire(notice);
          return;
        } catch {
          // The create result is already confirmed. Only the read needs another attempt.
        }
      }
    } finally {
      notice.checking = false;
    }
  };

  const receive = (post: PublishedPost) => {
    const { userId, instanceId } = post.context;
    if (!store.users.some((user) => user.id === userId && user.instanceId === instanceId)) return;
    if (notices.get(userId)?.post.id === post.id) return;

    dismiss(userId);
    const notice = reactive({ post, reflecting: post.platform === "bluesky", checking: false });
    notices.set(userId, notice);

    if (post.platform === "bluesky") {
      void readBlueskyPost(notice, blueskyReadDelays);
    } else {
      timeline.insertPublishedPost(post);
      expire(notice);
    }
  };

  const refresh = async () => {
    const notice = current.value;
    if (notice?.reflecting) await readBlueskyPost(notice, [0]);
  };

  return { current, receive, refresh, dismiss };
});
