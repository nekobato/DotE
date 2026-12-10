<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { Icon } from "@iconify/vue";
import { ElDialog, ElDropdown, ElDropdownItem, ElDropdownMenu } from "element-plus";
import ViewHeader from "@/components/BlueskyDiscovery/BlueskyViewHeader.vue";
import { useMastodonStore } from "@/store/mastodon";
import type { MastodonAccount, MastodonRelationship, MastodonStatusPage, MastodonToot } from "@/types/mastodon";
import { mastodonViewActionsKey } from "@/types/mastodon-discovery";
import { ipcSend } from "@/utils/ipc";
import { mastodonAccountAddress, parseMastodonText, replaceRefreshedMastodonStatus } from "@/utils/mastodon";
import { vSafeHtml } from "@/utils/safeHtmlDirective";
import type { ApiErrorPayload } from "@shared/types/ipc";
import type { MastodonRelationshipAction } from "@shared/types/mastodon";
import MastodonFeedback from "./MastodonFeedback.vue";
import MastodonStatusList from "./MastodonStatusList.vue";

const { initialAccount, userId, instanceUrl } = defineProps<{
  initialAccount: MastodonAccount;
  userId: string;
  instanceUrl: string;
  backLabel: string;
}>();
const emit = defineEmits<{ back: []; reply: [MastodonToot]; boost: [MastodonToot] }>();
const mastodon = useMastodonStore();
const actions = inject(mastodonViewActionsKey, null);
const account = shallowRef(initialAccount);
const relationship = shallowRef<MastodonRelationship | null>();
const posts = shallowRef<MastodonToot[]>([]);
const nextCursor = ref<string>();
const profileError = shallowRef<ApiErrorPayload>();
const relationshipError = shallowRef<ApiErrorPayload>();
const postError = shallowRef<ApiErrorPayload>();
const postLoading = ref(false);
const postsLoaded = ref(false);
const pending = ref(false);
const menuOpen = ref(false);
const blockConfirm = ref(false);
const actionError = shallowRef<{ action: string; error: ApiErrorPayload }>();
let active = true;

const name = computed(() => account.value.display_name || account.value.username);
const address = computed(() => mastodonAccountAddress(account.value, instanceUrl));
const self = computed(() => actions?.isOwnAccount(account.value) ?? false);
const followLabel = computed(() => {
  if (relationship.value?.requested) return "承認待ち";
  return relationship.value?.following ? "フォロー中" : "フォロー";
});
const actionLabels: Record<MastodonRelationshipAction, string> = {
  follow: "フォロー",
  unfollow: "フォローを解除",
  mute: "ミュート",
  unmute: "ミュートを解除",
  block: "ブロック",
  unblock: "ブロックを解除",
};

const loadProfile = async () => {
  profileError.value = undefined;
  const result = await mastodon.requestForAccount<MastodonAccount>(userId, {
    method: "mastodon:getProfile",
    id: initialAccount.id,
  });
  if (!active) return;
  if (result.ok) account.value = result.data;
  else profileError.value = result.error;
};

const loadRelationship = async () => {
  if (self.value) return;
  relationshipError.value = undefined;
  const result = await mastodon.requestForAccount<MastodonRelationship | null>(userId, {
    method: "mastodon:getRelationship",
    id: initialAccount.id,
  });
  if (!active) return;
  if (result.ok && result.data) relationship.value = result.data;
  else
    relationshipError.value = result.ok
      ? { type: "unknown", message: "アカウント関係を取得できませんでした" }
      : result.error;
};

const loadPosts = async (cursor?: string) => {
  if (postLoading.value) return;
  postLoading.value = true;
  postError.value = undefined;
  const result = await mastodon.requestForAccount<MastodonStatusPage>(userId, {
    method: "mastodon:getAccountStatuses",
    id: initialAccount.id,
    cursor,
  });
  if (!active) return;

  postLoading.value = false;
  if (!result.ok) {
    postError.value = result.error;
    return;
  }
  const previous = cursor ? posts.value : [];
  const ids = new Set(previous.map(({ id }) => id));
  posts.value = [...previous, ...result.data.posts.filter(({ id }) => !ids.has(id) && ids.add(id))];
  nextCursor.value = cursor !== result.data.nextCursor ? result.data.nextCursor : undefined;
  postsLoaded.value = true;
};

