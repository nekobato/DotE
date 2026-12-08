<script setup lang="ts">
import DoteLoading from "@/components/common/DoteLoading.vue";

defineProps({
  loading: {
    type: Boolean,
    required: false,
    default: false,
  },
  loadingText: {
    type: String,
    required: false,
    default: "",
  },
  disabled: {
    type: Boolean,
    required: false,
    default: false,
  },
});
</script>

<template>
  <button
    class="nn-button type-primary"
    :class="{ loading, 'has-loading-label': loading && loadingText }"
    :disabled="disabled"
  >
    <div class="button-content">
      <slot />
    </div>
    <div v-if="loading && loadingText" class="loading-label">
      <span class="loading-spinner" aria-hidden="true" />
      {{ loadingText }}
    </div>
    <DoteLoading v-else class="loading-icon" size="small" />
  </button>
</template>

<style lang="scss" scoped>
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

button > .loading-icon {
  position: absolute;
  visibility: hidden;
}
.loading-label {
  display: inline-flex;
  gap: 4px;
  align-items: center;
}
.loading-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: spin 800ms linear infinite;
}
@media (prefers-reduced-motion: reduce) {
  .loading-spinner {
    animation: none;
  }
}
.button-content {
  display: contents;
}
.loading {
  .button-content {
    visibility: hidden;
  }
  > .loading-icon {
    visibility: visible;
  }
}
.has-loading-label .button-content {
  display: none;
}
.button-icon {
  margin-left: 4px;
}
</style>
