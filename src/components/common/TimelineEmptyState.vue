<script setup lang="ts">
defineProps<{ message: string }>();
</script>

<template>
  <p class="empty-state" role="status">
    <span class="icon" aria-hidden="true" />
    <span>{{ message }}</span>
  </p>
</template>

<style scoped lang="scss">
.empty-state {
  display: grid;
  flex: 1 0 auto;
  gap: 12px;
  place-content: center;
  justify-items: center;
  margin: 0;
  padding: 12px 16px;
  color: var(--color-text-caption);
  font-size: var(--font-size-12);
  line-height: 1.5;
  text-align: center;
}

.icon {
  position: relative;
  width: 32px;
  height: 32px;
  color: var(--dote-color-ink-t4);
  border: 2px solid currentColor;
  border-radius: 4px;

  &::before,
  &::after {
    position: absolute;
    right: 0;
    left: 0;
    content: "";
  }

  &::before {
    top: 5px;
    border-top: 2px solid currentColor;
  }

  &::after {
    top: 16px;
    width: 8px;
    height: 2px;
    margin: 0 auto;
    background: currentColor;
    border-radius: 2px;
  }
}
</style>
