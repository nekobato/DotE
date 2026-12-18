<script setup lang="ts">
import { Icon } from "@iconify/vue";
import type { MisskeyNote, MisskeyNoteProps } from "@shared/types/misskey";
import { computed, inject, toRef } from "vue";
import { useMisskeyNote } from "@/composables/useMisskeyNote";
import { useMisskeyReactions } from "@/composables/useMisskeyReactions";
import { usePostActions } from "@/composables/usePostActions";
import { openPostThreadKey } from "@/types/post-thread";
import { resolvePostCreatedAt } from "@/utils/postDate";
import { misskeyThreadTarget } from "@/utils/postThread";
import MisskeyNoteContent from "./MisskeyNoteContent.vue";
import PostAttachments from "./PostAttachments.vue";
import PostAttachmentsContainer from "./PostAttachmentsContainer.vue";
import PostActionDropdown from "./PostActionDropdown.vue";
import MisskeyNoteActions from "./MisskeyNoteActions.vue";

const props = withDefaults(defineProps<MisskeyNoteProps>(), {
  emojis: () => [],
  showReactions: true,
  showActions: true,
  showEmbeddedQuote: true,
  subscribeToUpdates: true,
  theme: "default",
});

const emit = defineEmits<{
  openPost: [postId: string];
  openUserPage: [user: MisskeyNote["user"]];
  refreshPost: [postId: string];
  reaction: [data: { postId: string; reaction: string }];
  newReaction: [postId: string];
  repost: [data: { post: MisskeyNote; emojis: { name: string; url: string }[] }];
  reply: [post: MisskeyNote];
  requestDelete: [post: MisskeyNote];
}>();

// Composables
const postRef = toRef(props, "post");
const emojisRef = toRef(props, "emojis");

const { postType, renoteType, displayNote, postAttachments, setupStreamSubscription } = useMisskeyNote(postRef);

const { reactions, isReacted } = useMisskeyReactions(postRef, emojisRef);

const postCreatedAt = computed(() => resolvePostCreatedAt(props.post));
const threadTarget = computed(() => misskeyThreadTarget(props.post));
const openThread = inject(openPostThreadKey, null);
const showQuote = computed(() => props.showEmbeddedQuote || postType.value !== "quote");
const visibleAttachments = computed(() => (showQuote.value || props.post.files?.length ? postAttachments.value : []));

const {
  openPost: openPostAction,
  openUserPage: openUserPageAction,
  refreshPost: refreshPostAction,
  openReactionWindow: openReactionWindowAction,
  openRepostWindow: openRepostWindowAction,
  onClickReaction: onClickReactionAction,
} = usePostActions(props.currentInstanceUrl);

// Event handlers
const refreshPost = () => {
  refreshPostAction(props.post.id, emit);
};

const openPost = () => {
  openPostAction(props.post.id);
};

const openRenotes = (event: MouseEvent) => {
  openThread?.({ ...threadTarget.value, initialTab: "renotes" }, event.currentTarget as HTMLButtonElement);
};

const openUserPage = (user: MisskeyNote["user"]) => {
  openUserPageAction(user);
};

const openReactionWindow = () => {
  openReactionWindowAction(props.post.id, emit);
};

const openRepostWindow = () => {
  openRepostWindowAction(props.post, props.emojis, emit);
};

const onClickReaction = (postId: string, reaction: string) => {
  onClickReactionAction(postId, reaction, emit);
};

/**
 * Emit reply action for this note.
 */
const replyToPost = () => {
  emit("reply", displayNote.value);
};

/**
 * Emit delete request for this note.
 */
const requestDeletePost = () => {
  emit("requestDelete", props.post);
};

const postActions = computed(() => [
  ...(props.showActions
    ? [
        { command: "reply", icon: "mingcute:message-2-line", label: "返信" },
        { command: "reaction", icon: "mingcute:add-fill", label: "リアクション" },
        { command: "repost", icon: "mingcute:repeat-fill", label: "リポスト" },
        ...(props.canDelete ? [{ command: "delete", icon: "mingcute:delete-2-line", label: "削除" }] : []),
        { command: "refresh", icon: "mingcute:refresh-1-fill", label: "更新" },
      ]
    : []),
  { command: "open", icon: "mingcute:external-link-line", label: "投稿を開く" },
]);

/**
 * Run a selected Misskey post action from the dropdown command.
 */
