<script setup lang="ts">
import { misskeyProfile, type MisskeyAccount } from "@shared/misskey-account";
import { doteMisskeyPermissionString } from "@/utils/dote";
import { ipcInvoke, ipcSend } from "@/utils/ipc";
import { Icon } from "@iconify/vue";
import { ElInput } from "element-plus";
import { nanoid } from "nanoid/non-secure";
import { onBeforeUnmount, ref } from "vue";

const emit = defineEmits<{
  complete: [user: MisskeyAccount];
  close: [];
}>();

const instanceUrl = ref("");
const sessionId = ref("");

const checking = ref(false);
const error = ref("");
onBeforeUnmount(() => {
  sessionId.value = "";
});

/** Build the authorization link for this session only. */
const getMisskeyAuthUrl = (instanceUrl: string, sessionId: string) => {
  const url = new URL(`/miauth/${sessionId}`, instanceUrl);
  url.search = new URLSearchParams({
    name: "dote",
    permission: doteMisskeyPermissionString(),
  }).toString();
  return url.toString();
};

/** Separate a pending authorization from a transport error and a malformed approval. */
const checkMiAuth = async () => {
  const session = sessionId.value;
  if (!session || checking.value) return;
  checking.value = true;
  error.value = "";
  try {
    const result = await ipcInvoke("api", {
      method: "misskey:checkMiAuth",
      instanceUrl: instanceUrl.value,
      sessionId: session,
    });
    if (session !== sessionId.value) return;
    if (!result.ok) throw new Error("MiAuth request failed");
    const check = result.data;
    if (check?.ok === false) {
      error.value = "認証が未完了です。ブラウザで許可した後、もう一度確認してください。";
      return;
    }
    const profile = misskeyProfile(check?.user);
    if (check?.ok !== true || typeof check.token !== "string" || !check.token.trim() || !profile) {
      error.value = "認証情報が不足しています。戻って認証をやり直してください。";
      return;
    }
    emit("complete", { ...profile, token: check.token, instanceUrl: instanceUrl.value });
  } catch {
    error.value = "サーバーと通信できませんでした。接続を確認して再試行してください。";
  } finally {
    checking.value = false;
  }
};

/** Use the same server origin for browser authorization, verification and registration. */
const openMisskeyAuthLink = () => {
  const input = instanceUrl.value.trim();
  error.value = "";
  try {
    const url = new URL(/^https?:\/\//i.test(input) ? input : "https://" + input);
    instanceUrl.value = url.origin;
    sessionId.value = nanoid();
    ipcSend("open-url", { url: getMisskeyAuthUrl(url.origin, sessionId.value) });
  } catch {
    sessionId.value = "";
    error.value = "サーバーのURLを確認してください。";
  }
};
</script>

<template>
  <div>
    <!-- Input Instance URL -->
    <div class="dote-field-row as-thread indent-1 active" v-if="!sessionId">
      <div class="content">
        <div class="nn-form-item">
          <ElInput class="account-input" v-model="instanceUrl" placeholder="https://..." size="small" />
        </div>
      </div>
      <div class="actions">
        <button class="nn-button size-small action" @click="openMisskeyAuthLink" :disabled="!instanceUrl">
          認証
          <Icon icon="ion:open" class="nn-icon size-small" />
        </button>
      </div>
    </div>

    <!-- Confirm Auth -->
    <div class="dote-field-row as-thread indent-1 active" v-if="sessionId">
      <div class="content">
        <span>ブラウザで認証を許可してください。</span>
      </div>
      <div class="actions">
        <button class="nn-button size-small action" @click="emit('close')">戻る</button>
        <button class="nn-button size-small action" :disabled="checking" @click="checkMiAuth">
          {{ checking ? "確認中…" : error ? "再確認" : "認証した" }}
        </button>
      </div>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>

<style lang="scss" scoped>
.account-settings {
  width: 100%;
  padding: 8px 0 0;
}
.avatar {
  background-color: #fff;
}
.account {
  display: flex;
  gap: 8px;
  align-items: center;
}
.content {
  padding: 4px 0;
  color: var(--color-text-body);
  font-size: var(--font-size-14);
  .account-input {
    width: 200px;
  }
}
.action {
  > svg {
    width: 16px;
    height: 16px;
  }
  &:hover {
    background: var(--dote-color-ink-t2);
  }
}
</style>
