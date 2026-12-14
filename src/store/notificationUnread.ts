import { useStore } from "@/store";
import { ipcInvoke } from "@/utils/ipc";
import type { InstanceType } from "@shared/types/store";
import { defineStore } from "pinia";
import { computed, shallowReactive, watch } from "vue";

type NotificationAccount = {
  type: InstanceType;
  instanceUrl: string;
  credential: string;
};

/**
 * Keep account-wide unread counts independently of a timeline's loaded notifications.
 */
export const useNotificationUnreadStore = defineStore("notificationUnread", () => {
  const store = useStore();
  const counts = shallowReactive(new Map<string, { account: NotificationAccount; count: number }>());
  const pending = new Map<string, { account: NotificationAccount; task: Promise<void> }>();

  const accounts = computed<Map<string, NotificationAccount>>((previous) => {
    const timelineUserIds = new Set(store.timelines.map(({ userId }) => userId));
    const accounts = new Map<string, NotificationAccount>();
    for (const user of store.users) {
      if (!timelineUserIds.has(user.id)) continue;
      const instance = store.instances.find(({ id }) => id === user.instanceId);
      if (!instance) continue;
      const credential = instance.type === "bluesky" ? user.blueskySession?.did : user.token;
      if (!credential) continue;

      const existing = previous?.get(user.id);
      // Keep the request identity when only the selected timeline or its contents change.
      const account =
        existing?.type === instance.type && existing.instanceUrl === instance.url && existing.credential === credential
          ? existing
          : { type: instance.type, instanceUrl: instance.url, credential };
      accounts.set(user.id, account);
    }
    return accounts;
  });

  watch(accounts, (current) => {
    for (const [userId, entry] of counts) {
      if (current.get(userId) !== entry.account) counts.delete(userId);
    }
  });

  const accountIds = computed(() => Array.from(accounts.value.keys()));

  /** Get the latest confirmed count for the current credentials, if one exists. */
  const getUnreadCount = (userId?: string) => {
    if (!userId) return undefined;
    const entry = counts.get(userId);
    return entry && entry.account === accounts.value.get(userId) ? entry.count : undefined;
  };

  const hasUnread = computed(() => accountIds.value.some((id) => (getUnreadCount(id) ?? 0) > 0));

  /** Fetch one account's count, ignoring results superseded by a read or account change. */
  const refreshAccount = async (userId: string, afterRead = false) => {
    const account = accounts.value.get(userId);
    if (!account) return;
    const current = pending.get(userId);
    if (!afterRead && current?.account === account) return current.task;

    const authentication =
      account.type === "bluesky"
        ? { did: account.credential }
        : { instanceUrl: account.instanceUrl, token: account.credential };
    const task = ipcInvoke("api", { method: `${account.type}:getNotificationUnreadCount`, ...authentication })
      .then((result) => {
        if (pending.get(userId)?.task !== task || accounts.value.get(userId) !== account || !result.ok) return;
        const count: unknown = result.data;
        if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) {
          counts.set(userId, { account, count });
        }
      })
      .catch(() => {
        // Keep the last confirmed count when a request fails.
      })
      .finally(() => {
        if (pending.get(userId)?.task === task) pending.delete(userId);
      });
    pending.set(userId, { account, task });
    return task;
  };

  /** Refresh each account once, including accounts whose timeline is unselected. */
  const refresh = async () => {
    await Promise.all(accountIds.value.map((userId) => refreshAccount(userId)));
  };

  /** Request a fresh count after a successful server-side read for a monitored account. */
  const refreshAfterRead = (userId: string) => {
    if (counts.has(userId) || pending.has(userId)) void refreshAccount(userId, true);
  };

  return { accountIds, getUnreadCount, hasUnread, refresh, refreshAfterRead };
});
