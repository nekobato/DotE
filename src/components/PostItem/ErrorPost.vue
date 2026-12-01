<script setup lang="ts">
import { useStore, type ErrorItem } from "@/store";
import { Icon } from "@iconify/vue";
import { onBeforeUnmount, onMounted } from "vue";
import { type PropType } from "vue";

const store = useStore();

const props = defineProps({
  error: {
    type: Object as PropType<ErrorItem & { index?: number }>,
    required: true,
  },
});

const deleteError = () => {
  if (props.error.index !== undefined) store.$state.errors.splice(props.error.index, 1);
};

let dismissTimer: ReturnType<typeof setTimeout> | undefined;
onMounted(() => {
  if (props.error.index !== undefined) dismissTimer = setTimeout(deleteError, 5000);
});
onBeforeUnmount(() => clearTimeout(dismissTimer));
</script>

<template>
  <div class="dote-error-post">
    <div class="icon">
      <Icon icon="mingcute:alert-fill" class="nn-icon size-small" />
    </div>
    <p class="error-body" role="alert">
      {{ props.error.message }}
    </p>
    <div class="actions">
      <slot name="actions" />
      <button
        v-if="props.error.index !== undefined"
        class="nn-button action"
        type="button"
        aria-label="エラーを閉じる"
        @click="deleteError"
      >
        <Icon class="nn-icon size-xsmall" icon="mingcute:close-line" />
      </button>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.dote-error-post {
  display: flex;
  align-items: center;
  min-height: 56px;
  margin-bottom: 8px;
  padding: 8px;
  color: var(--dote-text-color);
  background-color: var(--dote-background-color);
  border-radius: 8px;
}
.icon {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
}
.error-body {
  flex: 1;
  margin: 0;
  font-size: var(--font-size-14);
}
</style>
