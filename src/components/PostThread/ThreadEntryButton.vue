<script setup lang="ts">
import { Icon } from "@iconify/vue";
import { inject } from "vue";
import { openPostThreadKey, type ThreadTarget } from "@/types/post-thread";

const { target } = defineProps<{ target?: ThreadTarget }>();
const openThread = inject(openPostThreadKey, null);

const open = (event: MouseEvent) => {
  if (target) openThread?.(target, event.currentTarget as HTMLButtonElement);
};
</script>

<template>
  <button v-if="openThread && target" class="thread-entry" type="button" @click="open">
    会話を表示
    <Icon icon="mingcute:right-line" aria-hidden="true" />
  </button>
</template>

<style scoped lang="scss">
.thread-entry {
  display: flex;
  flex-shrink: 0;
  gap: 4px;
  min-height: 24px;
  margin-inline-start: auto;
  padding: 0 4px;
  color: light-dark(var(--color-text-link-active), var(--color-blue));
  font-size: var(--font-size-12);
  white-space: nowrap;
  background: transparent;
  border: 0;
  border-radius: 4px;
  cursor: pointer;

  &:hover {
    text-decoration: underline;
  }
}
</style>
