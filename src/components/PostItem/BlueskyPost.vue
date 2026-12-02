<script setup lang="ts">
import {
  deriveBlueskyPostKind,
  extractBlueskyAttachments,
  extractPrimaryRecord,
  extractQuotedRecord,
  extractRepostReason,
  extractReposter,
  resolveBlueskyFeedItemId,
} from "@/utils/bluesky";
import { ipcSend } from "@/utils/ipc";
import { resolveBlueskyPostUrl, resolveBlueskyProfileUrl } from "@/utils/blueskyWebUrl";
import { resolvePostCreatedAt } from "@/utils/postDate";
import { blueskyThreadTarget } from "@/utils/postThread";
import { AppBskyFeedDefs } from "@atproto/api";
import { Icon } from "@iconify/vue";
import { computed, type PropType } from "vue";
import PostAttachmentsContainer from "./PostAttachmentsContainer.vue";
import PostAttachments from "./PostAttachments.vue";
import { Attachment } from "@shared/types/post";
import BlueskyPostContent from "./BlueskyPostContent.vue";
import { BlueskyPostType } from "@/types/bluesky";
import PostActionDropdown from "./PostActionDropdown.vue";

const props = defineProps({
  post: {
    type: Object as PropType<AppBskyFeedDefs.FeedViewPost>,
    required: true,
  },
  lineStyle: {
    type: String as PropType<"all" | "line-1" | "line-2" | "line-3">,
    required: true,
  },
  currentInstanceUrl: {
    type: String as PropType<string>,
    required: false,
  },
  showReactions: {
    type: Boolean as PropType<boolean>,
    default: true,
  },
  showActions: {
    type: Boolean as PropType<boolean>,
    default: true,
  },
  showEmbeddedQuote: {
    type: Boolean,
    default: true,
  },
  canDelete: {
    type: Boolean as PropType<boolean>,
    default: false,
  },
  repostPending: {
    type: Boolean,
    default: false,
  },
  repostUri: {
    type: String as PropType<string | null>,
    default: undefined,
  },
  theme: {
    type: String as PropType<"default">,
    default: "default",
  },
});

const emit = defineEmits<{
  reply: [post: AppBskyFeedDefs.FeedViewPost];
  repost: [{ post: AppBskyFeedDefs.PostView }];
  quote: [{ post: AppBskyFeedDefs.PostView }];
  like: [{ uri: string; cid: string }];
  deleteLike: [{ uri: string }];
  deleteRepost: [{ postUri: string; repostUri: string }];
  requestDelete: [{ feedItemId: string; uri: string; isRepost: boolean }];
}>();

const record = computed(() => extractPrimaryRecord(props.post));

const postType = computed<BlueskyPostType[]>(() => deriveBlueskyPostKind(props.post));

const repostedBy = computed(() => extractReposter(props.post));

const repostReason = computed(() => extractRepostReason(props.post));

const quotedRecord = computed(() => extractQuotedRecord(props.post));

const originAuthor = computed(() => {
  if (postType.value[0] === "repost") {
    return repostedBy.value;
  }
  if (postType.value[0] === "quote" && props.showEmbeddedQuote) {
    return quotedRecord.value?.author;
  }
  return undefined;
});

const isLiked = computed(() => {
  return !!props.post.post.viewer?.like;
});

const repostRecordUri = computed(() => (props.post.post.viewer ? props.post.post.viewer.repost : props.repostUri));
const isReposted = computed(() => Boolean(repostRecordUri.value));

const postAttachments = computed<Attachment[]>(() => extractBlueskyAttachments(props.post));

const postCreatedAt = computed(() => resolvePostCreatedAt(props.post));
const threadTarget = computed(() => blueskyThreadTarget(props.post.post.uri, props.post.post));

const openPost = () => {
  const url = resolveBlueskyPostUrl(props.post.post.uri);
  if (url) ipcSend("open-url", { url });
};

const openUserPage = () => {
  ipcSend("open-url", {
    url: resolveBlueskyProfileUrl(props.post.post.author.did),
  });
};

