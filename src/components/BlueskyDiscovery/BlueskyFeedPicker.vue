<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import type { BlueskyFeedEntry } from "@shared/types/bluesky";
import { useBlueskyStore } from "@/store/bluesky";

const {
  userId,
  actionLabel = "追加",
  save,
} = defineProps<{
  userId: string;
  actionLabel?: string;
  save: (feed: BlueskyFeedEntry) => Promise<void>;
}>();

const bluesky = useBlueskyStore();
const savedFeeds = ref<BlueskyFeedEntry[]>([]);
const chosenUri = ref("");
const url = ref("");
const loading = ref(false);
const loadError = ref(false);
const saving = ref(false);
const saveError = ref("");
let mounted = true;

const load = async () => {
  if (loading.value) return;
  loading.value = true;
  loadError.value = false;
  const result = await bluesky.getSavedFeeds(userId);
  if (!mounted) return;
  loading.value = false;
  if (result?.ok) savedFeeds.value = result.data;
  else loadError.value = true;
};

const submit = async () => {
  if (saving.value || (!chosenUri.value && !url.value.trim())) return;
  saving.value = true;
  saveError.value = "";
  try {
    let feed = savedFeeds.value.find((item) => item.uri === chosenUri.value);
    if (url.value.trim()) {
      const result = await bluesky.resolveFeed(userId, url.value);
      if (!mounted) return;
      if (!result?.ok) {
        saveError.value =
          result?.error.code === "InvalidBlueskyFeedUrl"
            ? result.error.message
            : "共有URLのフィードを取得できませんでした";
        return;
      }
      feed = result.data;
    }
    if (!feed) return;
    await save(feed);
  } catch {
    saveError.value = "タイムラインを保存できませんでした";
  } finally {
    saving.value = false;
  }
};

onMounted(() => void load());
onBeforeUnmount(() => {
  mounted = false;
});
</script>

<template>
  <form class="picker" @submit.prevent="submit">
    <label>
      <span>Bluesky の保存済みフィード</span>
      <select v-model="chosenUri" :disabled="saving || !savedFeeds.length" @change="url = ''">
        <option value="">フィードを選択</option>
        <option v-for="feed in savedFeeds" :key="feed.uri" :value="feed.uri">{{ feed.name }}</option>
      </select>
    </label>
    <p v-if="loading" class="hint" role="status">保存済みフィードを取得中…</p>
    <div v-else-if="loadError" class="feedback">
      <span role="status">保存済みフィードを取得できませんでした</span>
      <button class="nn-button size-xsmall" type="button" @click="load">再試行</button>
    </div>
    <p v-else-if="!savedFeeds.length" class="hint" role="status">保存済みフィードはありません</p>
    <label>
      <span>フィードの共有URL</span>
      <input
        v-model="url"
        type="text"
        inputmode="url"
        placeholder="https://bsky.app/profile/…/feed/…"
        :disabled="saving"
        @input="chosenUri = ''"
      />
    </label>
    <p v-if="saveError" class="hint" role="alert">{{ saveError }}</p>
    <div class="actions">
      <button class="nn-button size-small" type="submit" :disabled="saving || (!chosenUri && !url.trim())">
        {{ saving ? "保存中…" : actionLabel }}
      </button>
    </div>
  </form>
</template>

<style scoped lang="scss">
.picker {
  display: grid;
  gap: 12px;
  padding: 12px;
  color: var(--color-text-body);
  font-size: var(--font-size-12);
}

label {
  display: grid;
  gap: 4px;
  min-width: 0;
}

input,
select {
  width: 100%;
  min-height: 32px;
  padding: 4px 8px;
  color: var(--color-text-input);
  font: inherit;
  background: var(--dote-color-ink-t1);
  border: 1px solid var(--dote-border-color);
  border-radius: 4px;
}

.hint,
.feedback {
  color: var(--color-text-caption);
}

.feedback,
.actions {
  display: flex;
  gap: 8px;
  align-items: center;
}

.actions {
  justify-content: flex-end;
}
</style>