const changeRelationship = async (action: MastodonRelationshipAction) => {
  if (!relationship.value || self.value || pending.value) return;
  pending.value = true;
  actionError.value = undefined;
  const result = await mastodon.requestForAccount<MastodonRelationship>(userId, {
    method: "mastodon:setRelationship",
    id: initialAccount.id,
    action,
  });
  if (!active) return;
  pending.value = false;
  if (result.ok) {
    relationship.value = result.data;
    blockConfirm.value = false;
  } else {
    actionError.value = { action: actionLabels[action], error: result.error };
  }
};

const toggleFollow = () =>
  changeRelationship(relationship.value?.following || relationship.value?.requested ? "unfollow" : "follow");

const handleCommand = (command: string) => {
  switch (command) {
    case "open":
      ipcSend("open-url", { url: account.value.url });
      break;
    case "report":
      actions?.openReport({ account: account.value });
      break;
    case "block":
      actionError.value = undefined;
      blockConfirm.value = true;
      break;
    case "unblock":
    case "mute":
    case "unmute":
      void changeRelationship(command);
      break;
  }
};

const back = (event: KeyboardEvent) => {
  if (event.defaultPrevented || event.isComposing || menuOpen.value || blockConfirm.value) return;
  event.preventDefault();
  event.stopPropagation();
  emit("back");
};

onMounted(() => {
  void loadProfile();
  void loadRelationship();
  void loadPosts();
});
onBeforeUnmount(() => {
  active = false;
});
</script>

