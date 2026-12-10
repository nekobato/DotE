<script setup lang="ts">
import MastodonToot from "@/components/PostItem/MastodonToot.vue";
import PostList from "@/components/PostList.vue";
import { useStore } from "@/store";
import { useMastodonStore } from "@/store/mastodon";
import type { MastodonToot as Status } from "@/types/mastodon";

const props = defineProps<{ posts: Status[]; instanceUrl: string; userId: string }>();
const emit = defineEmits<{ reply: [Status]; boost: [Status]; postRefreshed: [source: Status, updated: Status] }>();
const store = useStore();
const mastodon = useMastodonStore();

/** Deliver a refreshed status to the view that requested it. */
const refreshPost = async (source: Status, { id }: { id: string }) => {
  const userId = props.userId;
  const updated = await mastodon.updatePost({ id, userId });
  if (updated && props.userId === userId) emit("postRefreshed", source, updated);
};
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
      @refresh-post="refreshPost(post, $event)"
    />
  </PostList>
</template>
