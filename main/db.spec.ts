import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NodeSavedSession } from "@atproto/oauth-client-node";
import type { User } from "../shared/types/store";
import type { StoreSchema } from "./db";

const { context } = vi.hoisted(() => ({ context: { directory: "" } }));

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
    decryptStringAsync: vi.fn(async (value: Buffer) => ({ result: value.toString(), shouldReEncrypt: false })),
  },
}));
vi.mock("electron-store", async () => {
  const { default: RealStore } = await vi.importActual<typeof import("electron-store")>("electron-store");
  return {
    default: class extends RealStore<StoreSchema> {
      constructor(options: ConstructorParameters<typeof RealStore<StoreSchema>>[0]) {
        super({ ...options, cwd: context.directory, projectVersion: "0.0.23" });
      }
    },
  };
});

beforeAll(() => {
  context.directory = mkdtempSync(join(tmpdir(), "dote-store-compat-"));
});
afterAll(() => rmSync(context.directory, { recursive: true, force: true }));

describe("instance persistence with the installed electron-store", () => {
  it("persists every instance kind without optional icons and reopens without clearing other data", async () => {
    const db = await import("./db");
    db.store.set("settings", { ...db.storeDefaults.settings, opacity: 42 });
    db.store.set("users", [
      { id: "fixture-user", instanceId: "fixture-instance", name: "Fixture", token: "fixture-token", avatarUrl: "" },
    ]);

    for (const type of ["misskey", "mastodon", "bluesky"] as const) {
      const created = db.upsertInstance({ type, name: type, url: `https://${type}.example` });
      expect(created.iconUrl).toBe("");
      const updated = db.upsertInstance({ id: created.id, type, name: `${type} updated`, url: created.url });
      expect(updated.iconUrl).toBe("");
    }

    const persisted = JSON.parse(readFileSync(db.store.path, "utf8"));
    expect(persisted.instances).toHaveLength(3);
    expect(persisted.instances.every((instance: { iconUrl: string }) => instance.iconUrl === "")).toBe(true);
    expect(persisted.instances.map((instance: { type: string }) => instance.type)).toEqual([
      "misskey",
      "mastodon",
      "bluesky",
    ]);

    vi.resetModules();
    const reopened = await import("./db");
    expect(reopened.getInstanceAll()).toEqual(persisted.instances);
    expect(reopened.store.get("users")).toEqual(persisted.users);
    expect(reopened.store.get("settings").opacity).toBe(42);
  });

  it("still rejects invalid icon values without changing the existing file", async () => {
    const db = await import("./db");
    const instance = db.upsertInstance({ type: "misskey", name: "Valid", url: "https://valid.example" });
    const before = readFileSync(db.store.path, "utf8");
    expect(() => Reflect.apply(db.upsertInstance, undefined, [{ ...instance, iconUrl: null }])).toThrow();
    expect(readFileSync(db.store.path, "utf8")).toBe(before);
  });
});

it("can retry a locked account read without changing the saved credentials or exposing legacy JWTs", async () => {
  const db = await import("./db");
  const { safeStorage } = await import("electron");
  const user = { id: "first", instanceId: "instance", name: "First", avatarUrl: "", token: "" };
  const saved = [
    { ...user, token: Buffer.from("test-token").toString("base64") },
    { ...user, id: "second", blueskySession: { accessJwt: "legacy" } } as unknown as User,
  ];
  db.store.set("users", saved);
  vi.mocked(safeStorage.decryptStringAsync).mockRejectedValueOnce(new Error("locked"));
  await expect(db.getUserAll()).rejects.toThrow("locked");
  expect(await db.getUserAll()).toEqual([
    { ...user, token: "test-token" },
    { ...user, id: "second", blueskySession: undefined },
  ]);
  expect(await db.getUser("first", "other-instance")).toBeUndefined();
  expect(await db.getUser("first", "instance")).toEqual({ ...user, token: "test-token" });
  expect(db.store.get("users")).toEqual(saved);
});

it("reconnects a legacy Bluesky user in place and preserves other account and timeline data", async () => {
  const db = await import("./db");
  const instance = db.upsertInstance({ type: "bluesky", name: "Bluesky", url: "https://pds.example" });
  const did = "did:web:legacy.example";
  const other = { id: "other", instanceId: "other-instance", name: "Other", token: "fixture-token", avatarUrl: "" };
  const account = {
    ...other,
    id: "saved",
    name: "legacy.example",
    instanceId: instance.id,
    blueskySession: { did, handle: "legacy.example", accessJwt: "legacy" },
  };
  db.store.set("users", [other, account as unknown as User]);
  db.store.set("timelines", [
    {
      id: "home",
      userId: account.id,
      channel: "bluesky:homeTimeline",
      options: {},
      available: true,
      updateInterval: 60_000,
    },
  ]);
  const timelines = db.getTimelineAll();
  const session = {
    dpopJwk: { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" },
    authMethod: { method: "none" },
    tokenSet: {
      sub: did,
      aud: "https://pds.example",
      iss: "https://auth.example",
      scope: "atproto",
      token_type: "DPoP",
      access_token: "fixture-access",
      refresh_token: "fixture-refresh",
    },
  } satisfies NodeSavedSession;

  expect(db.getBlueskyAccountDid(account.id)).toBe(did);
  const before = readFileSync(db.store.path, "utf8");
  expect(() =>
    db.saveBlueskyReconnection(account.id, {
      ...session,
      tokenSet: { ...session.tokenSet, sub: "did:web:other.example" },
    }),
  ).toThrow();
  expect(readFileSync(db.store.path, "utf8")).toBe(before);

  const metadata = db.saveBlueskyReconnection(account.id, session);
  expect(db.store.get("users")).toEqual([other, { ...account, blueskySession: metadata }]);
  expect(db.getTimelineAll()).toEqual(timelines);
  expect(metadata).not.toHaveProperty("accessJwt");
  expect(db.getBlueskyOAuthSession(did)).toMatchObject(session);
});
