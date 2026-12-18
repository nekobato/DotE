<script setup lang="ts">
import { timelineSettingError } from "@/utils/timelineSettings";
import { defaultChannelNameFromType } from "@/utils/dote";
import { useStore } from "@/store";
import { Icon } from "@iconify/vue";
import { computed, ref, watch } from "vue";
import type { MisskeyChannel, MisskeyEntities } from "@shared/types/misskey";
import type { ChannelName, Timeline } from "@shared/types/store";
import { ElInput, ElSelect, ElOption } from "element-plus";
import { useInstanceStore } from "@/store/instance";
import { MastodonListItem } from "@/types/mastodon";
import { useMisskeyStore } from "@/store/misskey";
import { useMastodonStore } from "@/store/mastodon";
import { useTimelineStore } from "@/store/timeline";
import type { BlueskyFeedEntry, BlueskySearchSort } from "@shared/types/bluesky";
import BlueskyFeedPicker from "@/components/BlueskyDiscovery/BlueskyFeedPicker.vue";

const props = defineProps<{
  timeline: Timeline;
}>();

const emit = defineEmits<{
  updateTimeline: [Timeline];
}>();

const store = useStore();
const instanceStore = useInstanceStore();
const misskeyStore = useMisskeyStore();
const mastodonStore = useMastodonStore();
const timelineStore = useTimelineStore();

const misskeyStreamOptions: {
  label: string;
  value: ChannelName;
}[] = [
  {
    label: "ホーム",
    value: "misskey:homeTimeline",
  },
  {
    label: "ローカル",
    value: "misskey:localTimeline",
  },
  {
    label: "ソーシャル",
    value: "misskey:socialTimeline",
  },
  {
    label: "グローバル",
    value: "misskey:globalTimeline",
  },
  {
    label: "リスト...",
    value: "misskey:userList",
  },
  {
    label: "アンテナ...",
    value: "misskey:antenna",
  },
  {
    label: "チャンネル...",
    value: "misskey:channel",
  },
  {
    label: "ハッシュタグ...",
    value: "misskey:hashtag",
  },
  {
    label: "検索...",
    value: "misskey:search",
  },
  {
    label: "通知",
    value: "misskey:notifications",
  },
];

const mastodonStreamOptions: {
  label: string;
  value: ChannelName;
}[] = [
  {
    label: "ホーム",
    value: "mastodon:homeTimeline",
  },
  {
    label: "ローカル",
    value: "mastodon:localTimeline",
  },
  {
    label: "パブリック",
    value: "mastodon:publicTimeline",
  },
  {
    label: "リスト...",
    value: "mastodon:list",
  },
  {
    label: "ハッシュタグ...",
    value: "mastodon:hashtag",
  },
  {
    label: "通知",
    value: "mastodon:notifications",
  },
  {
    label: "ブックマーク",
    value: "mastodon:bookmarks",
  },
];

const blueskyStreamOptions: {
  label: string;
  value: ChannelName;
}[] = [
  {
    label: "ホーム",
    value: "bluesky:homeTimeline",
  },
  {
    label: "通知",
    value: "bluesky:notifications",
  },
  {
    label: "カスタムフィード",
    value: "bluesky:customFeed",
  },
  {
    label: "投稿検索",
    value: "bluesky:search",
  },
];

const followedMisskeyChannels = ref<MisskeyChannel[]>([]);
const myMisskeyAntennas = ref<MisskeyEntities.Antenna[]>([]);
const myMisskeyUserLists = ref<MisskeyEntities.UserList[]>([]);
const myMastodonList = ref<MastodonListItem[]>([]);
const channelId = ref(props.timeline.options?.channelId ?? "");
const antennaId = ref(props.timeline.options?.antennaId ?? "");
const listId = ref(props.timeline.options?.listId ?? "");
const tag = ref(props.timeline.options?.tag ?? "");
const searchQuery = ref(props.timeline.options?.query ?? "");
const searchSort = ref<BlueskySearchSort>(props.timeline.options?.searchSort ?? "latest");
const editingFeed = ref(false);

const missingSetting = computed(() => timelineSettingError(props.timeline));
const accountOptions = computed(() =>
  store.users.map((user) => ({
    label:
      user.name +
      "@" +
      store.instances.find((instance) => instance.id === user.instanceId)?.url.replace("https://", ""),
    value: user.id,
  })),
);

const streamOptions = (
  timeline: Timeline,
): {
  label: string;
  value: ChannelName;
}[] => {
  const instance = instanceStore.findInstanceByUserId(timeline.userId);
  switch (instance?.type) {
    case "misskey":
      return misskeyStreamOptions;
    case "mastodon":
      return mastodonStreamOptions;
    case "bluesky":
      return blueskyStreamOptions;
    default:
      return [];
  }
};

const clearOptionValues = () => {
  channelId.value = "";
  antennaId.value = "";
  listId.value = "";
  tag.value = "";
  searchQuery.value = "";
  searchSort.value = "latest";
  editingFeed.value = false;
};

