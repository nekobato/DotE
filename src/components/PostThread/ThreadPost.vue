<script setup lang="ts">
import { Icon } from "@iconify/vue";
import { computed, inject, provide } from "vue";
import BlueskyPost from "@/components/PostItem/BlueskyPost.vue";
import MastodonToot from "@/components/PostItem/MastodonToot.vue";
import MisskeyNote from "@/components/PostItem/MisskeyNote.vue";
import { useStore } from "@/store";
import { useTimelineStore } from "@/store/timeline";
import { openPostThreadKey, type ThreadPost } from "@/types/post-thread";
import { getThreadQuote } from "@/utils/postThread";
import { vSafeHtml } from "@/utils/safeHtmlDirective";

const { post } = defineProps<{ post: ThreadPost }>();
const timeline = useTimelineStore();
const store = useStore();
const quote = computed(() => getThreadQuote(post));
const emojis = computed(() =>
  timeline.currentInstance?.type === "misskey" ? timeline.currentInstance.misskey.emojis : [],
);
const openThread = inject(openPostThreadKey, null);
provide(openPostThreadKey, null);

const openQuote = (event: MouseEvent) => {
  if (quote.value?.target) openThread?.(quote.value.target, event.currentTarget as HTMLButtonElement);
};
</script>

<template>
  <div class="thread-post">
    <MisskeyNote
      v-if="post.platform === 'misskey'"
      :post="post.data"
      line-style="all"
      :emojis="emojis"
      :current-instance-url="timeline.currentInstance?.url"
      :hide-cw="store.settings.misskey.hideCw"
      :show-actions="false"
      :show-reactions="false"
      :show-embedded-quote="false"
      :subscribe-to-updates="false"
    />
    <MastodonToot
      v-else-if="post.platform === 'mastodon'"
      :post="post.data"
      line-style="all"
      :instance-url="timeline.currentInstance?.url"
      :show-actions="false"
      :show-reactions="false"
    />
    <BlueskyPost
      v-else
      :post="{ post: post.data }"
      line-style="all"
      :current-instance-url="timeline.currentInstance?.url"
      :show-actions="false"
      :show-reactions="false"
      :show-embedded-quote="false"
    />
    <div v-if="quote" class="quote">
      <template v-if="quote.target">
        <div v-if="quote.author" class="quote-author">
          <Icon icon="mingcute:quote-left-fill" aria-hidden="true" />
          <span>{{ quote.author }}</span>
        </div>
        <p v-if="quote.text" class="quote-preview">{{ quote.text }}</p>
        <div v-else-if="quote.html" class="quote-preview" v-safe-html="quote.html" />
        <button type="button" class="quote-link" @click="openQuote">
          引用元を表示
          <Icon icon="mingcute:right-line" aria-hidden="true" />
        </button>
      </template>
      <p v-else class="quote-status">引用元は表示できません</p>
    </div>
  </div>
</template>

<style scoped lang="scss">
.thread-post {
  min-width: 0;
  overflow-wrap: anywhere;
}

.quote {
  margin: 0 8px 8px 24px;
  padding: 4px 8px;
  border: 1px solid var(--dote-color-ink-t2);
  border-radius: 4px;
}

.quote-author {
  display: flex;
  gap: 4px;
  align-items: center;
  color: var(--dote-color-ink-t4);
  font-weight: bold;
  font-size: var(--font-size-10);
}

.quote-preview {
  display: -webkit-box;
  overflow: hidden;
  font-size: var(--font-size-12);
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.quote-status {
  color: var(--dote-color-ink-t4);
  font-size: var(--font-size-12);
}

.quote-link {
  display: inline-flex;
  gap: 4px;
  min-height: 24px;
  padding: 0;
  color: light-dark(var(--color-text-link-active), var(--color-blue));
  font-size: var(--font-size-12);
  background: transparent;
  border: 0;
  cursor: pointer;

  &:hover {
    text-decoration: underline;
  }
}
</style>
