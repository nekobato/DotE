import { computed, nextTick, provide, shallowRef, type Ref } from "vue";
import { openPostThreadKey, type ThreadTarget } from "@/types/post-thread";
import {
  openBlueskyAuthorKey,
  openBlueskyProfileKey,
  type BlueskyDiscoveryDestination,
} from "@/types/bluesky-discovery";
import type { MastodonDiscoveryDestination } from "@/types/mastodon-discovery";

export type TimelineDestination =
  { kind: "thread"; target: ThreadTarget } | BlueskyDiscoveryDestination | MastodonDiscoveryDestination;

type ScrollPosition = {
  container: HTMLElement;
  top: number;
  anchor?: { target: string | HTMLElement; offset: number };
};

type ViewFrame = {
  key: number;
  destination: TimelineDestination;
  backLabel: string;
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

const viewTitle: Record<TimelineDestination["kind"], string> = {
  thread: "会話",
  author: "投稿者フィード",
  blueskyProfile: "プロフィール",
  search: "投稿検索",
  addFeed: "フィードを追加",
  mastodonSearch: "Mastodon検索",
  mastodonProfile: "プロフィール",
};

/** Detect repeated activation of the view already at the top of the navigation stack. */
const sameDestination = (a: TimelineDestination, b: TimelineDestination) => {
  if (a.kind === "thread" && b.kind === "thread") return a.target.id === b.target.id;
  if (a.kind === "author" && b.kind === "author") return a.author.did === b.author.did;
  if (a.kind === "blueskyProfile" && b.kind === "blueskyProfile") return a.actor.did === b.actor.did;
  if (a.kind === "mastodonProfile" && b.kind === "mastodonProfile") return a.account.id === b.account.id;
  return a.kind === b.kind;
};

export const useTimelineNavigation = (
  timelineContainer: Ref<HTMLDivElement | null>,
  isNotifications: () => boolean,
  canOpen: (destination: TimelineDestination) => boolean,
) => {
  const frames = shallowRef<ViewFrame[]>([]);
  const currentView = computed(() => frames.value[frames.value.length - 1]);
  let nextKey = 0;

  const open = (destination: TimelineDestination, trigger: HTMLElement | null) => {
    const parent = currentView.value;
    if (!canOpen(destination) || (parent && sameDestination(parent.destination, destination))) return;
    const container = parent ? trigger?.closest<HTMLElement>("[data-view-scroll]") : timelineContainer.value;
    const frame: ViewFrame = {
      key: nextKey++,
      destination,
      backLabel: parent ? viewTitle[parent.destination.kind] : isNotifications() ? "通知" : "タイムライン",
      trigger,
      scroll: container ? captureScroll(container, parent ? trigger : null) : undefined,
    };
    frames.value = [...frames.value, frame];
  };

  provide(openPostThreadKey, (target, trigger) => {
    if (target.id) open({ kind: "thread", target }, trigger);
  });
  provide(openBlueskyAuthorKey, (author, trigger) => open({ kind: "author", author }, trigger));
  provide(openBlueskyProfileKey, (actor, trigger) => {
    if (actor.did) open({ kind: "blueskyProfile", actor }, trigger);
  });

  const back = async () => {
    const frame = currentView.value;
    if (!frame) return;
    frames.value = frames.value.slice(0, -1);
    const parent = currentView.value;
    await nextTick();
    if (currentView.value !== parent) return;
    restoreScroll(frame.scroll);
    const fallback = parent
      ? frame.scroll?.container.parentElement?.querySelector<HTMLButtonElement>("[data-view-back]")
      : timelineContainer.value;
    const focus = frame.trigger?.isConnected ? frame.trigger : fallback;
    focus?.focus({ preventScroll: true });
  };

  const close = async (restoreTimeline = false) => {
    const origin = frames.value[0]?.scroll;
    frames.value = [];
    if (!restoreTimeline || !origin) return;
    await nextTick();
    if (!currentView.value) restoreScroll(origin);
  };

  return { frames, currentView, open, back, close };
};