<template>
  <section class="view" aria-label="プロフィール" @keydown.esc="back">
    <ViewHeader title="プロフィール" :back-label="backLabel" @back="emit('back')" />
    <div class="content" data-view-scroll>
      <div class="profile">
        <div class="summary">
          <img v-if="account.avatar" class="avatar" :src="account.avatar" width="48" height="48" alt="" />
          <div class="identity">
            <h2>{{ name }}</h2>
            <p class="address">{{ address }}</p>
          </div>
          <div class="actions">
            <button
              v-if="!self && relationship && !relationship.blocking"
              type="button"
              class="follow nn-button size-small type-ghost"
              :aria-label="relationship.requested ? 'フォローリクエストを取り消す' : undefined"
              :aria-pressed="relationship.following || relationship.requested"
              :disabled="pending"
              @click="toggleFollow"
            >
              {{ followLabel }}
            </button>
            <ElDropdown
              trigger="click"
              placement="bottom-end"
              @command="handleCommand"
              @visible-change="menuOpen = $event"
            >
              <button
                class="nn-button size-small type-ghost"
                type="button"
                aria-label="アカウント操作"
                :disabled="pending"
              >
                <Icon icon="mingcute:more-2-line" class="nn-icon size-xsmall" aria-hidden="true" />
              </button>
              <template #dropdown>
                <ElDropdownMenu>
                  <template v-if="!self && relationship">
                    <ElDropdownItem :command="relationship.muting ? 'unmute' : 'mute'">
                      {{ relationship.muting ? "ミュート解除" : "ミュート" }}
                    </ElDropdownItem>
                    <ElDropdownItem :command="relationship.blocking ? 'unblock' : 'block'">
                      {{ relationship.blocking ? "ブロック解除" : "ブロック…" }}
                    </ElDropdownItem>
                  </template>
                  <ElDropdownItem v-if="!self && actions" command="report">通報…</ElDropdownItem>
                  <ElDropdownItem command="open">ブラウザで開く</ElDropdownItem>
                </ElDropdownMenu>
              </template>
            </ElDropdown>
          </div>
        </div>
        <div v-if="account.note" class="bio" v-safe-html="parseMastodonText(account.note, account.emojis ?? [])" />
        <dl v-if="account.fields?.length" class="fields">
          <template v-for="(field, index) in account.fields" :key="index">
            <dt>{{ field.name }}</dt>
            <dd v-safe-html="field.value" />
          </template>
        </dl>
        <div class="stats">
          <span
            ><strong>{{ account.statuses_count }}</strong> 投稿</span
          >
          <span
            ><strong>{{ account.following_count }}</strong> フォロー</span
          >
          <span
            ><strong>{{ account.followers_count }}</strong> フォロワー</span
          >
        </div>
        <MastodonFeedback v-if="profileError" :error="profileError" action="プロフィールを取得">
          <button class="nn-button size-xsmall" type="button" @click="loadProfile">再試行</button>
        </MastodonFeedback>
        <MastodonFeedback v-if="relationshipError" :error="relationshipError" action="アカウント関係を取得">
          <button class="nn-button size-xsmall" type="button" @click="loadRelationship">再試行</button>
        </MastodonFeedback>
        <MastodonFeedback v-if="actionError && !blockConfirm" :error="actionError.error" :action="actionError.action" />
      </div>
      <h2 class="posts-title">投稿</h2>
      <MastodonStatusList
        :posts="posts"
        :instance-url="instanceUrl"
        :user-id="userId"
        @reply="emit('reply', $event)"
        @boost="emit('boost', $event)"
        @post-refreshed="(source, updated) => (posts = replaceRefreshedMastodonStatus(posts, source, updated))"
      />
      <p v-if="postLoading" class="status" role="status">投稿を取得中…</p>
      <MastodonFeedback v-else-if="postError" :error="postError" action="投稿を取得">
        <button class="nn-button size-xsmall" type="button" @click="loadPosts(nextCursor)">再試行</button>
      </MastodonFeedback>
      <p v-else-if="postsLoaded && !posts.length" class="status" role="status">表示できる投稿はありません</p>
      <button v-else-if="nextCursor" class="next nn-button type-ghost" type="button" @click="loadPosts(nextCursor)">
        次の投稿を表示
      </button>
    </div>
    <ElDialog
      v-model="blockConfirm"
      title="アカウントをブロックしますか？"
      width="320px"
      append-to-body
      destroy-on-close
      :close-on-click-modal="false"
      :close-on-press-escape="!pending"
      :show-close="!pending"
    >
      <p>{{ name }}（{{ address }}）</p>
      <MastodonFeedback v-if="actionError" :error="actionError.error" :action="actionError.action" />
      <template #footer>
        <div class="dialog-actions">
          <button class="nn-button size-small" type="button" :disabled="pending" @click="blockConfirm = false">
            キャンセル
          </button>
          <button
            class="nn-button size-small type-warning"
            type="button"
            :disabled="pending"
            @click="changeRelationship('block')"
          >
            {{ pending ? "処理中…" : "ブロックする" }}
          </button>
        </div>
      </template>
    </ElDialog>
  </section>
</template>

<style scoped lang="scss">
.view {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  color: var(--color-text-body);
  background: var(--dote-background-color);
}

.content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.profile {
  display: grid;
  gap: 12px;
  padding: 12px;
  border-bottom: 1px solid var(--dote-border-color);
}

.summary {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.avatar {
  flex-shrink: 0;
  object-fit: cover;
  border-radius: 50%;
}

.identity {
  flex: 1;
  min-width: 104px;
  overflow-wrap: anywhere;

  > h2 {
    font-size: var(--font-size-18);
  }
}

.address {
  margin-top: 4px;
  color: var(--dote-color-ink-t5);
  font-size: var(--font-size-12);
}

.actions,
.dialog-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: flex-end;
}

.follow.nn-button {
  border-color: var(--color-accent);
}

.bio,
.fields,
.stats,
.status {
  font-size: var(--font-size-14);
  overflow-wrap: anywhere;
}

.bio,
.fields {
  :deep(a) {
    color: light-dark(var(--color-text-link), var(--color-blue));
  }

  :deep(.emoji) {
    height: var(--font-size-14);
  }
}

.fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  gap: 4px 8px;
}

.stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.posts-title {
  padding: 8px 12px;
  font-size: var(--font-size-14);
}

.status {
  padding: 8px;
}

.next {
  justify-content: center;
  width: 100%;
}
</style>
