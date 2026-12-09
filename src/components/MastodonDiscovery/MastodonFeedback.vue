<script setup lang="ts">
import { inject } from "vue";
import type { ApiErrorPayload } from "@shared/types/ipc";
import { mastodonViewActionsKey } from "@/types/mastodon-discovery";
import { mastodonErrorMessage, needsMastodonAccountSettings } from "@/utils/mastodon";

defineProps<{ error: ApiErrorPayload; action: string }>();
const actions = inject(mastodonViewActionsKey, null);
</script>

<template>
  <div class="feedback">
    <span role="alert">{{ mastodonErrorMessage(error, action) }}</span>
    <button
      v-if="actions && needsMastodonAccountSettings(error)"
      class="nn-button size-xsmall"
      type="button"
      @click="actions.openSettings()"
    >
      接続設定を開く
    </button>
    <slot v-else />
  </div>
</template>

<style scoped lang="scss">
.feedback {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  padding: 8px;
  color: var(--color-text-body);
  font-size: var(--font-size-14);
}
</style>
