import { ipcInvoke } from "@/utils/ipc";
import type { MisskeyAccount } from "@shared/misskey-account";
import type { Instance, User, InstanceType } from "@shared/types/store";
import { defineStore } from "pinia";
import { useStore } from ".";
import { useInstanceStore } from "./instance";
import { useTimelineStore } from "./timeline";
import type { ApiInvokeResult } from "@shared/types/ipc";

export type NewUser = Omit<User, "id" | "instanceId"> & {
  instanceUrl: string;
  instanceType: InstanceType;
  options?: {
    [key: string]: any;
  };
};

export const useUsersStore = defineStore("users", () => {
  const store = useStore();

  let timelineStore: ReturnType<typeof useTimelineStore>;
  let instanceStore: ReturnType<typeof useInstanceStore>;

  // 初期化時に循環参照を避けるため、遅延初期化
  const getTimelineStore = () => {
    if (!timelineStore) {
      timelineStore = useTimelineStore();
    }
    return timelineStore;
  };

  const getInstanceStore = () => {
    if (!instanceStore) {
      instanceStore = useInstanceStore();
    }
    return instanceStore;
  };

  const unwrapApiResult = <T>(result: ApiInvokeResult<T>, message: string): T | undefined => {
    if (!result.ok) {
      store.$state.errors.push({
        message,
      });
      console.error(message, result.error);
      return undefined;
    }
    return result.data;
  };

  const users = store.$state.users;
  const isEmpty = store.$state.users.length === 0;

  const deleteUser = async (id: string) => {
    const timelineStore = getTimelineStore();
    await ipcInvoke("db:delete-user", { id });
    await store.initUsers();
    await timelineStore.deleteTimelineByUserId(id);
  };

  /** Resolve the server before committing all records, including the first timeline, in a single write. */
  const registerMisskey = async (account: MisskeyAccount) => {
    const instance = store.instances.find((item) => item.type === "misskey" && item.url === account.instanceUrl);
    let details: Pick<Instance, "name" | "iconUrl">;
    if (instance) {
      details = { name: instance.name, iconUrl: instance.iconUrl };
    } else {
      const result = await getInstanceStore().getMisskeyInstanceMeta(account.instanceUrl);
      if (!result.ok || !result.data?.uri) throw new Error("Misskeyのサーバー情報を取得できませんでした");
      details = { name: result.data.name ?? "", iconUrl: result.data.iconUrl ?? "" };
    }
    const id = await ipcInvoke("db:register-misskey", { ...account, instance: details });
    if (!id) throw new Error("Misskeyのアカウントを保存できませんでした");
  };

  const createUser = async (newUser: NewUser) => {
    const instanceStore = getInstanceStore();
    const timelineStore = getTimelineStore();

    let instance: Instance | undefined = instanceStore.findInstance(newUser.instanceUrl);
    // Instanceが無ければ作成
    if (!instance) {
      instance = await instanceStore.createInstance(newUser.instanceUrl, newUser.instanceType);
    }

    if (!instance) {
      store.$state.errors.push({
        message: `${newUser.instanceUrl}のデータを作るのに失敗しちゃった`,
      });
      return;
    }

    // User作成
    const created = await ipcInvoke("db:upsert-user", {
      name: newUser.name,
      avatarUrl: newUser.avatarUrl || "",
      token: newUser.token,
      instanceId: instance.id,
      ...(newUser.blueskySession && { blueskySession: newUser.blueskySession }),
    });

    await store.initUsers();
    await store.initInstances();

    // Other accounts may already exist without a timeline.
    if (store.timelines.length === 0) {
      await timelineStore.createHomeTimeline(created.id);
    }

    await store.initTimelines();
  };

  const checkAndUpdateUser = async (user: User) => {
    const instanceStore = getInstanceStore();

    const instance = instanceStore.findInstanceByUserId(user.id);
    if (!instance) {
      store.$state.errors.push({
        message: `${user.name}のインスタンスが見つかりませんでした`,
      });
      return;
    }

    if (instance.type === "misskey") {
      return store.refreshMisskeyProfile(user);
    } else if (instance.type === "mastodon") {
      const result = await ipcInvoke("api", {
        method: "mastodon:getAccount",
        instanceUrl: instance.url,
        token: user.token,
      });
      const data = unwrapApiResult(result, `${user.name}の認証失敗`);

      if (data) {
        await ipcInvoke("db:upsert-user", {
          id: user.id,
          name: (data as any).username,
          avatarUrl: (data as any).avatar,
        });
      }
    }
    await store.initUsers();
  };

  const checkAndUpdateUsers = async () => {
    const users = store.$state.users;
    for (const user of users) {
      await checkAndUpdateUser(user);
    }
  };

  const findUser = (userId: string) => {
    const user = store.$state.users.find((user) => user.id === userId);
    return user;
  };

  const findInstance = (instanceId?: string) => {
    const instance = store.$state.instances.find((instance) => {
      return instance.id === instanceId;
    });
    return instance;
  };

  return { users, isEmpty, deleteUser, createUser, registerMisskey, checkAndUpdateUsers, findUser, findInstance };
});
