/**
 * Connect the real MiAuth form, parent and Pinia actions with controlled IPC responses.
 * @module
 */
import { createPinia, setActivePinia } from "pinia";
import { createRenderer, ssrContextKey, type App, type Component } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MisskeyAccount } from "@shared/misskey-account";
import AddAccountMisskey from "./AddAccountMisskey.vue";
import AccountSettings from "./AccountSettings.vue";

const { invoke, send } = vi.hoisted(() => ({ invoke: vi.fn(), send: vi.fn() }));
vi.mock("@/utils/ipc", () => ({ ipcInvoke: invoke, ipcSend: send }));
vi.mock("./AddAccountBluesky.vue", () => ({ default: {} }));
vi.mock("./AddAccountMastodon.vue", () => ({ default: {} }));
vi.mock("../InstanceIcon.vue", () => ({ default: {} }));
vi.mock("element-plus", () => ({ ElInput: {}, ElAvatar: {}, ElRadioButton: {}, ElRadioGroup: {} }));
vi.mock("@iconify/vue", () => ({ Icon: {} }));

const apps: App[] = [];
const host = createRenderer({
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  setElementText() {},
  setText() {},
  patchProp() {},
  insert() {},
  remove() {},
  parentNode: () => null,
  nextSibling: () => null,
});

/** Run setup and lifecycle hooks without rendering the unrelated settings controls. */
function mount<T>(component: Component, props = {}) {
  const app = host.createApp({ ...component, render: () => null }, props);
  app.provide(ssrContextKey, { modules: new Set() });
  apps.push(app);
  return (app.mount({}).$ as unknown as { setupState: T }).setupState;
}

/** Open a fresh authorization session for each scenario. */
function start() {
  const parent = mount<{
    saveMisskeyAccount: (account: MisskeyAccount) => Promise<void>;
    pendingMisskey?: MisskeyAccount;
    saving: boolean;
    saveError: string;
  }>(AccountSettings);
  const form = mount<{
    instanceUrl: string;
    sessionId: string;
    error: string;
    checkMiAuth: () => Promise<void>;
    openMisskeyAuthLink: () => void;
  }>(AddAccountMisskey, { onComplete: parent.saveMisskeyAccount });
  form.instanceUrl = "example.test/";
  form.openMisskeyAuthLink();
  return { parent, form };
}

const profile = { id: "remote", username: "alice", name: null, avatarUrl: "" };
const approved = { ok: true, data: { ok: true, user: profile, token: "fixture" } };
const meta = { ok: true, data: { uri: "https://example.test", name: "Example" } };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { ipc: { send } });
  setActivePinia(createPinia());
  invoke.mockReset();
  send.mockReset();
});
afterEach(() => {
  apps.splice(0).forEach((app) => app.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps the same session through incomplete authorization, transport failure and approval", async () => {
  const { form } = start();
  const sessionId = form.sessionId;
  invoke
    .mockResolvedValueOnce({ ok: true, data: { ok: false } })
    .mockResolvedValueOnce({ ok: false, error: { type: "network" } })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(approved)
    .mockResolvedValueOnce(meta)
    .mockResolvedValueOnce("local");
  await form.checkMiAuth();
  expect(form.error).toContain("未完了");
  await form.checkMiAuth();
  expect(form.error).toContain("通信");
  await form.checkMiAuth();
  expect(form.error).toContain("通信");
  expect(send).not.toHaveBeenCalledWith("main:reload");
  await form.checkMiAuth();
  await vi.advanceTimersByTimeAsync(0);
  expect(invoke.mock.calls.slice(0, 4).every(([, data]) => data.sessionId === sessionId)).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith(
    "db:register-misskey",
    expect.objectContaining({
      name: "alice",
      instanceUrl: "https://example.test",
      misskey: { id: "remote", username: "alice", name: null },
    }),
  );
  expect(send).toHaveBeenLastCalledWith("main:reload");
});

it("ignores approval that arrives after the user leaves the Misskey form", async () => {
  const { form, parent } = start();
  invoke.mockResolvedValueOnce(approved);
  const confirmation = form.checkMiAuth();
  apps.pop()!.unmount();
  await confirmation;
  expect(parent.pendingMisskey).toBeUndefined();
  expect(invoke).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalledWith("main:reload");
});

it.each([
  null,
  {},
  { ok: true, token: "fixture" },
  { ok: true, user: profile, token: " " },
  { ok: true, user: { ...profile, id: undefined }, token: "fixture" },
  { ok: true, user: { ...profile, username: "" }, token: "fixture" },
])("rejects malformed authorization %# without creating a user", async (data) => {
  const { form } = start();
  invoke.mockResolvedValueOnce({ ok: true, data });
  await form.checkMiAuth();
  expect(form.error).toContain("認証情報");
  expect(invoke).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalledWith("main:reload");
});

it("waits for metadata and the entire write before reloading once, including under double clicks", async () => {
  const { form, parent } = start();
  let resolveMeta!: (data: unknown) => void;
  let resolveSave!: (id: string) => void;
  invoke
    .mockResolvedValueOnce(approved)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveMeta = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise<string>((resolve) => {
        resolveSave = resolve;
      }),
    );
  await Promise.all([form.checkMiAuth(), form.checkMiAuth()]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(parent.saving).toBe(true);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalledWith("main:reload");
  resolveMeta(meta);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(send).not.toHaveBeenCalledWith("main:reload");
  resolveSave("local");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(send.mock.calls.filter(([event]) => event === "main:reload")).toHaveLength(1);
});

it("retries metadata and storage failures without consuming the same MiAuth session twice", async () => {
  const { form, parent } = start();
  invoke
    .mockResolvedValueOnce(approved)
    .mockResolvedValueOnce({ ok: false, error: { type: "network" } })
    .mockResolvedValueOnce(meta)
    .mockRejectedValueOnce(new Error("storage failure"))
    .mockResolvedValueOnce(meta)
    .mockResolvedValueOnce("local");
  await form.checkMiAuth();
  await vi.advanceTimersByTimeAsync(500);
  expect(parent.saveError).toContain("再試行");
  await parent.saveMisskeyAccount(parent.pendingMisskey!);
  expect(parent.saveError).toContain("再試行");
  expect(send).not.toHaveBeenCalledWith("main:reload");
  await parent.saveMisskeyAccount(parent.pendingMisskey!);
  expect(parent.pendingMisskey).toBeUndefined();
  expect(invoke.mock.calls.filter(([, data]) => data.method === "misskey:checkMiAuth")).toHaveLength(1);
  expect(send).toHaveBeenLastCalledWith("main:reload");
});
