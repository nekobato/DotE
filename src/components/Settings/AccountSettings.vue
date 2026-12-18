<script setup lang="ts">
import { useStore } from "@/store";
import { useBlueskyStore } from "@/store/bluesky";
import { NewUser, useUsersStore } from "@/store/users";
import { Icon } from "@iconify/vue";
import { ref, shallowRef, watch } from "vue";
import type { MisskeyAccount } from "@shared/misskey-account";
import { ipcSend } from "@/utils/ipc";
import { ElAvatar, ElRadioButton, ElRadioGroup } from "element-plus";
import type { User } from "@shared/types/store";
import AddAccountMisskey from "./AddAccountMisskey.vue";
import AddAccountMastodon from "./AddAccountMastodon.vue";
import AddAccountBluesky from "./AddAccountBluesky.vue";
import InstanceIcon from "../InstanceIcon.vue";

const store = useStore();
const usersStore = useUsersStore();
const blueskyStore = useBlueskyStore();

const state = ref({
  actions: {
    delete: {
      id: null as string | null,
    },
  },
});

const newAccountInstanceType = ref<"misskey" | "mastodon" | "bluesky">();
const pendingMisskey = shallowRef<MisskeyAccount>();
const saving = ref(false);
const saveError = ref("");

const startDeleteAccount = (id: string) => {
  resetStatues();
  state.value.actions.delete.id = id;
};

const confirmDeleteAccount = async () => {
  if (state.value.actions.delete.id) {
    await usersStore.deleteUser(state.value.actions.delete.id);
  }
  state.value.actions.delete.id = null;

  setTimeout(() => {
    window.ipc.send("main:reload");
  }, 100);
};

const resetStatues = () => {
  state.value.actions.delete.id = null;
};

const getInstanceFromUser = (user: User) => {
  return store.instances?.find((i) => i.id === user.instanceId);
};

const isBlueskyUser = (user: User) => getInstanceFromUser(user)?.type === "bluesky";

watch(
  () => store.users.filter(isBlueskyUser),
  (users) => users.forEach((user) => void blueskyStore.checkSession(user)),
  { immediate: true },
);

const startAddAccount = () => {
  newAccountInstanceType.value = "misskey";
};

const exitAddAccount = () => {
  if (saving.value) return;
  pendingMisskey.value = undefined;
  saveError.value = "";
  newAccountInstanceType.value = undefined;
};

/** MiAuth tokens can only be fetched once. Retry the save using the original approval. */
const saveMisskeyAccount = async (account: MisskeyAccount) => {
  if (saving.value) return;
  pendingMisskey.value = account;
  saving.value = true;
  saveError.value = "";
  try {
    await usersStore.registerMisskey(account);
    pendingMisskey.value = undefined;
    newAccountInstanceType.value = undefined;
    ipcSend("main:reload");
  } catch {
    saveError.value = "登録を完了できませんでした。認証済みの情報で保存を再試行できます。";
  } finally {
    saving.value = false;
  }
};

const createAccount = async (user: NewUser) => {
  newAccountInstanceType.value = undefined;
  await usersStore.createUser(user);
};
</script>

