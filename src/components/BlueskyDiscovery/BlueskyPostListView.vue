<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from "vue";
import { Icon } from "@iconify/vue";
import type { AppBskyFeedDefs } from "@atproto/api";
import type { BlueskySearchSort } from "@shared/types/bluesky";
import type { BlueskyDiscoveryDestination, BlueskyPostQuery } from "@/types/bluesky-discovery";
import type { BlueskyFeedPost } from "@/types/bluesky";
import { useStore } from "@/store";
import { useBlueskyStore } from "@/store/bluesky";
import { uniqueBlueskyFeedItems } from "@/utils/bluesky";
import BlueskyPost from "@/components/PostItem/BlueskyPost.vue";
import PostList from "@/components/PostList.vue";
import TimelineEmptyState from "@/components/common/TimelineEmptyState.vue";
import BlueskyProfileSummary from "./BlueskyProfileSummary.vue";
import BlueskyViewHeader from "./BlueskyViewHeader.vue";

const { destination, backLabel, userId, instanceUrl, canDelete } = defineProps<{
  destination: Exclude<BlueskyDiscoveryDestination, { kind: "addFeed" }>;
  backLabel: string;
  userId: string;
  instanceUrl?: string;
  canDelete: (post: AppBskyFeedDefs.FeedViewPost) => boolean;
}>();
const emit = defineEmits<{
  back: [];
  reply: [post: AppBskyFeedDefs.FeedViewPost];
  repost: [payload: { post: AppBskyFeedDefs.PostView }];
  quote: [payload: { post: AppBskyFeedDefs.PostView }];
  deleteRepost: [payload: { postUri: string; repostUri: string }];
  requestDelete: [payload: { feedItemId: string; uri: string; isRepost: boolean }];
}>();

const store = useStore();
const bluesky = useBlueskyStore();
const searchInput = useTemplateRef<HTMLInputElement>("searchInput");
const scroll = useTemplateRef<HTMLDivElement>("scroll");
const query = ref("");
const sort = ref<BlueskySearchSort>("latest");
const sorts = [
  { value: "latest", label: "新着" },
  { value: "top", label: "上位" },
] as const;
const posts = ref<BlueskyFeedPost[]>([]);
const activeQuery = shallowRef<BlueskyPostQuery>();
const cursor = ref<string>();
const loading = ref(false);
const loaded = ref(false);
const failed = ref(false);
const saving = ref(false);
const saveError = ref(false);
let requestId = 0;
const unregister = bluesky.registerPostList(userId, posts);

const isSearch = computed(() => destination.kind === "search");
const title = computed(() => {
  if (destination.kind === "blueskyProfile") return "プロフィール";
  if (destination.kind === "author") return destination.author.name + "の投稿";
  return "投稿検索";
});
const canSave = computed(
  () =>
    loaded.value &&
    activeQuery.value?.method === "bluesky:searchPosts" &&
    activeQuery.value.query === query.value.trim() &&
    activeQuery.value.sort === sort.value,
);
const isSaved = computed(() =>
  store.timelines.some(
    (timeline) =>
      timeline.userId === userId &&
      timeline.channel === "bluesky:search" &&
      timeline.options.query === query.value.trim() &&
      (timeline.options.searchSort ?? "latest") === sort.value,
  ),
);

const load = async (source: BlueskyPostQuery, next?: string) => {
  const id = ++requestId;
  loading.value = true;
  failed.value = false;
  if (!next) {
    activeQuery.value = source;
    posts.value = [];
    cursor.value = undefined;
    loaded.value = false;
    saveError.value = false;
    scroll.value?.scrollTo({ top: 0 });
  }

  const result = await bluesky.fetchPostPage(userId, source, next);
  if (id !== requestId) return;
  loading.value = false;
  if (!result?.ok) {
    failed.value = true;
    return;
  }
  posts.value = uniqueBlueskyFeedItems(next ? [...posts.value, ...result.data.feed] : result.data.feed);
  cursor.value = next === result.data.cursor ? undefined : result.data.cursor;
  loaded.value = true;
};

const submitSearch = () => {
  const term = query.value.trim();
  if (term) void load({ method: "bluesky:searchPosts", query: term, sort: sort.value });
};

const changeSort = (value: BlueskySearchSort) => {
  if (sort.value === value) return;
  sort.value = value;
  if (activeQuery.value?.method === "bluesky:searchPosts" && activeQuery.value.query === query.value.trim()) {
    submitSearch();
  }
};

const clearSearch = () => {
  requestId++;
  query.value = "";
  activeQuery.value = undefined;
  posts.value = [];
  cursor.value = undefined;
  loaded.value = false;
  failed.value = false;
  loading.value = false;
  saveError.value = false;
  searchInput.value?.focus();
};

const loadMore = () => {
  if (!loading.value && activeQuery.value) void load(activeQuery.value, cursor.value);
};

const saveSearch = async () => {
  const source = activeQuery.value;
  if (source?.method !== "bluesky:searchPosts" || !canSave.value || isSaved.value || saving.value) return;
  saving.value = true;
  saveError.value = false;
  try {
    await bluesky.saveDiscoveryTimeline(userId, { query: source.query, sort: source.sort });
  } catch {
    if (activeQuery.value === source) saveError.value = true;
  } finally {
    saving.value = false;
  }
};

const onEscape = (event: KeyboardEvent) => {
  if (event.isComposing || event.defaultPrevented) return;
  event.preventDefault();
  event.stopPropagation();
  emit("back");
};

