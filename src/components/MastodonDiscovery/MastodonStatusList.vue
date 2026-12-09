<script setup lang="ts">
import MastodonToot from "@/components/PostItem/MastodonToot.vue";
import PostList from "@/components/PostList.vue";
import { useStore } from "@/store";
import { useMastodonStore } from "@/store/mastodon";
import type { MastodonToot as Status } from "@/types/mastodon";

defineProps<{ posts: Status[]; instanceUrl: string }>();
const emit = defineEmits<{ reply: [Status]; boost: [Status] }>();
const store = useStore();
const mastodon = useMastodonStore();
</script>

<template>
  <PostList v-if="posts.length">
    <MastodonToot
      v-for="post in posts"
      :key="post.id"
      :data-post-id="post.id"
      :post="post"
      :line-style="store.settings.postStyle"
      :instance-url="instanceUrl"
      @reply="emit('reply', $event)"
      @boost="emit('boost', $event)"
      @refresh-post="mastodon.updatePost"
    />
  </PostList>
</template>
