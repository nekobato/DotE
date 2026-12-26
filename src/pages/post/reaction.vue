<script setup lang="ts">
import type { MisskeyEntities } from "@shared/types/misskey";
import type { IpcSendEventMaps } from "@shared/types/ipc";
import { PropType, onMounted, ref, watch } from "vue";
import { ipcSend } from "@/utils/ipc";
import EmojiPicker from "@/components/EmojiPicker.vue";

const props = defineProps({
  data: {
    type: Object as PropType<IpcSendEventMaps["post:reaction"]>,
    required: true,
  },
});
const emojiPickerRef = ref<{
  focusSearch: () => void;
  resetSearch: () => void;
} | null>(null);

const close = () => {
  ipcSend("post:close");
};

/** Return the original owner with the choice, never the currently visible account. */
const selectEmoji = (emoji: MisskeyEntities.EmojiSimple) => {
  ipcSend("main:reaction", {
    userId: props.data.userId,
    instanceUrl: props.data.instanceUrl,
    postId: props.data.noteId,
    reaction: `:${emoji.name}@.:`,
  });
  close();
};

watch(
  () => props.data,
  () => {
    if (!props.data.noteId) {
      close();
    }

    emojiPickerRef.value?.resetSearch();
    emojiPickerRef.value?.focusSearch();
  },
);

onMounted(() => {
  emojiPickerRef.value?.resetSearch();
  emojiPickerRef.value?.focusSearch();
});
</script>

<template>
  <div class="page">
    <EmojiPicker ref="emojiPickerRef" :emojis="props.data.emojis || []" @select="selectEmoji" />
  </div>
</template>

<style lang="scss" scoped>
.page {
  display: flex;
  flex-wrap: wrap;
  width: 100%;
  height: 100%;
  overflow: hidden;
}
</style>
