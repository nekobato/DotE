<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useId } from "vue";
import { ElDialog, ElMessage } from "element-plus";
import { useMastodonStore } from "@/store/mastodon";
import type { MastodonReportTarget } from "@/types/mastodon";
import { mastodonAccountAddress } from "@/utils/mastodon";
import type { ApiErrorPayload } from "@shared/types/ipc";
import MastodonFeedback from "./MastodonFeedback.vue";

const { userId, instanceUrl, target } = defineProps<{
  userId: string;
  instanceUrl: string;
  target: MastodonReportTarget;
}>();
const emit = defineEmits<{ closed: [] }>();
const mastodon = useMastodonStore();
const visible = ref(true);
const pending = ref(false);
const comment = ref("");
const commentId = useId();
const error = shallowRef<ApiErrorPayload>();
const name = computed(() => target.account.display_name || target.account.username);
let active = true;

const submit = async () => {
  if (pending.value) return;
  pending.value = true;
  error.value = undefined;
  const result = await mastodon.requestForAccount(userId, {
    method: "mastodon:report",
    accountId: target.account.id,
    statusId: target.statusId,
    comment: comment.value.trim() || undefined,
  });
  if (!active) return;
  pending.value = false;
  if (result.ok) {
    ElMessage.success("通報を送信しました");
    visible.value = false;
  } else {
    error.value = result.error;
  }
};

onBeforeUnmount(() => {
  active = false;
});
</script>

<template>
  <ElDialog
    v-model="visible"
    :title="name + 'を通報'"
    width="320px"
    append-to-body
    :close-on-click-modal="false"
    :close-on-press-escape="!pending"
    :show-close="!pending"
    @closed="emit('closed')"
  >
    <p class="target">{{ mastodonAccountAddress(target.account, instanceUrl) }}</p>
    <form @submit.prevent="submit">
      <label :for="commentId" class="nn-label">理由（任意）</label>
      <textarea
        :id="commentId"
        v-model="comment"
        name="comment"
        class="comment nn-text-field"
        rows="3"
        maxlength="1000"
        :disabled="pending"
      />
      <MastodonFeedback v-if="error" :error="error" action="通報を送信" />
      <div class="actions">
        <button type="button" class="nn-button size-small" :disabled="pending" @click="visible = false">
          キャンセル
        </button>
        <button type="submit" class="nn-button size-small type-warning" :disabled="pending">
          {{ pending ? "送信中…" : "通報する" }}
        </button>
      </div>
    </form>
  </ElDialog>
</template>

<style scoped lang="scss">
.target {
  margin-bottom: 16px;
  overflow-wrap: anywhere;
}

.comment.nn-text-field {
  width: 100%;
  height: auto;
  min-height: 72px;
  resize: vertical;
}

.actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 12px;
}
</style>
