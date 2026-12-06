<script setup lang="ts">
import { Icon } from "@iconify/vue";
import { note as misskeyNote } from "misskey-js";
import { computed, onMounted, ref, shallowRef } from "vue";
import MisskeyNoteContent from "@/components/PostItem/MisskeyNoteContent.vue";
import PostAttachments from "@/components/PostItem/PostAttachments.vue";
import PostAttachmentsContainer from "@/components/PostItem/PostAttachmentsContainer.vue";
import { useStore } from "@/store";
import { usePostThreadStore } from "@/store/postThread";
import { useTimelineStore } from "@/store/timeline";
import type { ThreadRenotePage } from "@/types/post-thread";
import { parseMisskeyAttachments } from "@/utils/misskey";
import { formatPostDateTime } from "@/utils/postDate";

const { noteId } = defineProps<{ noteId: string }>();
const store = useStore();
const timeline = useTimelineStore();
const thread = usePostThreadStore();
const page = shallowRef<ThreadRenotePage>();
const status = ref<"loading" | "error" | "unavailable">();

const emojis = computed(() =>
  timeline.currentInstance?.type === "misskey" ? timeline.currentInstance.misskey.emojis : [],
);
const entries = computed(() =>
  (page.value?.items ?? []).map((note) => ({
    note,
    kind: misskeyNote.isPureRenote(note)
      ? { label: "Renote", icon: "mingcute:repeat-fill" }
      : { label: "引用", icon: "mingcute:quote-left-fill" },
    attachments: note.files?.length ? parseMisskeyAttachments(note) : [],
  })),
);

const load = async () => {
  if (status.value === "loading") return;
  status.value = "loading";
  const result = await thread.fetchRenotes(noteId, page.value?.cursor);
  if (result.status !== "ready") {
    status.value = result.status;
    return;
  }

  const items = new Map(page.value?.items.map((note) => [note.id, note]));
  for (const note of result.data.items) items.set(note.id, note);
  page.value = { ...result.data, items: [...items.values()] };
  status.value = undefined;
};

onMounted(load);
</script>

<template>
  <div class="renotes" :aria-busy="status === 'loading'">
    <ul v-if="entries.length" class="entries">
      <li v-for="{ note, kind, attachments } in entries" :key="note.id" class="entry">
        <MisskeyNoteContent
          class="content"
          :note="note"
          type="note"
          line-style="all"
          :emojis="emojis"
          :current-instance-url="timeline.currentInstance?.url"
          :hide-cw="store.settings.misskey.hideCw"
        >
          <template #meta>
            <time class="time" :datetime="note.createdAt">{{ formatPostDateTime(note.createdAt) }}</time>
          </template>
          <template #marker>
            <span class="kind" role="img" :aria-label="kind.label" :title="kind.label">
              <Icon :icon="kind.icon" aria-hidden="true" />
            </span>
          </template>
          <PostAttachmentsContainer v-if="attachments?.length" class="attachments">
            <PostAttachments :attachments="attachments" />
          </PostAttachmentsContainer>
        </MisskeyNoteContent>
      </li>
    </ul>
    <p v-if="status === 'loading'" class="status" role="status">Renote・引用を取得中…</p>
    <p v-else-if="status === 'unavailable'" class="status" role="status">Renote・引用は表示できません</p>
    <p v-else-if="status === 'error'" class="status" role="status">Renote・引用を取得できませんでした</p>
    <p v-else-if="!entries.length && !page?.cursor" class="status" role="status">表示できるRenote・引用はありません</p>
    <button
      v-if="status === 'error' || (page?.cursor && status !== 'unavailable')"
      class="more"
      type="button"
      :aria-label="status === 'error' ? '再試行' : 'さらにRenote・引用を表示'"
      :title="status === 'error' ? '再試行' : 'さらに表示'"
      :disabled="status === 'loading'"
      @click="load"
    >
      <Icon :icon="status === 'error' ? 'mingcute:refresh-1-line' : 'mingcute:down-line'" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped lang="scss">
.entries {
  margin: 0;
  padding: 0;
  list-style: none;
}

.entry {
  padding: 8px;
  border-bottom: 1px solid var(--dote-border-color);
}

.content :deep(.username) {
  min-width: 0;
  overflow: hidden;
}

.time {
  flex-shrink: 0;
  margin-inline-start: auto;
  padding-inline-start: 8px;
  color: var(--dote-color-ink-t4);
  font-size: var(--font-size-10);
}

.kind {
  display: flex;
  align-items: center;
  min-height: 16px;
  margin-bottom: 2px;
  color: var(--dote-color-ink-t5);

  > svg {
    width: 16px;
    height: 16px;
  }
}

.attachments {
  margin-top: 4px;
}

.status {
  padding: 8px;
  color: var(--dote-color-ink-t5);
  font-size: var(--font-size-12);
}

.more {
  display: grid;
  width: 100%;
  min-height: 40px;
  place-items: center;
  padding: 0;
  color: var(--dote-color-ink-t5);
  font-size: var(--font-size-16);
  background-color: transparent;
  border: 0;
  cursor: pointer;

  &:hover:not(:disabled) {
    background-color: var(--dote-color-ink-t1);
  }

  &:focus-visible {
    outline: 2px solid var(--color-blue);
    outline-offset: -2px;
  }

  &:disabled {
    cursor: default;
    opacity: 0.5;
  }
}
</style>
