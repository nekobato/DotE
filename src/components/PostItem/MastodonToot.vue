<script setup lang="ts">
import { ipcSend } from "@/utils/ipc";
import { Icon } from "@iconify/vue";
import { computed, inject, ref, shallowRef, watch, type PropType } from "vue";
import PostAttachments from "./PostAttachments.vue";
import { MastodonToot } from "@/types/mastodon";
import { parseMastodonText } from "@/utils/mastodon";
import { vSafeHtml } from "@/utils/safeHtmlDirective";
import { resolvePostCreatedAt } from "@/utils/postDate";
import { mastodonThreadTarget } from "@/utils/postThread";
import PostAttachmentsContainer from "./PostAttachmentsContainer.vue";
import PostActionDropdown from "./PostActionDropdown.vue";
import MastodonFeedback from "@/components/MastodonDiscovery/MastodonFeedback.vue";
import { useMastodonStore } from "@/store/mastodon";
import { mastodonViewActionsKey } from "@/types/mastodon-discovery";
import type { ApiErrorPayload } from "@shared/types/ipc";

const props = defineProps({
  post: {
    type: Object as PropType<MastodonToot>,
    required: true,
  },
  lineStyle: {
    type: String as PropType<"all" | "line-1" | "line-2" | "line-3">,
    required: true,
  },
  instanceUrl: {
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
  canDelete: {
    type: Boolean as PropType<boolean>,
    default: false,
  },
  theme: {
    type: String as PropType<"default">,
    default: "default",
  },
});

const emit = defineEmits(["refreshPost", "reaction", "favourite", "boost", "reply", "requestDelete"]);

const actions = inject(mastodonViewActionsKey, null);
const mastodon = actions && useMastodonStore();
const userId = computed(() => actions?.userId.value);
const post = computed(() => {
  return props.post.reblog || props.post;
});
const localFavourite = shallowRef<Pick<MastodonToot, "favourited" | "favourites_count">>();
const favourite = computed(() => localFavourite.value ?? post.value);
const favouriting = ref(false);
const bookmarkError = shallowRef<ApiErrorPayload>();
const favouriteError = shallowRef<ApiErrorPayload>();
const bookmarked = computed(() => Boolean(userId.value && mastodon?.isBookmarked(userId.value, post.value)));
const bookmarkPending = computed(() =>
  Boolean(userId.value && mastodon?.isBookmarkPending(userId.value, post.value.id)),
);
const bookmarkLabel = computed(() => (bookmarked.value ? "ブックマークを解除" : "ブックマークに追加"));
watch(post, () => {
  localFavourite.value = undefined;
});

const postCreatedAt = computed(() => resolvePostCreatedAt(post.value));
const threadTarget = computed(() => mastodonThreadTarget(props.post));

const postType = computed(() => {
  if (props.post.reblog) {
    return "reblog";
  }
  if (props.post.in_reply_to_id) {
    return "reply";
  } else {
    return "note";
  }
});

const postAtttachments = computed(() => {
  const files = post.value.media_attachments;
  return files.map((file) => ({
    type: file.type as "image" | "video" | "audio",
    url: file.url ?? undefined,
    thumbnailUrl: file.preview_url || "",
    size: {
      width: file.meta?.original?.width,
      height: file.meta?.original?.height,
    },
    isSensitive: post.value.sensitive,
  }));
});

const toggleFavourite = async () => {
  const target = post.value;
  const payload = { id: target.id, favourited: favourite.value.favourited };
  if (!mastodon) {
    emit("favourite", payload);
    return;
  }
  if (favouriting.value) return;
  favouriting.value = true;
  favouriteError.value = undefined;
  try {
    const result = await mastodon.toggleFavourite(payload);
    if (target.id !== post.value.id || !result) return;
    if (result.ok) localFavourite.value = result.data;
    else favouriteError.value = result.error;
  } finally {
    favouriting.value = false;
  }
};

const toggleBookmark = async () => {
  const owner = userId.value;
  const target = post.value;
  if (!mastodon || !owner) return;
  bookmarkError.value = undefined;
  const result = await mastodon.toggleBookmark(owner, target);
  if (result && !result.ok && owner === userId.value && target.id === post.value.id) {
    bookmarkError.value = result.error;
  }
};

const refreshPost = () => {
  emit("refreshPost", { id: post.value.id });
};

const openPost = () => {
  ipcSend("open-url", { url: new URL(post.value.url).toString() });
};

const openUserPage = (user: MastodonToot["account"], event: MouseEvent) => {
  if (actions && user.id && userId.value) actions.openProfile(user, event.currentTarget as HTMLElement);
  else ipcSend("open-url", { url: user.url });
};

/**
 * Emit reply action for this toot.
 */
const replyToPost = () => {
  emit("reply", post.value);
};

/**
 * Emit boost action for this toot.
 */
const boostPost = () => {
  emit("boost", post.value);
};

/**
 * Emit delete request for this toot or boost wrapper.
 */
const requestDeletePost = () => {
  emit("requestDelete", {
    postId: props.post.id,
    targetId: post.value.id,
    isReblog: Boolean(props.post.reblog),
  });
};

const postActions = computed(() => [
  ...(props.showActions
    ? [
        { command: "reply", icon: "mingcute:message-2-line", label: "返信" },
        { command: "boost", icon: "mingcute:repeat-fill", label: "ブースト" },
        ...(props.canDelete ? [{ command: "delete", icon: "mingcute:delete-2-line", label: "削除" }] : []),
        ...(actions && userId.value && !actions.isOwnAccount(post.value.account)
          ? [{ command: "report", icon: "mingcute:flag-1-line", label: "通報…" }]
          : []),
        { command: "refresh", icon: "mingcute:refresh-1-line", label: "更新" },
      ]
    : []),
  { command: "open", icon: "mingcute:external-link-line", label: "投稿を開く" },
]);

/**
 * Run a selected Mastodon post action from the dropdown command.
 */
const runPostAction = (command: string) => {
  switch (command) {
    case "reply":
      replyToPost();
      return;
    case "boost":
      boostPost();
      return;
    case "delete":
      requestDeletePost();
      return;
    case "refresh":
      refreshPost();
      return;
    case "report":
      actions?.openReport({ account: post.value.account, statusId: post.value.id });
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
      <div class="toot-content" :class="[postType]">
        <div class="dote-post-info">
          <button class="username" type="button" @click="openUserPage(post.account, $event)">
            {{ post.account.display_name || post.account.username }}
          </button>
          <div class="renoted-by" v-if="postType === 'reblog'">
            <Icon icon="mingcute:refresh-3-line" />
            <button class="username origin" type="button" @click="openUserPage(props.post.account, $event)">
              {{ props.post.account.display_name || props.post.account.username }}
            </button>
          </div>
        </div>
        <div class="dote-post-content" :class="[props.lineStyle]">
          <button
            class="dote-avatar"
            :class="{ mini: postType === 'reblog' }"
            type="button"
            tabindex="-1"
            :aria-label="(post.account.display_name || post.account.username) + 'のプロフィール'"
            @click="openUserPage(post.account, $event)"
          >
            <img v-if="post.account.avatar" :src="post.account.avatar" alt="" />
          </button>
          <div class="text-container" :class="[lineStyle]">
            <span class="text" v-safe-html="parseMastodonText(post.content, post.emojis)">{{ post.content }}</span>
          </div>
        </div>
      </div>
    </div>
    <PostAttachmentsContainer class="attachments" v-if="postAtttachments.length">
      <PostAttachments :attachments="postAtttachments" />
    </PostAttachmentsContainer>
    <div class="reactions" v-if="props.showReactions">
      <button
        class="reaction"
        type="button"
        :class="{ reacted: favourite.favourited }"
        :aria-label="favourite.favourited ? 'お気に入りを解除' : 'お気に入りに追加'"
        :aria-pressed="favourite.favourited"
        :disabled="favouriting"
        @click="toggleFavourite"
        :title="`Favourites: ${favourite.favourites_count}`"
      >
        <Icon class="star-icon" icon="mingcute:star-fill" aria-hidden="true" />
        <span class="count">{{ favourite.favourites_count }}</span>
      </button>
      <button
        v-if="userId && props.showActions"
        class="bookmark nn-button type-ghost"
        :class="{ 'is-saved': bookmarked }"
        type="button"
        :aria-label="bookmarkLabel"
        :aria-pressed="bookmarked"
        :title="bookmarkLabel"
        :disabled="bookmarkPending"
        @click="toggleBookmark"
      >
        <Icon
          class="nn-icon size-xsmall"
          :icon="bookmarked ? 'mingcute:bookmark-fill' : 'mingcute:bookmark-line'"
          aria-hidden="true"
        />
      </button>
    </div>
    <MastodonFeedback v-if="bookmarkError" :error="bookmarkError" action="ブックマークを変更" />
    <MastodonFeedback v-if="favouriteError" :error="favouriteError" action="お気に入りを変更" />
    <PostActionDropdown
      :actions="postActions"
      :createdAt="postCreatedAt"
      :thread-target="threadTarget"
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
      color: #fff;
      font-size: 12px;
      line-height: 20px;
    }
    .star-icon {
      width: 16px;
      height: 16px;
      color: var(--dote-color-white);
    }
  }
}

