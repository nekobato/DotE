import type { BlueskyNotification } from "@/types/bluesky";
import type { MastodonNotification } from "@/types/mastodon";
import { resolveBlueskyNotificationId } from "@/utils/bluesky";
import type { MisskeyEntities } from "@shared/types/misskey";
import type { ChannelName } from "@shared/types/store";

export type DotENotification = MisskeyEntities.Notification | MastodonNotification | BlueskyNotification;

export type NotificationReadMarker = {
  id: string;
  at: string;
};

const notificationChannels = new Set<ChannelName>([
  "misskey:notifications",
  "mastodon:notifications",
  "bluesky:notifications",
]);

/**
 * Check whether a channel displays account notifications.
 */
export const isNotificationChannel = (channel?: ChannelName): boolean => {
  return Boolean(channel && notificationChannels.has(channel));
};

/**
 * Check whether the notification carries Bluesky's native read state.
 */
export const isBlueskyNotification = (notification: DotENotification): notification is BlueskyNotification => {
  return "indexedAt" in notification && "isRead" in notification;
};

/**
 * Resolve a stable notification id across supported platforms.
 */
export const resolveNotificationId = (notification: DotENotification): string => {
  if (isBlueskyNotification(notification)) return resolveBlueskyNotificationId(notification);
  if ("id" in notification && notification.id) return notification.id;
  return "";
};

/**
 * Resolve a notification creation timestamp across supported platforms.
 */
export const resolveNotificationCreatedAt = (notification: DotENotification): string => {
  if ("createdAt" in notification && typeof notification.createdAt === "string") return notification.createdAt;
  if ("created_at" in notification && typeof notification.created_at === "string") return notification.created_at;
  if ("indexedAt" in notification && typeof notification.indexedAt === "string") return notification.indexedAt;
  return "";
};

/**
 * Resolve the marker represented by the newest notification in a descending notification list.
 */
export const resolveLatestNotificationMarker = (notifications: DotENotification[]): NotificationReadMarker | null => {
  const latest = notifications[0];
  if (!latest) return null;
  const id = resolveNotificationId(latest);
  if (!id) return null;
  return {
    id,
    at: resolveNotificationCreatedAt(latest) || new Date().toISOString(),
  };
};

/** Compare Mastodon's decimal IDs without losing precision. */
export const compareMastodonNotificationIds = (a?: string, b?: string): number | null => {
  if (!a || !b || !/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
  const first = BigInt(a);
  const second = BigInt(b);
  return first > second ? 1 : first < second ? -1 : 0;
};

/**
 * Check whether one notification is newer than the saved read marker.
 */
export const isUnreadNotification = ({
  notification,
  markerId,
  markerAt,
  serverMarkerId,
}: {
  notification: DotENotification;
  markerId?: string;
  markerAt?: string;
  serverMarkerId?: string;
}): boolean => {
  // Either client can advance the read position before the other one catches up.
  if (isBlueskyNotification(notification) && notification.isRead) return false;

  const notificationId = resolveNotificationId(notification);
  if ("created_at" in notification) {
    const markerOrder = compareMastodonNotificationIds(markerId, serverMarkerId);
    const readId = serverMarkerId && (markerOrder === null || markerOrder < 0) ? serverMarkerId : markerId;
    const order = compareMastodonNotificationIds(notificationId, readId);
    if (order !== null) return order > 0;
  }
  if (markerId && notificationId === markerId) return false;

  const notificationTime = Date.parse(resolveNotificationCreatedAt(notification));
  const markerTime = markerAt ? Date.parse(markerAt) : Number.NaN;
  if (Number.isFinite(notificationTime) && Number.isFinite(markerTime)) {
    return notificationTime > markerTime;
  }

  return isBlueskyNotification(notification) || !markerId;
};

type NotificationList = {
  notifications: DotENotification[];
  markerId?: string;
  markerAt?: string;
  serverMarkerId?: string;
};

/** Use the same read position for row highlighting and the unread badge, including legacy ID-only markers. */
export const unreadNotifications = ({ notifications, markerId, markerAt, serverMarkerId }: NotificationList) => {
  if (markerId && !markerAt && !serverMarkerId) {
    const index = notifications.findIndex((item) => resolveNotificationId(item) === markerId);
    if (
      index >= 0 &&
      (!("created_at" in notifications[index]) || compareMastodonNotificationIds(markerId, markerId) === null)
    ) {
      return notifications.slice(0, index).filter((notification) => isUnreadNotification({ notification }));
    }
  }

  return notifications.filter((notification) =>
    isUnreadNotification({ notification, markerId, markerAt, serverMarkerId }),
  );
};

/** Count unread entries in the loaded notification list. */
export const countUnreadNotifications = (list: NotificationList): number => unreadNotifications(list).length;