const runPostAction = (command: string) => {
  switch (command) {
    case "refresh":
      refreshPost();
      return;
    case "reply":
      replyToPost();
      return;
    case "reaction":
      openReactionWindow();
      return;
    case "repost":
      openRepostWindow();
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

// Setup stream subscription
setupStreamSubscription(props);
</script>

<template>
  <div class="dote-post">
    <div class="post-data-group">
      <MisskeyNoteContent
        :note="props.post"
        :type="postType"
        :lineStyle="props.lineStyle"
        :currentInstanceUrl="props.currentInstanceUrl"
        :hideCw="props.hideCw"
        :emojis="props.emojis"
        :canVote="props.showActions"
        @openUserPage="openUserPage"
      />
      <MisskeyNoteContent
        v-if="showQuote && props.post.renote"
        :note="props.post.renote as MisskeyNote"
        :originNote="props.post"
        :type="renoteType"
        :lineStyle="props.lineStyle"
        :currentInstanceUrl="props.currentInstanceUrl"
        :hideCw="props.hideCw"
        :emojis="props.emojis"
        :canVote="props.showActions"
        @openUserPage="openUserPage"
      />
    </div>
    <PostAttachmentsContainer v-if="visibleAttachments?.length" class="attachments">
      <PostAttachments :attachments="visibleAttachments" />
    </PostAttachmentsContainer>
    <div class="note-stats" v-if="displayNote.repliesCount != null || displayNote.renoteCount != null">
      <span
        v-if="displayNote.repliesCount != null"
        class="stat"
        role="img"
        :aria-label="`返信 ${displayNote.repliesCount}件`"
        title="返信数"
      >
        <Icon icon="mingcute:message-2-line" aria-hidden="true" />
        <span class="count" aria-hidden="true">{{ displayNote.repliesCount }}</span>
      </span>
      <template v-if="displayNote.renoteCount != null">
        <button
          v-if="openThread && props.showActions && threadTarget.id"
          class="stat is-button"
          type="button"
          :aria-label="`Renote・引用を表示（${displayNote.renoteCount}件）`"
          title="Renote・引用を表示"
          @click="openRenotes"
        >
          <Icon icon="mingcute:repeat-fill" aria-hidden="true" />
          <span class="count" aria-hidden="true">{{ displayNote.renoteCount }}</span>
        </button>
        <span
          v-else
          class="stat"
          role="img"
          :aria-label="`Renote・引用 合計${displayNote.renoteCount}件`"
          title="Renoteと引用の合計"
        >
          <Icon icon="mingcute:repeat-fill" aria-hidden="true" />
          <span class="count" aria-hidden="true">{{ displayNote.renoteCount }}</span>
        </span>
      </template>
    </div>
    <span v-if="reactionUnconfirmed" role="status">
      リアクションの送信結果を確認できません
      <button type="button" class="nn-button size-xsmall" @click="emit('refreshPost', displayNote.id)">再確認</button>
    </span>
    <div class="reactions" v-if="props.showReactions && reactions.length">
      <button
        class="reaction"
        v-for="reaction in reactions"
        :class="{
          remote: reaction.isRemote,
          reacted: isReacted(reaction.name),
        }"
        @click="onClickReaction(props.post.id, reaction.name)"
        :title="reaction.name.replace(/:/g, '')"
        :disabled="reaction.isRemote"
      >
        <img :src="reaction.url" :alt="reaction.name" class="emoji" v-if="reaction.url" />
        <span class="emoji-default" v-else>{{ reaction.name }}</span>
        <span class="count">{{ reaction.count }}</span>
      </button>
    </div>
    <MisskeyNoteActions
      v-if="props.showActions && props.currentInstanceUrl"
      :note="displayNote"
      :currentInstanceUrl="props.currentInstanceUrl"
      :actions="postActions"
      :createdAt="postCreatedAt"
      :thread-target="threadTarget"
      @select="runPostAction"
    />
    <PostActionDropdown
      v-else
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

.note-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  align-items: center;
  margin-top: 4px;
  color: var(--dote-color-ink-t5);
  font-size: var(--font-size-12);
  line-height: 20px;

  .stat {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    white-space: nowrap;

    > svg {
      width: 14px;
      height: 14px;
    }
  }

  .is-button {
    min-width: 24px;
    min-height: 24px;
    padding: 0;
    color: inherit;
    font: inherit;
    background-color: transparent;
    border: 0;
    border-radius: 4px;
    cursor: pointer;

    @media (hover: hover) {
      &:hover {
        color: light-dark(var(--color-text-link-hover), var(--color-blue));
      }
    }

    &:focus-visible {
      outline: 2px solid var(--color-blue);
      outline-offset: 1px;
    }

    @media (pointer: coarse) {
      min-width: 40px;
      min-height: 40px;
    }
  }

  .count {
    font-variant-numeric: tabular-nums;
  }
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
  }
}
</style>