const repost = () => {
  if (props.repostPending) return;
  emit("repost", { post: props.post.post });
};

const quote = () => {
  emit("quote", { post: props.post.post });
};

const toggleRepost = () => {
  if (isReposted.value) deleteRepost();
  else repost();
};

/**
 * Emit unrepost action for a native Bluesky repost created by the current viewer.
 */
const deleteRepost = () => {
  const repostUri = repostRecordUri.value;
  if (props.repostPending || !repostUri) return;
  emit("deleteRepost", { postUri: props.post.post.uri, repostUri });
};

/**
 * Emit reply action for this Bluesky post.
 */
const replyToPost = () => {
  emit("reply", props.post);
};

const toggleLike = () => {
  if (props.post.post.viewer?.like) {
    deleteLike();
  } else {
    like();
  }
};

const like = () => {
  emit("like", { uri: props.post.post.uri, cid: props.post.post.cid });
};

const deleteLike = () => {
  if (props.post.post.viewer?.like) {
    emit("deleteLike", { uri: props.post.post.viewer.like });
  }
};

/**
 * Resolve the Bluesky record that should be deleted for this feed item.
 */
const deleteTarget = computed(() => {
  const feedItemId = resolveBlueskyFeedItemId(props.post);
  const repostUri = repostReason.value?.uri;
  if (repostUri) {
    return { feedItemId, uri: repostUri, isRepost: true };
  }

  return { feedItemId, uri: props.post.post.uri, isRepost: false };
});

/**
 * Emit delete request for this post or repost activity.
 */
const requestDeletePost = () => {
  emit("requestDelete", deleteTarget.value);
};

const postActions = computed(() => [
  ...(props.showActions
    ? [
        { command: "reply", icon: "mingcute:message-2-line", label: "返信" },
        {
          command: isReposted.value ? "deleteRepost" : "repost",
          icon: "mingcute:repeat-fill",
          label: props.repostPending ? "リポスト処理中" : isReposted.value ? "リポスト解除" : "リポスト",
          disabled: props.repostPending,
        },
        { command: "quote", icon: "mingcute:quote-left-fill", label: "引用" },
        ...(props.canDelete ? [{ command: "delete", icon: "mingcute:delete-2-line", label: "削除" }] : []),
      ]
    : []),
  { command: "open", icon: "mingcute:external-link-line", label: "投稿を開く" },
]);

/**
 * Run a selected Bluesky post action from the dropdown command.
 */
const runPostAction = (command: string) => {
  switch (command) {
    case "reply":
      replyToPost();
      return;
    case "repost":
      repost();
      return;
    case "quote":
      quote();
      return;
    case "deleteRepost":
      deleteRepost();
      return;
    case "delete":
      requestDeletePost();
      return;
    case "open":
      openPost();
      return;
    default:
      return;
  }
};
</script>

<template>
  <div class="dote-post">
    <div class="post-data-group">
      <div class="post-content" :class="[]">
        <BlueskyPostContent
          :type="postType[0]"
          :author="props.post.post.author"
          :originAuthor="originAuthor"
          :record="record"
          :quotedRecord="quotedRecord"
          :lineStyle="props.lineStyle"
          :currentInstanceUrl="props.currentInstanceUrl"
          @openUserPage="openUserPage"
        />
        <BlueskyPostContent
          v-if="props.showEmbeddedQuote && postType[1] && quotedRecord"
          :type="postType[1]"
          :author="props.post.post.author"
          :originAuthor="quotedRecord?.author"
          :quotedRecord="quotedRecord"
          :lineStyle="props.lineStyle"
          :currentInstanceUrl="props.currentInstanceUrl"
          @openUserPage="openUserPage"
        />
      </div>
    </div>
    <PostAttachmentsContainer class="attachments" v-if="postAttachments.length">
      <PostAttachments :attachments="postAttachments" />
    </PostAttachmentsContainer>
    <div class="reactions" v-if="props.showReactions">
      <button
        v-if="props.showActions"
        type="button"
        class="reaction"
        :class="{ reacted: isReposted }"
        :disabled="props.repostPending"
        :aria-pressed="isReposted"
        :aria-label="isReposted ? 'リポスト解除' : 'リポスト'"
        :title="`Reposts: ${props.post.post.repostCount ?? 0}`"
        @click="toggleRepost"
      >
        <Icon class="repost-icon" icon="mingcute:repeat-fill" :aria-hidden="true" />
        <span class="count">{{ props.post.post.repostCount ?? 0 }}</span>
      </button>
      <button
        class="reaction"
        :class="{
          reacted: isLiked,
        }"
        @click="toggleLike"
        :title="`Favourites: ${props.post.post.likeCount}`"
      >
        <Icon class="star-icon" icon="mingcute:star-fill" />
        <span class="count">{{ props.post.post.likeCount }}</span>
      </button>
    </div>
    <PostActionDropdown
      :actions="postActions"
      :createdAt="postCreatedAt"
      :thread-target="threadTarget"
      :author="{
        did: props.post.post.author.did,
        name: props.post.post.author.displayName || props.post.post.author.handle,
      }"
      @select="runPostAction"
    />
  </div>