const onChangeUser = async (userId: string) => {
  const instance = instanceStore.findInstanceByUserId(userId);
  if (!instance) return;
  const defaultChannel = defaultChannelNameFromType(instance.type);
  clearOptionValues();
  emit("updateTimeline", {
    ...props.timeline,
    userId,
    channel: defaultChannel,
    options: {},
    updateInterval: props.timeline.updateInterval || 60_000,
  });
};

const onChangeStream = async (channel: ChannelName) => {
  clearOptionValues();
  emit("updateTimeline", {
    ...props.timeline,
    channel,
    options: {},
    updateInterval: channel === "bluesky:search" ? 0 : props.timeline.updateInterval || 60_000,
  });
};

const onChangeChannel = async (channelId: string) => {
  emit("updateTimeline", {
    ...props.timeline,
    options: {
      channelId,
    },
  });
};

const onChangeAntenna = async (antennaId: string) => {
  emit("updateTimeline", {
    ...props.timeline,
    options: {
      antennaId,
    },
  });
};

const onChangeList = async (listId: string) => {
  emit("updateTimeline", {
    ...props.timeline,
    options: {
      listId,
    },
  });
};

const onChangeHashtag = async (tag: string) => {
  emit("updateTimeline", {
    ...props.timeline,
    options: {
      tag,
    },
  });
};

const onChangeSearchQuery = async (query: string) => {
  emit("updateTimeline", {
    ...props.timeline,
    options: {
      query: props.timeline.channel === "bluesky:search" ? query.trim() : query,
      ...(props.timeline.channel === "bluesky:search" ? { searchSort: searchSort.value } : {}),
    },
  });
};

const applyBlueskyFeed = async (feed: BlueskyFeedEntry) => {
  await timelineStore.updateTimeline({
    ...props.timeline,
    options: { feedUri: feed.uri, feedName: feed.name },
  });
  editingFeed.value = false;
};