.bookmark.nn-button {
  justify-content: center;
  min-width: 24px;
  min-height: 24px;
  padding: 0;
  color: var(--color-text-body);

  &.is-saved {
    color: light-dark(var(--color-text-link-active), var(--color-blue));
  }

  > .nn-icon {
    width: 16px;
    height: 16px;
    color: inherit;
  }
}

.toot-content {
  .post-type-mark {
    flex: 0 0 auto;
    width: 16px;
    height: 16px;
    color: #adadad;
  }
  .username {
    display: flex;
    align-items: center;
    height: 12px;
    padding: 0;
    color: var(--dote-color-white-t5);
    font-weight: bold;
    font-size: var(--font-size-10);
    line-height: var(--font-size-10);
    white-space: nowrap;
    background: transparent;
    border: none;
  }

  .username,
  .dote-avatar {
    cursor: pointer;
  }

  .dote-avatar {
    flex-shrink: 0;
    width: var(--post-avatar-size);
    height: var(--post-avatar-size);
    margin: 0 0 auto 0;
    padding: 0;
    overflow: hidden;
    background: var(--dote-color-ink-t1);
    border: 1px solid rgba(255, 255, 255, 0.24);
    border-radius: 50%;

    > img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    &.mini {
      position: relative;
      top: var(--post-avatar-mini-offset);
      z-index: 1;
      width: var(--post-avatar-mini-size);
      height: var(--post-avatar-mini-size);
    }

    & + * {
      margin-left: 8px;
    }
  }

  .dote-post-content {
    display: flex;
    width: 100%;

    > .dote-avatar {
      flex-shrink: 0;
    }
  }
  .dote-post-info {
    display: flex;
    align-items: flex-start;
    .renoted-by {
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

  .text-container {
    min-height: calc(0.8rem * 2);
    overflow: hidden;
    color: var(--dote-color-white);
    font-size: 0.6rem;
    line-height: 1rem;

    &.line-all {
      display: block;
      .cw,
      .text {
        display: block;
      }
    }
    &.line-1,
    &.line-2,
    &.line-3 {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      .cw,
      .text {
        display: inline;
      }

      .cw + * {
        margin-left: 8px;
      }
    }
    &.line-1 {
      min-height: 0.8rem;
      white-space: nowrap;
      -webkit-line-clamp: 1;
    }
    &.line-2 {
      -webkit-line-clamp: 2;
    }
    &.line-3 {
      -webkit-line-clamp: 3;
    }
  }
}
</style>
