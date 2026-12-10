<script setup lang="ts">
import { onMounted, useTemplateRef } from "vue";

const {
  title,
  backLabel,
  focusBack = true,
} = defineProps<{
  title: string;
  backLabel: string;
  focusBack?: boolean;
}>();
const emit = defineEmits<{ back: [] }>();
const backButton = useTemplateRef<HTMLButtonElement>("backButton");

onMounted(() => {
  if (focusBack) backButton.value?.focus({ preventScroll: true });
});
</script>

<template>
  <header>
    <button
      ref="backButton"
      data-view-back
      class="nn-button type-ghost"
      type="button"
      :aria-label="backLabel + 'に戻る'"
      @click="emit('back')"
    >
      <span class="back-icon" aria-hidden="true" />
    </button>
    <h1 :title="title">{{ title }}</h1>
  </header>
</template>

<style scoped lang="scss">
header {
  display: grid;
  flex: 0 0 40px;
  grid-template-columns: 40px minmax(0, 1fr) 40px;
  align-items: center;
  border-bottom: 1px solid var(--dote-border-color);
}

button {
  justify-content: center;
  min-height: 28px;
  padding: 0;
}

.back-icon {
  width: 8px;
  height: 8px;
  border-top: 2px solid currentColor;
  border-left: 2px solid currentColor;
  transform: rotate(-45deg);
}

h1 {
  overflow: hidden;
  font-size: var(--font-size-14);
  white-space: nowrap;
  text-align: center;
  text-overflow: ellipsis;
}
</style>