<template>
  <div class="account-settings dote-post-list">
    <h2 class="dote-field-group-title">アカウント</h2>
    <div class="accounts-container" v-for="user in store.users" :key="user.id">
      <div class="dote-field-row">
        <InstanceIcon :instance="getInstanceFromUser(user)" />
        <ElAvatar :src="user.avatarUrl || ''" class="avatar" />
        <div class="content">
          <span class="nickname">{{ user.name }}</span>
          <span class="instance">@{{ usersStore.findInstance(user.instanceId)?.url.replace("https://", "") }}</span>
          <p v-if="blueskyStore.reconnectFailed(user.id)" class="reconnect-error" role="alert">
            再接続できませんでした。再度お試しください。
          </p>
        </div>
        <div class="actions">
          <button
            v-if="isBlueskyUser(user) && blueskyStore.needsReconnect(user)"
            class="nn-button size-small action"
            type="button"
            :disabled="Boolean(blueskyStore.reconnectingUserId)"
            @click="blueskyStore.reconnect(user.id)"
          >
            {{ blueskyStore.reconnectingUserId === user.id ? "認証中…" : "再接続" }}
          </button>
          <button
            class="nn-button size-small action"
            @click="startDeleteAccount(user.id)"
            v-if="!state.actions.delete.id"
          >
            <Icon icon="ion:trash" class="nn-icon" />
          </button>
          <button class="nn-button size-small action" @click="resetStatues" v-if="state.actions.delete.id === user.id">
            <Icon icon="ion:close" class="nn-icon" />
          </button>
        </div>
      </div>
      <div class="dote-field-row as-thread indent-1" v-if="state.actions.delete.id === user.id">
        <div class="content">
          <span class="nickname">確認：削除しますか？</span>
        </div>
        <div class="actions">
          <button class="nn-button size-small type-warning action" @click="confirmDeleteAccount()">
            <Icon icon="ion:checkmark-done" class="nn-icon" />
          </button>
        </div>
      </div>
    </div>
    <!-- new accounts -->
    <div class="dote-field-row as-thread indent-1" :class="{ active: newAccountInstanceType }">
      <div class="content" v-if="newAccountInstanceType">
        <h3>新規アカウント</h3>
      </div>
      <div class="actions">
        <span class="add-account-hint" v-if="!newAccountInstanceType && store.users.length === 0"
          >アカウント追加 →</span
        >
        <button class="nn-button size-small action" v-if="!newAccountInstanceType" @click="startAddAccount">
          <Icon icon="mingcute:add-fill" class="nn-icon" />
        </button>
        <button
          class="nn-button size-small action"
          v-if="newAccountInstanceType"
          :disabled="saving"
          @click="exitAddAccount"
        >
          <Icon icon="ion:close" class="nn-icon" />
        </button>
      </div>
    </div>
    <div class="dote-field-row as-thread indent-1 active" v-if="newAccountInstanceType">
      <div class="content">
        <ElRadioGroup v-model="newAccountInstanceType" :disabled="!!pendingMisskey" size="small">
          <ElRadioButton class="radio-button" key="misskey" value="misskey">Misskey</ElRadioButton>
          <ElRadioButton class="radio-button" key="mastodon" value="mastodon">Mastodon</ElRadioButton>
          <ElRadioButton class="radio-button" key="bluesky" value="bluesky">Bluesky</ElRadioButton>
        </ElRadioGroup>
      </div>
    </div>
    <div v-if="pendingMisskey" class="dote-field-row as-thread indent-1 active">
      <span v-if="saving" role="status">アカウントを登録しています…</span>
      <template v-else>
        <span role="alert">{{ saveError }}</span>
        <button class="nn-button size-small action" @click="saveMisskeyAccount(pendingMisskey)">保存を再試行</button>
      </template>
    </div>
    <AddAccountMisskey
      v-else-if="newAccountInstanceType === 'misskey'"
      @complete="saveMisskeyAccount"
      @close="exitAddAccount"
    />
    <AddAccountMastodon
      v-if="newAccountInstanceType === 'mastodon'"
      @complete="createAccount"
      @close="exitAddAccount"
    />
    <AddAccountBluesky v-if="newAccountInstanceType === 'bluesky'" @complete="createAccount" @close="exitAddAccount" />
  </div>
</template>

<style lang="scss" scoped>
.account-settings {
  width: 100%;
  padding: 8px 0 0;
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
.add-account-hint {
  margin-left: 8px;
  color: var(--color-text-caption);
  font-size: var(--font-size-12);
}
.reconnect-error {
  margin: 4px 0 0;
  color: var(--color-text-subtitle);
  font-size: var(--font-size-12);
}
</style>
