<script setup lang="ts">
import { MastodonToot } from "@/types/mastodon";
import { ipcSend } from "@/utils/ipc";
import { parseMastodonText } from "@/utils/mastodon";
import { vSafeHtml } from "@/utils/safeHtmlDirective";
import { mastodonThreadTarget } from "@/utils/postThread";
import { Icon } from "@iconify/vue";
import { computed, inject, type PropType } from "vue";
import PostAttachments from "./PostAttachments.vue";
import PostAttachmentsContainer from "./PostAttachmentsContainer.vue";
import PostActionDropdown from "./PostActionDropdown.vue";
import ThreadEntryButton from "@/components/PostThread/ThreadEntryButton.vue";
import { mastodonViewActionsKey } from "@/types/mastodon-discovery";

const props = defineProps({
  type: {
    type: String as PropType<"mention" | "favourite" | "follow" | "reblog">,
    required: true,
  },
  post: {
    type: Object as PropType<MastodonToot>,
    required: false,
  },
  by: {
    type: Object as PropType<MastodonToot["account"]>,
    required: true,
  },
  lineStyle: {
    type: String as PropType<"all" | "line-1" | "line-2" | "line-3">,
    required: true,
  },
  theme: {
    type: String as PropType<"default">,
    default: "default",
  },
});

const postType = computed(() => {
  if (props.post?.reblog) {
    return "reblog";
  }
  if (props.post?.in_reply_to_id) {
    return "reply";
  } else {
    return "note";
  }
});

const postAtttachments = computed(() => {
  const files = props.post?.media_attachments;
  return files?.map((file) => ({
    type: file.type as "image" | "video" | "audio",
    url: file.url ?? undefined,
    thumbnailUrl: file.preview_url || "",
    size: {
      width: file.meta.original.width,
      height: file.meta.original.height,
    },
    isSensitive: props.post?.sensitive,
  }));
});

const openPost = () => {
  props.post && ipcSend("open-url", { url: new URL(props.post.url).toString() });
};

const mastodonActions = inject(mastodonViewActionsKey, null);
const openUserPage = (user: MastodonToot["account"], event: MouseEvent) => {
  if (mastodonActions?.userId.value && user.id) {
    mastodonActions.openProfile(user, event.currentTarget as HTMLElement);
  } else {
    ipcSend("open-url", { url: user.url });
  }
};

const postActions = computed(() => [{ command: "open", icon: "mingcute:external-link-line", label: "投稿を開く" }]);
const threadTarget = computed(() => props.post && mastodonThreadTarget(props.post));

/**
 * Run a selected Mastodon notification action from the dropdown command.
 */
const runPostAction = (command: string) => {
  if (command === "open") {
    openPost();
  }
};
</script>

<template>
  <div class="dote-post">
    <div class="post-data-group">
      <div class="toot-content" :class="[postType]">
        <div class="dote-post-info">
          <button class="username" type="button" v-if="post" @click="openUserPage(post.account, $event)">
            {{ post.account.display_name || post.account.username }}
          </button>
          <div class="mentioned-by" v-if="props.by">
            <Icon icon="mingcute:left-fill" v-if="props.type === 'mention'" />
            <Icon icon="mingcute:star-fill" v-if="props.type === 'favourite'" />
            <Icon icon="mingcute:user-add-fill" v-if="props.type === 'follow'" />
            <button class="username origin" type="button" @click="openUserPage(props.by, $event)">
              {{ props.by.display_name || props.by.username }}
            </button>
          </div>
        </div>
        <div class="dote-post-content" :class="[lineStyle]">
          <img
            v-if="props.post || props.by"
            class="dote-avatar"
            :src="props.post?.account.avatar || props.by?.avatar || ''"
            alt=""
            @click="openUserPage(props.post?.account || props.by, $event)"
          />
          <img
            class="dote-avatar mini"
            :class="{ mini: props.type === 'mention' || props.type === 'favourite' }"
            :src="props.by.avatar || ''"
            alt=""
            @click="openUserPage(props.by, $event)"
            v-if="props.post && props.by"
          />
          <div class="text-container" :class="[lineStyle]" v-if="post">
            <span class="text" v-safe-html="parseMastodonText(post.content, post.emojis)">{{ post.content }}</span>
          </div>
          <div class="notification-text-container" :class="[lineStyle]" v-else>
            <span class="text" v-if="props.type === 'follow'">
              {{ props.by.display_name || props.by.username }} にフォローされました
            </span>
          </div>
        </div>
      </div>
    </div>
    <PostAttachmentsContainer class="attachments" v-if="postAtttachments">
      <PostAttachments :attachments="postAtttachments" />
    </PostAttachmentsContainer>
    <ThreadEntryButton :target="threadTarget" />
    <PostActionDropdown :actions="postActions" @select="runPostAction" />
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
    border: 0;

    & + * {
      margin-left: 4px;
    }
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
    object-fit: cover;
    overflow: hidden;
    border: 1px solid rgba(255, 255, 255, 0.24);
    border-radius: 50%;
    &.mini {
      position: absolute;
      top: var(--post-avatar-mini-offset);
      left: 0;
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
    .renoted-by,
    .mentioned-by,
    .favourited-by {
      display: inline-flex;
      align-items: center;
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
  }

  .notification-text-container {
    display: flex;
    align-items: center;
    min-height: calc(0.8rem * 2);
    color: var(--dote-color-white);
    font-size: 0.6rem;
    line-height: 0.8rem;
  }

  .line-all {
    display: block;
    .cw,
    .text {
      display: block;
    }
  }
  .line-1,
  .line-2,
  .line-3 {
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
  .line-1 {
    min-height: 0.8rem;
    white-space: nowrap;
    -webkit-line-clamp: 1;
  }
  .line-2 {
    -webkit-line-clamp: 2;
  }
  .line-3 {
    -webkit-line-clamp: 3;
  }
}
</style>
