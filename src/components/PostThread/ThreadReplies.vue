<script setup lang="ts">
import { Icon } from "@iconify/vue";
import { computed, ref, shallowRef } from "vue";
import ThreadPost from "./ThreadPost.vue";
import { usePostThreadStore } from "@/store/postThread";
import type { ThreadReplyPage, ThreadTarget } from "@/types/post-thread";

const {
  platform,
  parentId,
  initial = { items: [] },
  hasMore = false,
  depth = 0,
} = defineProps<{
  platform: ThreadTarget["platform"];
  parentId: string;
  initial?: ThreadReplyPage;
  hasMore?: boolean;
  depth?: number;
}>();
const thread = usePostThreadStore();
const pageSize = 8;
const visibleCount = ref(depth < 2 ? pageSize : 0);
const loaded = shallowRef<ThreadReplyPage>();
const status = ref<"loading" | "error" | "unavailable">();
const page = computed(() => loaded.value ?? initial);
const canReveal = computed(() => page.value.items.length > visibleCount.value);
const canFetch = computed(() => Boolean(page.value.cursor || (!loaded.value && hasMore)));
const visible = computed(() => page.value.items.slice(0, visibleCount.value));

const showMore = async () => {
  if (canReveal.value) {
    visibleCount.value += pageSize;
    return;
  }
  if (!canFetch.value || status.value === "loading") return;
  status.value = "loading";
  const result = await thread.fetchReplies(platform, parentId, page.value.cursor);
  if (result.status !== "ready") {
    status.value = result.status;
    return;
  }

  const items = new Map(page.value.items.map((item) => [item.id, item]));
  for (const item of result.data.items) {
    if (!items.has(item.id)) items.set(item.id, item);
  }
  loaded.value = { ...result.data, items: [...items.values()] };
  visibleCount.value += pageSize;
  status.value = undefined;
};
</script>

<template>
  <div class="branch" :class="{ 'is-nested': depth > 0 && depth < 3 }">
    <ol v-if="visible.length" class="replies">
      <li v-for="reply in visible" :key="reply.id" class="reply">
        <ThreadPost v-if="reply.post" :post="reply.post" />
        <p v-else class="status">この投稿は表示できません</p>
        <ThreadReplies
          v-if="reply.replies?.length || reply.hasMoreReplies"
          :platform="platform"
          :parent-id="reply.id"
          :initial="reply.replies ? { items: reply.replies } : undefined"
          :has-more="reply.hasMoreReplies"
          :depth="depth + 1"
        />
      </li>
    </ol>
    <p v-if="status === 'unavailable'" class="status">この返信は表示できません</p>
    <p v-else-if="status === 'error'" class="status" role="status">返信を取得できませんでした</p>
    <p v-else-if="loaded && !page.items.length && !canFetch" class="status">表示できる返信はありません</p>
    <button
      v-if="status !== 'unavailable' && (canReveal || canFetch)"
      type="button"
      class="more"
      :disabled="status === 'loading'"
      @click="showMore"
    >
      {{ status === "error" ? "再試行" : status === "loading" ? "返信を取得中…" : "さらに返信を表示" }}
      <Icon icon="mingcute:down-line" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped lang="scss">
.branch {
  min-width: 0;
}

.branch.is-nested {
  margin-inline-start: 16px;
  padding-inline-start: 10px;
  border-inline-start: 1px solid var(--dote-color-ink-t2);
}

.replies {
  margin: 0;
  padding: 0;
  list-style: none;
}

.reply {
  position: relative;
}

.reply + .reply {
  border-top: 1px solid var(--dote-border-color);
}

.is-nested > .replies > .reply::before {
  position: absolute;
  top: 24px;
  inset-inline-start: -10px;
  width: 10px;
  border-top: 1px solid var(--dote-color-ink-t2);
  content: "";
}

.more,
.status {
  padding: 4px 8px;
  font-size: var(--font-size-12);
}

.more {
  display: inline-flex;
  gap: 4px;
  min-height: 24px;
  color: light-dark(var(--color-text-link-active), var(--color-blue));
  background: transparent;
  border: 0;
  cursor: pointer;

  &:hover {
    text-decoration: underline;
  }

  &:disabled {
    color: var(--dote-color-ink-t4);
    cursor: default;
  }
}

.status {
  color: var(--dote-color-ink-t4);
}
</style>
