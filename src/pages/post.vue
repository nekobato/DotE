<script lang="ts" setup>
import Header from "@/components/Header.vue";
import Layout from "@/components/layouts/WithHeader.vue";
import { ipcSend } from "@/utils/ipc";
import type { PostComposerPayload } from "@shared/types/postDraft";
import { onBeforeUnmount, ref } from "vue";
import { useRouter, RouterView } from "vue-router";

const router = useRouter();
const pagedata = ref<unknown>({});
const activePage = ref<{ flushDraft?: () => Promise<boolean>; isBusy?: () => boolean }>();
let changeRequest = 0;

async function openPostPage(path: string, payload: unknown) {
  const request = ++changeRequest;
  if (activePage.value?.isBusy?.()) return;
  if ((await activePage.value?.flushDraft?.()) === false || request !== changeRequest) return;
  pagedata.value = payload ?? {};
  await router.push(path);
}

function openDraft(payload: PostComposerPayload) {
  void openPostPage("/post/create", payload);
}

async function requestClose() {
  const request = ++changeRequest;
  if (activePage.value?.isBusy?.()) {
    ipcSend("post:hide");
    return;
  }
  if ((await activePage.value?.flushDraft?.()) === false || request !== changeRequest) return;
  ipcSend("post:close");
}

function onEscape(event: KeyboardEvent) {
  if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented) {
    event.preventDefault();
    void requestClose();
  }
}

const listeners = [
  window.ipc?.on("post:create", (_, payload) => openPostPage("/post/create", payload)),
  window.ipc?.on("post:detail", (_, payload) => openPostPage("/post/detail", payload)),
  window.ipc?.on("post:reaction", (_, payload) => openPostPage("/post/reaction", payload)),
  window.ipc?.on("post:repost", (_, payload) => openPostPage("/post/create", payload)),
  window.ipc?.on("post:request-close", requestClose),
  window.ipc?.on("post:prepare-quit", async () => {
    await activePage.value?.flushDraft?.();
    ipcSend("post:quit-ready");
  }),
  window.ipc?.on("post:close", () => {
    changeRequest += 1;
    void router.replace("/post");
  }),
];
document.addEventListener("keydown", onEscape);

onBeforeUnmount(() => {
  document.removeEventListener("keydown", onEscape);
  listeners.forEach((unsubscribe) => unsubscribe?.());
});
</script>

<template>
  <Layout>
    <Header windowType="post" />
    <RouterView v-slot="{ Component }">
      <component :is="Component" ref="activePage" :data="pagedata" @open-draft="openDraft" />
    </RouterView>
  </Layout>
</template>
