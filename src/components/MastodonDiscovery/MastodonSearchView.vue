<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from "vue";
import { Icon } from "@iconify/vue";
import ViewHeader from "@/components/BlueskyDiscovery/BlueskyViewHeader.vue";
import { useMastodonStore } from "@/store/mastodon";
import type { MastodonAccount, MastodonSearchResult, MastodonToot } from "@/types/mastodon";
import { mastodonViewActionsKey } from "@/types/mastodon-discovery";
import { mastodonAccountAddress, replaceRefreshedMastodonStatus } from "@/utils/mastodon";
import type { ApiErrorPayload } from "@shared/types/ipc";
import { MASTODON_SEARCH_PAGE_SIZE, type MastodonSearchType } from "@shared/types/mastodon";
import MastodonFeedback from "./MastodonFeedback.vue";
import MastodonStatusList from "./MastodonStatusList.vue";

const { userId, instanceUrl } = defineProps<{ userId: string; instanceUrl: string; backLabel: string }>();
const emit = defineEmits<{ back: []; reply: [MastodonToot]; boost: [MastodonToot] }>();
const actions = inject(mastodonViewActionsKey, null);
const mastodon = useMastodonStore();

const types = [
  { value: "accounts", label: "アカウント" },
  { value: "statuses", label: "投稿" },
] as const;
const searchType = ref<MastodonSearchType>("accounts");
const query = ref("");
const submitted = ref("");
const input = useTemplateRef<HTMLInputElement>("input");
const results = useTemplateRef<HTMLElement>("results");
const accounts = shallowRef<MastodonAccount[]>([]);
const posts = shallowRef<MastodonToot[]>([]);
const nextOffset = ref<number>();
const requestedOffset = ref(0);
const loading = ref(false);
const error = shallowRef<ApiErrorPayload>();
const loaded = ref(false);
const noResults = computed(() => loaded.value && !accounts.value.length && !posts.value.length);
let requestId = 0;

const reset = () => {
  requestId++;
  accounts.value = [];
  posts.value = [];
  submitted.value = "";
  nextOffset.value = undefined;
  loaded.value = false;
  loading.value = false;
  error.value = undefined;
  results.value?.scrollTo({ top: 0 });
};

const appendUnique = <T extends { id: string }>(existing: T[], page: T[]) => {
  const ids = new Set(existing.map(({ id }) => id));
  return [...existing, ...page.filter(({ id }) => !ids.has(id) && ids.add(id))];
};

const load = async (offset: number) => {
  const id = ++requestId;
  const type = searchType.value;
  requestedOffset.value = offset;
  loading.value = true;
  error.value = undefined;

  const result = await mastodon.requestForAccount<MastodonSearchResult>(userId, {
    method: "mastodon:search",
    query: submitted.value,
    type,
    offset,
  });

  if (id !== requestId) return;
  loading.value = false;
  if (!result.ok) {
    error.value = result.error;
    return;
  }
  const pageLength = type === "accounts" ? result.data.accounts.length : result.data.statuses.length;
  const before = accounts.value.length + posts.value.length;
  accounts.value = appendUnique(accounts.value, result.data.accounts);
  posts.value = appendUnique(posts.value, result.data.statuses);
  nextOffset.value =
    pageLength >= MASTODON_SEARCH_PAGE_SIZE && accounts.value.length + posts.value.length > before
      ? offset + pageLength
      : undefined;
  loaded.value = true;
};

const submit = () => {
  const term = query.value.trim();
  if (!term) return;
  reset();
  submitted.value = term;
  void load(0);
};

const selectType = (type: MastodonSearchType) => {
  if (type === searchType.value) return;
  searchType.value = type;
  if (submitted.value && submitted.value === query.value.trim()) submit();
  else reset();
};

const clear = () => {
  query.value = "";
  reset();
  input.value?.focus();
};