onMounted(() => {
  if (destination.kind === "search") {
    searchInput.value?.focus({ preventScroll: true });
    return;
  }

  const actor = destination.kind === "blueskyProfile" ? destination.actor : destination.author;
  void load({ method: "bluesky:getAuthorFeed", actor: actor.did });
});
onBeforeUnmount(() => {
  requestId++;
  unregister();
});
</script>

<template>
  <section class="post-view" :aria-label="title" @keydown.esc="onEscape">
    <BlueskyViewHeader :title="title" :back-label="backLabel" :focus-back="!isSearch" @back="emit('back')" />
    <div v-if="isSearch" class="search-controls" role="search" aria-label="Bluesky の投稿検索">
      <form class="search-form" @submit.prevent="submitSearch">
        <button type="submit" class="nn-button type-ghost" aria-label="検索" :disabled="!query.trim()">
          <Icon icon="mingcute:search-line" class="nn-icon size-xsmall" aria-hidden="true" />
        </button>
        <input
          ref="searchInput"
          v-model="query"
          name="q"
          aria-label="検索キーワード"
          type="search"
          placeholder="キーワード・ハッシュタグ"
        />
        <button v-if="query" type="button" class="nn-button type-ghost" aria-label="検索をクリア" @click="clearSearch">
          <Icon icon="mingcute:close-line" class="nn-icon size-xsmall" aria-hidden="true" />
        </button>
      </form>
      <div class="sort-row">
        <div class="sort-options" role="group" aria-label="表示順">
          <button
            v-for="option in sorts"
            :key="option.value"
            class="nn-button size-xsmall type-ghost"
            :class="{ 'is-selected': sort === option.value }"
            :aria-pressed="sort === option.value"
            type="button"
            @click="changeSort(option.value)"
          >
            {{ option.label }}
          </button>
        </div>
        <button
          class="nn-button size-xsmall type-ghost"
          type="button"
          :disabled="!canSave || isSaved || saving"
          @click="saveSearch"
        >
          {{ isSaved ? "追加済み" : saving ? "保存中…" : "タイムラインに追加" }}
        </button>
      </div>
      <p v-if="saveError" class="status" role="alert">検索条件を保存できませんでした</p>
    </div>
    <div
      ref="scroll"
      class="results"
      :class="{
        'is-empty': destination.kind !== 'blueskyProfile' && loaded && !loading && !failed && !posts.length && !cursor,
      }"
      data-view-scroll
    >
      <BlueskyProfileSummary
        v-if="destination.kind === 'blueskyProfile'"
        :actor="destination.actor"
        :user-id="userId"
      />
      <PostList v-if="posts.length" :aria-busy="loading">
        <BlueskyPost
          v-for="post in posts"
          :key="post.id"
          :data-post-id="post.id"
          :post="post"
          :line-style="store.settings.postStyle"
          :current-instance-url="instanceUrl"
          :can-delete="canDelete(post)"
          :repost-pending="bluesky.isRepostPending({ userId, postUri: post.post.uri })"
          @reply="emit('reply', $event)"
          @repost="emit('repost', $event)"
          @quote="emit('quote', $event)"
          @delete-repost="emit('deleteRepost', $event)"
          @like="bluesky.like"
          @delete-like="bluesky.deleteLike"
          @request-delete="emit('requestDelete', $event)"
        />
      </PostList>
      <p v-if="loading" class="status" role="status">投稿を取得中…</p>
      <div v-else-if="failed" class="feedback">
        <span role="status">{{ cursor ? "次の投稿を取得できませんでした" : "投稿を取得できませんでした" }}</span>
        <button type="button" class="nn-button size-xsmall" @click="loadMore">再試行</button>
      </div>
      <template v-else-if="loaded">
        <TimelineEmptyState v-if="!posts.length && !cursor" message="表示できる投稿はありません" />
        <button v-if="cursor" type="button" class="next-page nn-button type-ghost" @click="loadMore">
          次の投稿を表示
        </button>
      </template>
    </div>
  </section>
</template>

<style scoped lang="scss">
.post-view {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  color: var(--color-text-body);
  background: var(--dote-background-color);
}

.search-controls {
  display: grid;
  gap: 8px;
  padding: 8px;
  border-bottom: 1px solid var(--dote-border-color);
}

.search-form {
  display: flex;
  align-items: stretch;
  min-width: 0;
  background: var(--dote-color-ink-t1);
  border: 1px solid var(--dote-border-color);
  border-radius: 4px;

  &:focus-within {
    border-color: var(--color-accent);
  }

  input {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 32px;
    color: var(--color-text-input);
    font-size: var(--font-size-14);
    background: transparent;
    border: 0;
    outline: 0;

    &::-webkit-search-cancel-button {
      appearance: none;
    }
  }
}

.sort-row,
.sort-options,
.feedback {
  display: flex;
  gap: 8px;
  align-items: center;
}

.sort-row {
  justify-content: space-between;
}

.is-selected {
  border-color: var(--color-accent);
}

.results {
  min-height: 0;
  overflow: hidden auto;
  overscroll-behavior-y: contain;

  &.is-empty {
    display: flex;
    flex: 1;
    flex-direction: column;
  }
}

.next-page {
  justify-content: center;
  width: 100%;
  min-height: 40px;
}

.status,
.feedback {
  padding: 8px;
  color: var(--color-text-caption);
  font-size: var(--font-size-12);
}
</style>
