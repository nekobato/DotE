/**
 * Verify that mutable display names never decide who can delete a note.
 * @module
 */
import { describe, expect, it } from "vitest";
import type { MisskeyNote } from "./types/misskey";
import { misskeyProfile, ownsMisskeyNote } from "./misskey-account";

describe("Misskey account identity", () => {
  const server = { id: "server", type: "misskey", name: "M", url: "https://m.example", iconUrl: "" } as const;
  const legacy = { id: "local", name: "alice", token: "fixture", avatarUrl: "", instanceId: server.id };
  const owner = { ...legacy, ...misskeyProfile({ id: "author", username: "alice", name: "Bob" })! };
  const note = {
    userId: "author",
    user: { id: "author", username: "alice", host: null } as MisskeyNote["user"],
  };

  it("uses the server id when the nickname is different from the handle", () => {
    expect(owner.name).toBe("Bob");
    expect(ownsMisskeyNote(owner, server, note)).toBe(true);
    expect(
      ownsMisskeyNote(owner, server, {
        userId: "bob",
        user: { ...note.user, id: "bob", username: "Bob" },
      }),
    ).toBe(false);
  });

  it("does not infer ownership from a matching name, remote author, or a different server", () => {
    expect(ownsMisskeyNote(legacy, server, note)).toBe(false);
    expect(ownsMisskeyNote(owner, { ...server, id: "other" }, note)).toBe(false);
    expect(ownsMisskeyNote(owner, server, { ...note, user: { ...note.user, host: "remote.example" } })).toBe(false);
  });
});
