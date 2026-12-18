<script setup lang="ts">
import { useStore } from "@/store";
import { useTimelineStore } from "@/store/timeline";
import TimelineForm from "./TimelineForm.vue";
import type { ChannelName, InstanceType, Timeline } from "@shared/types/store";
import { Icon } from "@iconify/vue";
import { resolvePlatformIconUrl } from "@/utils/platformIcon";
import { computed, ref } from "vue";
import { useUsersStore } from "@/store/users";
import { useInstanceStore } from "@/store/instance";
import ChannelIcon from "@/components/ChannelIcon.vue";

const appLogoImagePathMap: Record<InstanceType, string> = {
  misskey: resolvePlatformIconUrl("misskey"),
  mastodon: resolvePlatformIconUrl("mastodon"),
  bluesky: resolvePlatformIconUrl("bluesky"),
};

const store = useStore();
const timelineStore = useTimelineStore();
const usersStore = useUsersStore();
const instanceStore = useInstanceStore();
const deleteConfirmingTimelineId = ref<string | null>(null);
const saving = ref(false);
const saveError = ref<{ id?: string; message: string }>();
const accountId = ref(timelineStore.currentUser?.id ?? (store.users.length === 1 ? store.users[0].id : ""));
const accounts = computed(() =>
  store.users.map((user) => {
    const instance = instanceStore.findInstanceByUserId(user.id);
    return {
      id: user.id,
      label: instance ? user.name + "@" + instance.url.replace(/^https?:\/\//, "") : user.name,
      disabled: !instance,
    };
  }),
);

const timelineItems = computed(() => {
  return store.timelines.map((timeline) => {
    const instance = instanceStore.findInstanceByUserId(timeline.userId);

    return {
      timeline,
      images: {
        app: instance ? appLogoImagePathMap[instance.type] : "",
        instance: instance?.iconUrl,
        account: usersStore.findUser(timeline.userId)?.avatarUrl,
        channel: timeline.channel as ChannelName,
      },
    };
  });
});

/** Report an edit failure in the settings window where the action was taken. */
const onUpdateTimeline = async (timeline: Timeline) => {
  saveError.value = undefined;
  try {
    await timelineStore.updateTimeline(timeline);
  } catch {
    saveError.value = { id: timeline.id, message: "変更を保存できませんでした。もう一度設定してください" };
  }
};

const canDeleteTimeline = computed(() => store.timelines.length > 1);

const isDeleteConfirming = (timelineId: string) => deleteConfirmingTimelineId.value === timelineId;

const startDeleteTimeline = (timelineId: string) => {
  if (!canDeleteTimeline.value) return;
  deleteConfirmingTimelineId.value = timelineId;
};

const cancelDeleteTimeline = () => {
  deleteConfirmingTimelineId.value = null;
};

/** Prevent a second click from duplicating a pending change. */
const saveChange = async (action: () => Promise<unknown>, message: string, id?: string) => {
  if (saving.value) return;
  saving.value = true;
  saveError.value = undefined;
  try {
    await action();
  } catch {
    saveError.value = { id, message };
  } finally {
    saving.value = false;
  }
};

/** Let the user choose an owner even if the current selection is missing. */
const addTimeline = () =>
  saveChange(
    () => timelineStore.createHomeTimeline(accountId.value),
    "タイムラインを追加できませんでした。アカウントを確認して、もう一度追加してください",
  );

/** Repair a missing or ambiguous selection without deleting any settings. */
const selectTimeline = (index: number) =>
  saveChange(
    () => timelineStore.changeActiveTimeline(index),
    "選択を保存できませんでした。もう一度選択してください",
    store.timelines[index]?.id,
  );

/** Keep the confirmation open when deletion fails. */
const onDeleteTimeline = (timeline: Timeline) =>
  saveChange(
    async () => {
      await timelineStore.deleteTimeline(timeline.id);
      deleteConfirmingTimelineId.value = null;
    },
    "タイムラインを削除できませんでした。もう一度お試しください",
    timeline.id,
  );
</script>

<template>
  <div class="account-settings dote-post-list" v-if="store.$state.users.length">
    <ElDivider class="divider" />
    <h2 class="dote-field-group-title">タイムライン</h2>
    <p v-if="!timelineItems.length" class="guidance">アカウントを選んでホームを追加してください</p>
    <p v-else-if="!timelineStore.current" class="guidance">表示するタイムラインを1つ選んでください</p>
    <div class="timeline-list">
      <div v-for="(timelineItem, index) in timelineItems" :key="timelineItem.timeline.id">
        <div class="timeline-item">
          <div class="timeline-summary">
            <div class="timeline-images" :class="{ current: timelineStore.current?.id === timelineItem.timeline.id }">
              <img class="image app" v-if="timelineItem.images.app" :src="timelineItem.images.app" alt="app" />
              <img
                class="image instance"
                v-if="timelineItem.images.instance"
                :src="timelineItem.images.instance"
                alt="instance"
              />
              <img
                class="image user"
                v-if="timelineItem.images.account"
                :src="timelineItem.images.account"
                alt="account"
              />
              <ChannelIcon v-if="timelineItem.images.channel" :channel="timelineItem.images.channel" />
            </div>
            <div class="timeline-delete-actions">
              <button
                class="nn-button size-small type-warning summary-action"
                :disabled="!canDeleteTimeline"
                @click="startDeleteTimeline(timelineItem.timeline.id)"
                v-if="!isDeleteConfirming(timelineItem.timeline.id)"
                title="削除"
              >
                <Icon icon="ion:trash" class="nn-icon" />
              </button>
              <button
                class="nn-button size-small summary-action"
                @click="cancelDeleteTimeline"
                v-if="isDeleteConfirming(timelineItem.timeline.id)"
                title="キャンセル"
              >
                <Icon icon="ion:close" class="nn-icon" />
              </button>
              <button
                class="nn-button size-small type-warning summary-action"
                @click="onDeleteTimeline(timelineItem.timeline)"
                v-if="isDeleteConfirming(timelineItem.timeline.id)"
                title="削除を確定"
              >
                <Icon icon="ion:checkmark-done" class="nn-icon" />
              </button>
            </div>
          </div>
          <div class="delete-confirmation" v-if="isDeleteConfirming(timelineItem.timeline.id)">
            確認：このタイムラインを削除しますか？
          </div>
          <TimelineForm :timeline="timelineItem.timeline" @updateTimeline="onUpdateTimeline" />
          <button
            v-if="!timelineStore.isTimelineAvailable && timelineStore.current?.id !== timelineItem.timeline.id"
            type="button"
            class="nn-button size-small select-timeline"
            :disabled="saving"
            @click="selectTimeline(index)"
          >
            このタイムラインを表示
          </button>
          <p v-if="saveError?.id === timelineItem.timeline.id" class="guidance" role="alert">{{ saveError.message }}</p>
        </div>
      </div>
    </div>
    <div class="add-row">
      <select v-model="accountId" class="nn-select" aria-label="追加先のアカウント" :disabled="saving">
        <option disabled value="">アカウントを選択</option>
        <option v-for="account in accounts" :key="account.id" :value="account.id" :disabled="account.disabled">
          {{ account.label }}
        </option>
      </select>
      <button
        class="nn-button size-small add-button"
        type="button"
        aria-label="タイムラインを追加"
        :disabled="saving || !accounts.some((account) => account.id === accountId && !account.disabled)"
        @click="addTimeline"
      >
        ホームを追加
      </button>
    </div>
    <p v-if="saveError && !saveError.id" class="guidance" role="alert">{{ saveError.message }}</p>
  </div>
</template>

<style lang="scss" scoped>
.account-settings {
  width: 100%;
}
.timeline-list {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 0 16px;
}
.timeline-item {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--dote-color-white-t1);
  border-radius: 8px;

  :deep(.accounts-container) {
    border: none;
    border-radius: 0;
  }
}
.timeline-summary {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 8px 0;
  border-bottom: 1px solid var(--dote-color-white-t1);
}
.timeline-delete-actions {
  position: absolute;
  right: 8px;
  display: inline-flex;
  gap: 4px;
  align-items: center;
}
.summary-action {
  padding: 0 8px;

  > svg {
    width: 16px;
    height: 16px;
  }

  &.type-warning .nn-icon {
    color: currentColor;
    fill: currentColor;
  }
}
.delete-confirmation {
  padding: 8px 16px 0 32px;
  color: var(--color-text-body);
  font-size: var(--font-size-14);
}
.timeline-images {
  display: inline-flex;
  flex: 0 0 160px;
  gap: 12px;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 160px;
  min-width: 160px;
  height: 24px;
  overflow: hidden;
  background: var(--dote-color-white-t2);
  border: 1px solid transparent;
  border-radius: 4px;

  &.current {
    box-shadow: 0 0 0 2px var(--dote-color-white-t4);
  }

  .image {
    flex: 0 0 24px;
    width: 24px;
    height: 24px;
    object-fit: cover;

    &.instance,
    &.user {
      flex-basis: 20px;
      width: 20px;
      height: 20px;
      border-radius: 2px;
    }
  }
}
.guidance,
.select-timeline {
  margin: 0 16px 12px;
}
.guidance,
.add-row select {
  font-size: var(--font-size-14);
}
.guidance[role="alert"] {
  padding: 8px 12px;
  border-left: 4px solid currentColor;
}
.add-row {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 16px;

  select {
    flex: 1;
    min-width: 0;
  }
  .add-button {
    flex: none;
    padding: 0 12px;
  }
}
</style>