</template>

<style lang="scss" scoped>
.dote-post {
  position: relative;
  width: 100%;
  margin: 0;
  padding: 8px;
  background-color: transparent;

  &.indent-1 {
    padding-left: 24px;
  }

  & + .dote-post {
    border-top: 1px solid var(--dote-color-white-t1);
  }
}

.username {
  display: flex;
  align-items: center;
  height: 12px;
  color: var(--dote-color-white-t5);
  font-weight: bold;
  font-size: var(--font-size-10);
  line-height: var(--font-size-10);
  white-space: nowrap;
}

.dote-avatar {
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  margin: 0 0 auto 0;
  object-fit: cover;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 50%;
  &.mini {
    position: relative;
    top: 28px;
    z-index: 1;
    width: 20px;
    height: 20px;
  }

  &.origin-user {
    position: absolute;
    top: 12px;
    left: 0;
    width: 20px;
    height: 20px;
    margin-left: 0;
  }

  & + * {
    margin-left: 8px;
  }
}

.dote-post-content {
  position: relative;
  display: flex;
  width: 100%;

  > .dote-avatar {
    flex-shrink: 0;
  }
}

.dote-post-info {
  display: flex;
  align-items: flex-start;
  .acted-by {
    display: inline-flex;
    align-items: center;
    margin-left: 4px;
    opacity: 0.6;
    > svg {
      height: var(--font-size-12);
    }
    > .username {
      margin-left: 4px;
    }
  }

  & + .dote-post-content {
    margin-top: 4px;
  }
}

.dote-post-info .renote > .dote-post-body > .dote-avatar {
  width: 20px;
  height: 20px;
}

.text-container {
  min-height: calc(0.8rem * 2);
  overflow: hidden;
  color: var(--dote-color-white);
  font-size: 0.6rem;
  line-height: 0.8rem;
}

.attachments {
  margin-top: 4px;
}

.reactions {
  display: flex;
  gap: 4px;
  align-items: center;
  width: 100%;
  margin-top: 4px;
  overflow-x: scroll;
  overflow-y: hidden;
  border-radius: 4px;
  &::-webkit-scrollbar {
    display: none;
  }
  .reaction {
    display: inline-flex;
    align-items: center;
    justify-content: flex-start;
    height: 24px;
    padding: 0 2px;
    color: var(--dote-color-ink);
    background: transparent;
    border: none;
    border: 1px solid transparent;
    border-radius: 4px;
    &:not(.remote) {
      background-color: var(--dote-color-white-t1);
      cursor: pointer;
      &:hover {
        border: 1px solid var(--dote-color-white-t2);
      }
    }
    &.reacted {
      background-color: var(--dote-color-white-t2);
    }
    .emoji {
      height: 20px;
    }
    .emoji-default {
      color: #fff;
      font-size: 16px;
      line-height: 20px;
    }
    .count {
      margin-left: 4px;
      color: inherit;
      font-size: 12px;
      line-height: 20px;
    }
  }
}
</style>
