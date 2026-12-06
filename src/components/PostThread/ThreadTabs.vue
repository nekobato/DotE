<script setup lang="ts">
import { Icon } from "@iconify/vue";
import { useTemplateRef } from "vue";
import type { ThreadTab } from "@/types/post-thread";

const { selected, repliesId, renotesId } = defineProps<{
  selected: ThreadTab;
  repliesId: string;
  renotesId: string;
}>();
const emit = defineEmits<{ select: [tab: ThreadTab] }>();
const replies = useTemplateRef<HTMLButtonElement>("replies");
const renotes = useTemplateRef<HTMLButtonElement>("renotes");

const focusOtherTab = (event: KeyboardEvent) => {
  const other = event.target === replies.value ? renotes.value : replies.value;
  other?.focus();
};
</script>

<template>
  <div
    class="tabs"
    role="tablist"
    aria-label="会話の表示内容"
    @keydown.left.prevent="focusOtherTab"
    @keydown.right.prevent="focusOtherTab"
    @keydown.home.prevent="replies?.focus()"
    @keydown.end.prevent="renotes?.focus()"
  >
    <button
      :id="repliesId"
      ref="replies"
      class="tab"
      type="button"
      role="tab"
      :aria-selected="selected === 'replies'"
      :tabindex="selected === 'replies' ? 0 : -1"
      aria-label="返信"
      title="返信"
      @click="emit('select', 'replies')"
    >
      <Icon icon="mingcute:message-2-line" aria-hidden="true" />
    </button>
    <button
      :id="renotesId"
      ref="renotes"
      class="tab"
      type="button"
      role="tab"
      :aria-selected="selected === 'renotes'"
      :tabindex="selected === 'renotes' ? 0 : -1"
      aria-label="Renote・引用"
      title="Renote・引用"
      @click="emit('select', 'renotes')"
    >
      <Icon icon="mingcute:repeat-fill" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped lang="scss">
.tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-bottom: 1px solid var(--dote-border-color);
}

.tab {
  position: relative;
  display: grid;
  min-height: 40px;
  place-items: center;
  padding: 0;
  color: var(--dote-color-ink-t5);
  background-color: transparent;
  border: 0;
  cursor: pointer;

  > svg {
    width: 18px;
    height: 18px;
  }

  &[aria-selected="true"]::after {
    position: absolute;
    inset: auto 0 0;
    border-bottom: 2px solid var(--color-blue);
    content: "";
  }

  &:hover {
    background-color: var(--dote-color-ink-t1);
  }

  &:focus-visible {
    outline: 2px solid var(--color-blue);
    outline-offset: -2px;
  }
}
</style>