// A selection belongs to one row and one account. Ignore late replies after either changes.
watch(
  [() => props.timeline.userId, () => props.timeline.channel],
  async ([userId, channel], _, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    followedMisskeyChannels.value = [];
    myMisskeyAntennas.value = [];
    myMisskeyUserLists.value = [];
    myMastodonList.value = [];
    if (channel === "misskey:channel") {
      const items = await misskeyStore.getFollowedChannels(userId);
      if (!cancelled) followedMisskeyChannels.value = items;
    } else if (channel === "misskey:antenna") {
      const items = await misskeyStore.getMyAntennas(userId);
      if (!cancelled) myMisskeyAntennas.value = items;
    } else if (channel === "misskey:userList") {
      const items = await misskeyStore.getUserLists(userId);
      if (!cancelled) myMisskeyUserLists.value = items;
    } else if (channel === "mastodon:list") {
      const items = await mastodonStore.getList(userId);
      if (!cancelled) myMastodonList.value = items;
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="accounts-container">
    <div class="dote-field-row indent-1">
      <div class="content">
        <Icon icon="mingcute:user-1-line" class="nn-icon size-small" />
        <span class="label">アカウント</span>
      </div>
      <div class="actions for-select">
        <ElSelect :model-value="props.timeline.userId" size="small" aria-label="アカウント" @change="onChangeUser">
          <ElOption
            v-for="account in accountOptions"
            :key="account.value"
            :label="account.label"
            :value="account.value"
          />
        </ElSelect>
      </div>
    </div>
    <div class="dote-field-row indent-1">
      <div class="content">
        <Icon icon="mingcute:list-check-3-line" class="nn-icon size-small" />
        <span class="label">チャンネル</span>
      </div>
      <div class="actions for-select">
        <ElSelect :model-value="props.timeline.channel" size="small" aria-label="チャンネル" @change="onChangeStream">
          <ElOption
            v-for="option in streamOptions(timeline)"
            :key="option.value"
            :label="option.label"
            :value="option.value"
          />
        </ElSelect>
      </div>
    </div>
    <!-- misskey:channel -->
    <div class="dote-field-row indent-1" v-if="props.timeline.channel === 'misskey:channel'">
      <div class="content">
        <Icon icon="mingcute:tv-2-line" class="nn-icon size-small" />
        <span class="label">チャンネル</span>
      </div>
      <div class="actions for-select">
        <ElSelect v-if="followedMisskeyChannels.length" v-model="channelId" size="small" @change="onChangeChannel">
          <ElOption
            v-for="channel in followedMisskeyChannels"
            :key="channel.id"
            :label="channel.name"
            :value="channel.id"
          />
        </ElSelect>
      </div>
    </div>
    <!-- misskey:antenna -->
    <div class="dote-field-row indent-1" v-if="props.timeline.channel === 'misskey:antenna'">
      <div class="content">
        <Icon icon="mingcute:tv-2-line" class="nn-icon size-small" />
        <span class="label">アンテナ</span>
      </div>
      <div class="actions for-select">
        <ElSelect v-if="myMisskeyAntennas.length" v-model="antennaId" @change="onChangeAntenna" size="small">
          <ElOption v-for="antenna in myMisskeyAntennas" :key="antenna.id" :label="antenna.name" :value="antenna.id" />
        </ElSelect>
      </div>
    </div>
    <!-- misskey:userList -->
    <div class="dote-field-row indent-1" v-if="props.timeline.channel === 'misskey:userList'">
      <div class="content">
        <Icon icon="mingcute:list-line" class="nn-icon size-small" />
        <span class="label">リスト</span>
      </div>
      <div class="actions for-select">
        <ElSelect v-if="myMisskeyUserLists.length" v-model="listId" @change="onChangeList" size="small">
          <ElOption v-for="list in myMisskeyUserLists" :key="list.id" :label="list.name" :value="list.id" />
        </ElSelect>
      </div>
    </div>
    <div
      class="dote-field-row indent-1"
      v-if="props.timeline.channel === 'misskey:search' || props.timeline.channel === 'bluesky:search'"
    >
      <div class="content">
        <Icon icon="mingcute:search-line" class="nn-icon size-small" />
        <span class="label">検索</span>
      </div>
      <div class="actions for-text-field">
        <ElInput size="small" v-model="searchQuery" @change="onChangeSearchQuery" />
      </div>
    </div>
    <div v-if="props.timeline.channel === 'bluesky:search'" class="dote-field-row indent-1">
      <div class="content">
        <Icon icon="mingcute:sort-descending-line" class="nn-icon size-small" />
        <span class="label">表示順</span>
      </div>
      <div class="actions for-select">
        <ElSelect v-model="searchSort" size="small" @change="onChangeSearchQuery(searchQuery)" aria-label="表示順">
          <ElOption label="新着" value="latest" />
          <ElOption label="上位" value="top" />
        </ElSelect>
      </div>
    </div>
    <template v-if="props.timeline.channel === 'bluesky:customFeed'">
      <div class="dote-field-row indent-1" v-if="props.timeline.options.feedUri">
        <div class="content">
          <span class="feed-name">{{ props.timeline.options.feedName ?? props.timeline.options.feedUri }}</span>
        </div>
        <div class="actions">
          <button type="button" class="nn-button size-small" @click="editingFeed = !editingFeed">
            {{ editingFeed ? "閉じる" : "フィードを変更" }}
          </button>
        </div>
      </div>
      <BlueskyFeedPicker
        v-if="editingFeed || !props.timeline.options.feedUri"
        :key="props.timeline.userId"
        :user-id="props.timeline.userId"
        :save="applyBlueskyFeed"
        action-label="適用"
      />
    </template>
    <!-- misskey:hashtag -->
    <div class="dote-field-row indent-1" v-if="props.timeline.channel === 'misskey:hashtag'">
      <div class="content">
        <Icon icon="mingcute:list-line" class="nn-icon size-small" />
        <span class="label">ハッシュタグ</span>
      </div>
      <div class="actions for-text-field">
        <ElInput size="small" placeholder="#" v-model="tag" @change="onChangeHashtag" />
      </div>
    </div>
    <!-- mastodon:list -->
    <div class="dote-field-row indent-1" v-if="props.timeline.channel === 'mastodon:list'">
      <div class="content">
        <Icon icon="mingcute:list-line" class="nn-icon size-small" />
        <span class="label">リスト</span>
      </div>
      <div class="actions for-select">
        <ElSelect v-if="myMastodonList.length" v-model="listId" @change="onChangeList" size="small">
          <ElOption v-for="list in myMastodonList" :key="list.id" :label="list.title" :value="list.id" />
        </ElSelect>
      </div>
    </div>
    <!-- mastdon:hashtag -->
    <div class="dote-field-row indent-1" v-if="props.timeline.channel === 'mastodon:hashtag'">
      <div class="content">
        <Icon icon="mingcute:list-line" class="nn-icon size-small" />
        <span class="label">ハッシュタグ</span>
      </div>
      <div class="actions for-text-field">
        <ElInput size="small" placeholder="#" v-model="tag" @change="onChangeHashtag" />
      </div>
    </div>
    <p v-if="missingSetting" role="status">{{ missingSetting }}</p>
  </div>
</template>

<style lang="scss" scoped>
.accounts-container {
  display: flex;
  flex-direction: column;
  width: 100%;
  padding: 8px 0;
  border: 1px solid var(--dote-color-white-t1);
  border-radius: 8px;
}
.content {
  display: inline-flex;
  align-items: center;
  color: var(--color-text-body);
  font-size: var(--font-size-14);

  & > * {
    flex: 0 0 auto;
  }

  .nn-icon + .label {
    margin-left: 4px;
  }
}

.actions.for-select,
.actions.for-text-field {
  width: 200px;
}
.feed-name {
  overflow-wrap: anywhere;
}
.action {
  > svg {
    width: 16px;
    height: 16px;
  }

  &:hover:not(:disabled) {
    background: var(--dote-color-ink-t2);
  }

  &:disabled {
    cursor: not-allowed;
    opacity: 0.4;
  }
}
</style>
