<script setup lang="ts">
import { usePublishedPostStore } from "@/store/publishedPost";
import type { PublishedPost } from "@shared/types/postDraft";
import { useStore } from "@/store";
import { useSettingsStore } from "@/store/settings";
import { useTimelineStore } from "@/store/timeline";
import { useNotificationUnreadStore } from "@/store/notificationUnread";
import { onBeforeMount, onBeforeUnmount, ref, watch } from "vue";
import { RouterView, useRouter, useRoute } from "vue-router";
import { useStream } from "@/composables/useStream";
import { useEventListener, useIntervalFn } from "@vueuse/core";
import { summarizeDiagnosticError } from "@shared/diagnostics";

const router = useRouter();
const route = useRoute();
const store = useStore();
const timelineStore = useTimelineStore();
const notificationUnreadStore = useNotificationUnreadStore();
const settingsStore = useSettingsStore();
const { initStream, disconnectAllStreams, setupIpcHandlers } = useStream();
const disposeIpcHandlers = setupIpcHandlers();
const publishedPostStore = usePublishedPostStore();
const disposePublicationListener = window.ipc?.on("post:published", (_, post: PublishedPost) => {
  publishedPostStore.receive(post);
});

window.ipc?.on("set-mode", (_, { mode, reflect }) => {
  console.info(mode);
  if (reflect) return;

  settingsStore.setMode(mode);
});

window.ipc?.on("resume-timeline", () => {});

const { pause: pauseUnreadRefresh, resume: resumeUnreadRefresh } = useIntervalFn(
  notificationUnreadStore.refresh,
  30_000,
  {
    immediate: false,
    immediateCallback: true,
  },
);
watch(
  () => notificationUnreadStore.accountIds.join(","),
  (accountIds) => {
    if (accountIds) resumeUnreadRefresh();
    else pauseUnreadRefresh();
  },
  { immediate: true },
);
useEventListener("focus", notificationUnreadStore.refresh);

/**
 * Return the reactive sources that define the active stream subscription.
 */
const timelineStreamSources = () =>
  [
    route.name,
    timelineStore.isTimelineAvailable,
    timelineStore.current?.id,
    timelineStore.current?.userId,
    timelineStore.current?.channel,
    timelineStore.current?.updateInterval,
    timelineStore.current?.options?.channelId,
    timelineStore.current?.options?.antennaId,
    timelineStore.current?.options?.listId,
    timelineStore.current?.options?.tag,
    timelineStore.current?.options?.query,
    timelineStore.current?.options?.feedUri,
    timelineStore.current?.options?.searchSort,
    timelineStore.currentInstance?.url,
  ] as const;

/**
 * Keep the stream connection aligned with the current route and timeline selection.
 */
const syncStreamConnection = () => {
  if (route.name !== "MainTimeline" || !timelineStore.isTimelineAvailable) {
    disconnectAllStreams();
    return;
  }

  initStream();
};

watch(
  timelineStreamSources,
  () => {
    syncStreamConnection();
  },
  { immediate: true },
);

const startup = ref<"loading" | "ready" | "error">("loading");

/** Keep the window usable while the OS unlocks credentials or a page is loading. */
const openInitialPage = async () => {
  startup.value = "loading";
  try {
    await store.init();
    await router.push(timelineStore.isTimelineAvailable ? "/main/timeline" : "/main/settings");
    startup.value = "ready";
  } catch (error) {
    console.error("[main] startup failed", summarizeDiagnosticError(error));
    startup.value = "error";
  }
};

onBeforeMount(openInitialPage);

onBeforeUnmount(() => {
  disposeIpcHandlers();
  disposePublicationListener?.();
  disconnectAllStreams();
});
</script>
<template>
  <RouterView v-if="startup === 'ready'" />
  <div v-else class="startup">
    <p v-if="startup === 'loading'" role="status">アカウントと設定を読み込んでいます…</p>
    <template v-else>
      <p role="alert">画面を開けませんでした</p>
      <button type="button" class="nn-button size-small action" @click="openInitialPage">再試行</button>
    </template>
  </div>
</template>

<style scoped lang="scss">
.startup {
  display: grid;
  gap: 12px;
  place-content: center;
  justify-items: center;
  height: 100%;
  padding: 16px;
  color: var(--color-text-body);
  font-size: var(--font-size-14);
  background-color: var(--color-background);
}
</style>
