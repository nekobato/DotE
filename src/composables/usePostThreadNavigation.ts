import { computed, nextTick, provide, shallowRef, type Ref } from "vue";
import { openPostThreadKey, type OpenPostThread, type ThreadTarget } from "@/types/post-thread";

type ScrollPosition = {
  container: HTMLElement;
  top: number;
  anchor?: { target: string | HTMLElement; offset: number };
};

type ThreadFrame = {
  key: number;
  target: ThreadTarget;
  backLabel: "タイムライン" | "通知" | "会話";
  trigger: HTMLElement | null;
  scroll?: ScrollPosition;
};

const getRows = (container: HTMLElement) =>
  container.querySelectorAll<HTMLElement>("[data-post-id], [data-notification-id]");
const rowId = (row: HTMLElement) => row.dataset.postId ?? row.dataset.notificationId;

const captureScroll = (container: HTMLElement, quoteTrigger: HTMLElement | null): ScrollPosition => {
  const position = { container, top: container.scrollTop };
  const viewportTop = container.getBoundingClientRect().top;
  if (quoteTrigger) {
    return {
      ...position,
      anchor: { target: quoteTrigger, offset: quoteTrigger.getBoundingClientRect().top - viewportTop },
    };
  }

  const row = Array.from(getRows(container)).find((item) => item.getBoundingClientRect().bottom > viewportTop);
  const id = row && rowId(row);
  return row && id
    ? { ...position, anchor: { target: id, offset: row.getBoundingClientRect().top - viewportTop } }
    : position;
};

const restoreScroll = (position?: ScrollPosition) => {
  if (!position?.container.isConnected) return;
  const { container, anchor } = position;
  let top = position.top;
  if (anchor) {
    const { target, offset } = anchor;
    const element =
      typeof target === "string" ? Array.from(getRows(container)).find((row) => rowId(row) === target) : target;
    if (element && container.contains(element)) {
      top = container.scrollTop + element.getBoundingClientRect().top - container.getBoundingClientRect().top - offset;
    }
  }
  container.scrollTo({ top, behavior: "instant" });
};

export const usePostThreadNavigation = (
  timelineContainer: Ref<HTMLDivElement | null>,
  isNotifications: () => boolean,
  canOpen: (target: ThreadTarget) => boolean,
) => {
  const threadFrames = shallowRef<ThreadFrame[]>([]);
  const currentThread = computed(() => threadFrames.value[threadFrames.value.length - 1]);
  let nextKey = 0;

  const open: OpenPostThread = (target, trigger) => {
    if (!target.id || !canOpen(target) || currentThread.value?.target.id === target.id) return;
    const parent = currentThread.value;
    const container = parent ? trigger?.closest<HTMLElement>("[data-thread-scroll]") : timelineContainer.value;
    const frame: ThreadFrame = {
      key: nextKey++,
      target,
      backLabel: parent ? "会話" : isNotifications() ? "通知" : "タイムライン",
      trigger,
      scroll: container ? captureScroll(container, parent ? trigger : null) : undefined,
    };
    threadFrames.value = [...threadFrames.value, frame];
  };
  provide(openPostThreadKey, open);

  const backFromThread = async () => {
    const frame = currentThread.value;
    if (!frame) return;
    threadFrames.value = threadFrames.value.slice(0, -1);
    const parent = currentThread.value;
    await nextTick();
    if (currentThread.value !== parent) return;
    restoreScroll(frame.scroll);
    const fallback = parent
      ? frame.scroll?.container.parentElement?.querySelector<HTMLButtonElement>("[data-thread-back]")
      : timelineContainer.value;
    const focus = frame.trigger?.isConnected ? frame.trigger : fallback;
    focus?.focus({ preventScroll: true });
  };

  const closeThreads = async (restoreTimeline = false) => {
    const origin = threadFrames.value[0]?.scroll;
    threadFrames.value = [];
    if (!restoreTimeline || !origin) return;
    await nextTick();
    if (!currentThread.value) restoreScroll(origin);
  };

  return { threadFrames, currentThread, backFromThread, closeThreads };
};
