<script setup lang="ts">
/** Identity and profile details above an author's existing Bluesky feed. */
import { useBlueskyStore } from "@/store/bluesky";
import { resolveBlueskyProfileUrl } from "@/utils/blueskyWebUrl";
import { ipcSend } from "@/utils/ipc";
import type { AppBskyActorDefs } from "@atproto/api";
import { Icon } from "@iconify/vue";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";

const { actor, userId } = defineProps<{ actor: AppBskyActorDefs.ProfileViewBasic; userId: string }>();
const bluesky = useBlueskyStore();
const profile = shallowRef<AppBskyActorDefs.ProfileViewDetailed>();
const status = ref<"idle" | "loading" | "ready" | "failed">("idle");
const account = computed(() => profile.value ?? actor);
const counts = computed(() =>
  [
    { label: "投稿", count: profile.value?.postsCount },
    { label: "フォロー", count: profile.value?.followsCount },
    { label: "フォロワー", count: profile.value?.followersCount },
  ].filter(({ count }) => count !== undefined),
);
let active = true;

/** Load details independently of post pagination so either read can be retried on its own. */
const loadProfile = async () => {
  if (status.value === "loading") return;
  status.value = "loading";
  const result = await bluesky.fetchProfile(userId, actor.did);
  if (!active) return;
  if (!result?.ok || result.data?.did !== actor.did) {
    status.value = "failed";
    return;
  }
  profile.value = result.data;
  status.value = "ready";
};

/** Open the actor's stable profile URL in the system browser. */
const openInBrowser = () => {
  ipcSend("open-url", { url: resolveBlueskyProfileUrl(actor.did) });
};

onMounted(loadProfile);
onBeforeUnmount(() => {
  active = false;
});
</script>

<template>
  <section class="profile">
    <div class="identity-row">
      <img v-if="account.avatar" class="avatar" :src="account.avatar" width="48" height="48" alt="" />
      <div class="identity">
        <h2>{{ account.displayName || account.handle }}</h2>
        <p class="handle">@{{ account.handle }}</p>
      </div>
      <button
        class="nn-button size-small type-ghost open-profile"
        type="button"
        aria-label="Blueskyで開く"
        title="Blueskyで開く"
        @click="openInBrowser"
      >
        <Icon icon="mingcute:external-link-line" class="nn-icon size-xsmall" aria-hidden="true" />
      </button>
    </div>
    <p v-if="profile?.description" class="bio">{{ profile.description }}</p>
    <div v-if="counts.length" class="stats">
      <span v-for="{ label, count } in counts" :key="label"
        ><strong>{{ count }}</strong> {{ label }}</span
      >
    </div>
    <p v-if="status === 'loading'" class="status" role="status">プロフィールを取得中…</p>
    <div v-else-if="status === 'failed'" class="feedback">
      <span class="status" role="status">プロフィールを取得できませんでした</span>
      <button class="nn-button size-xsmall" type="button" @click="loadProfile">再試行</button>
    </div>
  </section>
</template>

<style scoped lang="scss">
.profile {
  display: grid;
  gap: 12px;
  padding: 12px;
  border-bottom: 1px solid var(--dote-border-color);
}

.identity-row {
  display: flex;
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
  min-width: 0;
  overflow-wrap: anywhere;

  h2 {
    font-size: var(--font-size-18);
  }
}

.open-profile {
  flex: 0 0 auto;
  justify-content: center;
  min-width: 32px;
  padding: 0;
}

.handle,
.status {
  color: var(--dote-color-ink-t5);
  font-size: var(--font-size-12);
}

.handle {
  margin-top: 4px;
}

.bio,
.stats {
  font-size: var(--font-size-14);
}

.bio {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.stats,
.feedback {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
</style>