const back = (event: KeyboardEvent) => {
  if (event.defaultPrevented || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  emit("back");
};

onMounted(() => input.value?.focus({ preventScroll: true }));
onBeforeUnmount(() => {
  requestId++;
});
</script>

<template>
  <section class="view" aria-label="Mastodon検索" @keydown.esc="back">
    <ViewHeader title="Mastodon検索" :back-label="backLabel" :focus-back="false" @back="emit('back')" />
    <div class="controls">
      <form class="search" role="search" aria-label="Mastodon検索" @submit.prevent="submit">
        <button class="nn-button type-ghost" type="submit" :disabled="!query.trim()" aria-label="検索">
          <Icon icon="mingcute:search-line" class="nn-icon size-xsmall" aria-hidden="true" />
        </button>
        <input
          ref="input"
          v-model="query"
          name="q"
          type="search"
          aria-label="検索キーワード"
          :placeholder="searchType === 'accounts' ? 'アカウント名・ID・URL' : 'キーワード・投稿URL'"
        />
        <button v-if="query" class="nn-button type-ghost" type="button" aria-label="検索をクリア" @click="clear">
          <Icon icon="mingcute:close-line" class="nn-icon size-xsmall" aria-hidden="true" />
        </button>
      </form>
      <div class="filters" role="group" aria-label="検索対象">
        <button
          v-for="type in types"
          :key="type.value"
          class="nn-button size-xsmall type-ghost"
          :class="{ 'is-selected': searchType === type.value }"
          :aria-pressed="searchType === type.value"
          type="button"
          @click="selectType(type.value)"
        >
          {{ type.label }}
        </button>
      </div>
    </div>
    <div ref="results" class="results" :aria-busy="loading" data-view-scroll>
      <p class="status" v-if="searchType === 'accounts'">
        別サーバーのアカウントは @ユーザー名@サーバー名 またはURLで検索できます
      </p>
      <p class="status" v-else>投稿の全文検索は接続先サーバーの設定によって異なります</p>
      <ul v-if="accounts.length" class="accounts">
        <li v-for="account in accounts" :key="account.id">
          <button
            type="button"
            class="account nn-button type-ghost"
            @click="actions?.openProfile(account, $event.currentTarget as HTMLElement)"
          >
            <img v-if="account.avatar" :src="account.avatar" alt="" width="32" height="32" />
            <span class="identity">
              <strong>{{ account.display_name || account.username }}</strong>
              <span class="address">{{ mastodonAccountAddress(account, instanceUrl) }}</span>
            </span>
            <Icon icon="mingcute:right-line" class="nn-icon size-xsmall" aria-hidden="true" />
          </button>
        </li>
      </ul>
      <MastodonStatusList
        :posts="posts"
        :instance-url="instanceUrl"
        :user-id="userId"
        @reply="emit('reply', $event)"
        @boost="emit('boost', $event)"
        @post-refreshed="(source, updated) => (posts = replaceRefreshedMastodonStatus(posts, source, updated))"
      />
      <p class="status" v-if="loading" role="status">検索中…</p>
      <MastodonFeedback v-else-if="error" :error="error" action="検索">
        <button class="nn-button size-xsmall" type="button" @click="load(requestedOffset)">再試行</button>
      </MastodonFeedback>
      <p class="status" v-else-if="noResults" role="status">該当する結果がありません</p>
      <button
        v-else-if="nextOffset !== undefined"
        class="next nn-button type-ghost"
        type="button"
        @click="load(nextOffset)"
      >
        次の結果を表示
      </button>
    </div>
  </section>
</template>

<style scoped lang="scss">
.view {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  color: var(--color-text-body);
  background: var(--dote-background-color);
}

.controls {
  display: grid;
  gap: 8px;
  padding: 8px;
  border-bottom: 1px solid var(--dote-border-color);
}

.search {
  display: flex;
  min-height: 32px;
  background: var(--dote-color-ink-t1);
  border: 1px solid var(--dote-color-ink-t2);
  border-radius: 4px;

  &:focus-within {
    border-color: var(--color-accent);
  }

  > button {
    justify-content: center;
    min-width: 32px;
    padding: 0;
  }

  > input {
    flex: 1;
    min-width: 0;
    padding: 4px 0;
    color: var(--color-text-input);
    font-size: var(--font-size-14);
    background: none;
    border: 0;
    outline: none;

    &::-webkit-search-cancel-button {
      display: none;
    }
  }
}

.filters {
  display: flex;
  gap: 4px;

  > .is-selected {
    border-color: var(--color-accent);
  }
}

.results {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.status {
  padding: 8px;
  color: var(--color-text-body);
  font-size: var(--font-size-14);
  overflow-wrap: anywhere;
}

.accounts {
  padding: 0;
  list-style: none;

  > li {
    border-bottom: 1px solid var(--dote-border-color);
  }
}

.account.nn-button {
  gap: 8px;
  width: 100%;
  min-height: 48px;
  padding: 8px 12px;
  border-radius: 0;

  > img {
    flex-shrink: 0;
    object-fit: cover;
    border-radius: 50%;
  }

  > .nn-icon {
    flex-shrink: 0;
  }
}

.identity {
  display: grid;
  flex: 1;
  gap: 2px;
  min-width: 0;
  text-align: left;
  overflow-wrap: anywhere;
}

.address {
  color: var(--dote-color-ink-t5);
  font-size: var(--font-size-12);
}

.next {
  justify-content: center;
  width: 100%;
}
</style>
