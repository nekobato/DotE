<script setup lang="ts">
import { ChannelName } from "@shared/types/store";
import { type PropType } from "vue";
import { Icon } from "@iconify/vue";

const props = defineProps({
  channel: {
    type: String as PropType<ChannelName>,
    required: false,
  },
});

const channelNameToIconMap = {
  "misskey:homeTimeline": "tabler:home",
  "misskey:localTimeline": "tabler:planet",
  "misskey:socialTimeline": "tabler:universe",
  "misskey:globalTimeline": "tabler:whirl",
  "misskey:userList": "tabler:list",
  "misskey:hashtag": "tabler:hash",
  "misskey:antenna": "tabler:antenna",
  "misskey:channel": "tabler:device-tv",
  "misskey:search": "tabler:search",
  "misskey:notifications": "tabler:bell",
  "mastodon:homeTimeline": "mingcute:home-3-line",
  "mastodon:localTimeline": "mingcute:group-3-line",
  "mastodon:publicTimeline": "mingcute:earth-2-line",
  "mastodon:hashtag": "mingcute:hashtag-line",
  "mastodon:list": "mingcute:list-check-line",
  "mastodon:notifications": "mingcute:notification-line",
  "mastodon:bookmarks": "mingcute:bookmark-line",
  "bluesky:homeTimeline": "mingcute:home-3-line",
  "bluesky:notifications": "mingcute:notification-line",
  "bluesky:customFeed": "mingcute:layers-line",
  "bluesky:search": "mingcute:search-line",
};
</script>
<template>
  <span class="channel-icon">
    <Icon v-if="props.channel" :icon="channelNameToIconMap[props.channel]" class="icon" />
  </span>
</template>
<style lang="scss" scoped>
.channel-icon {
  display: inline-flex;
  flex: 0 0 20px;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;

  > .icon {
    width: 20px;
    height: 20px;
    color: var(--dote-color-white);
  }
}
</style>
