<script setup lang="ts">
import { usePublishedPostStore } from "@/store/publishedPost";
import type { PublishedPost } from "@shared/types/postDraft";
import { useStore } from "@/store";
import { useSettingsStore } from "@/store/settings";
import { useTimelineStore } from "@/store/timeline";
import { useNotificationUnreadStore } from "@/store/notificationUnread";
import { onBeforeMount, onBeforeUnmount, watch } from "vue";
import { RouterView, useRouter, useRoute } from "vue-router";
import { useStream } from "@/composables/useStream";
import { useEventListener, useIntervalFn } from "@vueuse/core";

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

onBeforeMount(async () => {
  await store.init();

  if (timelineStore.isTimelineAvailable) {
    await router.push("/main/timeline");
  } else {
    await router.push("/main/settings");
  }
});

onBeforeUnmount(() => {
  disposeIpcHandlers();
  disposePublicationListener?.();
  disconnectAllStreams();
});
</script>
<template>
  <RouterView />
</template>
