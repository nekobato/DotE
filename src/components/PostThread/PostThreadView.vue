<script setup lang="ts">
import { Icon } from "@iconify/vue";
import { computed, nextTick, onMounted, ref, shallowRef, useId, useTemplateRef } from "vue";
import ThreadPost from "./ThreadPost.vue";
import ThreadRenotes from "./ThreadRenotes.vue";
import ThreadReplies from "./ThreadReplies.vue";
import ThreadTabs from "./ThreadTabs.vue";
import { usePostThreadStore } from "@/store/postThread";
import type { ThreadConversation, ThreadTab, ThreadTarget } from "@/types/post-thread";

const { target, backLabel } = defineProps<{ target: ThreadTarget; backLabel: string }>();
const emit = defineEmits<{ back: [] }>();
const back = useTemplateRef<HTMLButtonElement>("back");
const scroll = useTemplateRef<HTMLElement>("scroll");
const focused = useTemplateRef<HTMLElement>("focused");
const thread = usePostThreadStore();
const conversation = shallowRef<ThreadConversation>();
const loading = ref(false);
const expandedParents = ref(false);
const showTabs = computed(() => target.platform === "misskey");
const selectedTab = ref<ThreadTab>(showTabs.value ? (target.initialTab ?? "replies") : "replies");
const renotesOpened = ref(selectedTab.value === "renotes");
const repliesTabId = useId();
const renotesTabId = useId();
const state = computed(() => conversation.value?.post.status);
const focusPost = computed(() => {
  const post = conversation.value?.post;
  if (post?.status === "ready") return post.data;
  return post?.status !== "unavailable" ? target.preview : undefined;
});
const parents = computed(() => (conversation.value?.parents.status === "ready" ? conversation.value.parents.data : []));
const visibleParents = computed(() => (expandedParents.value ? parents.value : parents.value.slice(-3)));
const replies = computed(() => conversation.value?.replies);

const selectTab = (tab: ThreadTab) => {
  selectedTab.value = tab;
  if (tab === "renotes") renotesOpened.value = true;
};

const load = async () => {
  if (loading.value) return;
  const firstLoad = !conversation.value;
  loading.value = true;
  try {
    conversation.value = await thread.fetchConversation(target);
  } finally {
    loading.value = false;
  }
  if (!firstLoad) return;

  await nextTick();
  const container = scroll.value;
  const post = focused.value;
  if (!container?.clientHeight || !post || container.scrollTop) return;
  const viewport = container.getBoundingClientRect();
  const top = post.getBoundingClientRect().top;
  if (top > viewport.bottom - 80) {
    container.scrollTo({ top: top - viewport.top - 16, behavior: "instant" });
  }
};

onMounted(() => {
  back.value?.focus({ preventScroll: true });
  void load();
});
</script>

<template>
  <section class="thread-view" aria-label="会話" @keydown.esc.stop.prevent="emit('back')">
    <header class="thread-header">
      <button
        ref="back"
        data-view-back
        type="button"
        class="back nn-button type-ghost"
        :aria-label="backLabel + 'に戻る'"
        @click="emit('back')"
      >
        <Icon icon="mingcute:left-line" aria-hidden="true" />
        {{ backLabel }}
      </button>
      <h1>会話</h1>
    </header>
    <div ref="scroll" class="thread-content" data-view-scroll>
      <p v-if="state === 'unavailable'" class="status" role="status">この投稿は表示できません</p>
      <template v-else>
        <section class="group" v-if="parents.length || (state === 'ready' && conversation?.parents.status !== 'ready')">
          <h2>返信先</h2>
          <button
            v-if="!expandedParents && parents.length > visibleParents.length"
            type="button"
            class="nn-button type-ghost size-xsmall"
            @click="expandedParents = true"
          >
            前の投稿を表示
          </button>
          <template v-for="parent in visibleParents" :key="parent.id">
            <ThreadPost v-if="parent.post" :post="parent.post" />
            <p v-else class="status">この投稿は表示できません</p>
          </template>
          <p v-if="conversation?.parents.status === 'unavailable'" class="status">返信先は表示できません</p>
          <div v-else-if="conversation?.parents.status === 'error'" class="feedback">
            <span role="status">返信先を取得できませんでした</span>
            <button type="button" class="nn-button size-xsmall" :disabled="loading" @click="load">再試行</button>
          </div>
        </section>
        <section v-if="focusPost" ref="focused" class="group is-focused">
          <h2>表示中の投稿</h2>
          <ThreadPost :post="focusPost" />
        </section>
        <p v-if="loading" class="status" role="status">会話を取得中…</p>
        <div v-else-if="state === 'error'" class="feedback">
          <span role="status">投稿を取得できませんでした</span>
          <button type="button" class="nn-button size-xsmall" @click="load">再試行</button>
        </div>
        <ThreadTabs
          v-if="showTabs"
          :selected="selectedTab"
          :replies-id="repliesTabId"
          :renotes-id="renotesTabId"
          @select="selectTab"
        />
        <div
          v-show="selectedTab === 'replies'"
          :role="showTabs ? 'tabpanel' : undefined"
          :aria-labelledby="showTabs ? repliesTabId : undefined"
          :tabindex="showTabs ? 0 : undefined"
        >
          <section v-if="replies && (state === 'ready' || replies.status === 'ready')" class="group">
            <h2 v-if="!showTabs">返信</h2>
            <template v-if="replies.status === 'ready'">
              <ThreadReplies
                v-if="replies.data.items.length || replies.data.cursor"
                :platform="target.platform"
                :parent-id="target.id"
                :initial="replies.data"
              />
              <p v-else class="status">表示できる返信はありません</p>
            </template>
            <p v-else-if="replies.status === 'unavailable'" class="status">返信は表示できません</p>
            <div v-else class="feedback">
              <span role="status">返信を取得できませんでした</span>
              <button type="button" class="nn-button size-xsmall" :disabled="loading" @click="load">再試行</button>
            </div>
          </section>
        </div>
        <div
          v-if="showTabs"
          v-show="selectedTab === 'renotes'"
          role="tabpanel"
          :aria-labelledby="renotesTabId"
          tabindex="0"
        >
          <ThreadRenotes v-if="renotesOpened" :note-id="target.id" />
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped lang="scss">
.thread-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background-color: var(--dote-background-color);
}

.thread-header {
  position: relative;
  display: grid;
  flex: 0 0 40px;
  place-items: center;
  border: 1px solid var(--dote-border-color);
  -webkit-app-region: drag;

  h1 {
    font-size: var(--font-size-14);
  }
}

.thread-header .back {
  position: absolute;
  inset-inline-start: 66px;
  gap: 4px;
  min-height: 24px;
  padding: 0 2px;
  font-size: var(--font-size-12);
  -webkit-app-region: no-drag;
}

.thread-content {
  min-height: 0;
  overflow: hidden auto;
  overscroll-behavior-y: contain;
}

.group {
  border-bottom: 1px solid var(--dote-border-color);

  h2 {
    padding: 6px 8px 0;
    color: var(--dote-color-ink-t4);
    font-size: var(--font-size-12);
  }
}

.is-focused {
  background-color: var(--dote-color-ink-t1);
  border-inline-start: 3px solid var(--color-accent);
}

.status,
.feedback {
  padding: 8px;
  color: var(--dote-color-ink-t4);
  font-size: var(--font-size-12);
}

.feedback {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
</style>
