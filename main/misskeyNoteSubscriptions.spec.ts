/** Main-process ownership, transport selection and window lifetimes. */
import { EventEmitter } from "node:events";
import type { BrowserWindow, WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import type { MisskeyNoteCommand, MisskeyStreamAccount } from "../shared/types/ipc";
import { createMisskeyNoteSubscriptions } from "./misskeyNoteSubscriptions";

const alice = { userId: "alice", instanceUrl: "https://one.example" };
const bob = { ...alice, userId: "bob" };
const otherServer = { ...alice, instanceUrl: "https://two.example" };

/** Capture the actual commands that would be delivered to the timeline renderer. */
function setup() {
  const send = vi.fn<(channel: string, command: MisskeyNoteCommand) => void>();
  const timeline = Object.assign(new EventEmitter(), { send, isDestroyed: () => false }) as unknown as WebContents;
  const composer = new EventEmitter() as unknown as WebContents;
  const post = Object.assign(new EventEmitter(), { webContents: composer, isVisible: () => true });
  const handle = createMisskeyNoteSubscriptions(timeline, post as unknown as BrowserWindow);
  const open = (connectionId: string, account: MisskeyStreamAccount = alice) =>
    handle(timeline, "stream:opened", JSON.stringify({ ...account, connectionId }));
  const view = (subscriptionId: string, postId = "n", account: MisskeyStreamAccount = alice) =>
    JSON.stringify({ ...account, postId, subscriptionId });
  const commands = () => send.mock.calls.map(([, command]) => command);
  return { timeline, composer, post, handle, open, view, commands };
}

describe("Misskey note ownership", () => {
  it("deduplicates repeated messages, multiple components and overlapping windows", () => {
    const { timeline, composer, handle, open, view, commands } = setup();
    open("socket");
    handle(timeline, "stream:sub-note", view("a"));
    handle(timeline, "stream:sub-note", view("a"));
    handle(timeline, "stream:sub-note", view("b"));
    handle(composer, "stream:sub-note", view("a"));
    handle(timeline, "stream:unsub-note", view("a"));
    handle(timeline, "stream:unsub-note", view("a"));
    handle(composer, "stream:unsub-note", view("b"));
    handle(timeline, "stream:unsub-note", view("b"));
    expect(commands()).toEqual([{ connectionId: "socket", type: "subNote", postId: "n" }]);
    handle(composer, "stream:unsub-note", view("a"));
    handle(composer, "stream:unsub-note", view("a"));
    expect(commands()).toEqual([
      { connectionId: "socket", type: "subNote", postId: "n" },
      { connectionId: "socket", type: "unsubNote", postId: "n" },
    ]);
  });

  it("replays only the new socket's account and server, ignoring delayed closes and releases", () => {
    const { timeline, composer, handle, open, view, commands } = setup();
    handle(timeline, "stream:sub-note", view("a"));
    handle(composer, "stream:sub-note", view("b", "n", bob));
    handle(composer, "stream:sub-note", view("c", "elsewhere", otherServer));
    open("first");
    open("first");
    open("second", bob);
    handle(timeline, "stream:closed", JSON.stringify({ connectionId: "first" }));
    handle(timeline, "stream:unsub-note", view("a"));
    handle(composer, "stream:unsub-note", view("b", "n", bob));
    open("third", otherServer);
    open("fourth");
    expect(commands()).toEqual([
      { connectionId: "first", type: "subNote", postId: "n" },
      { connectionId: "second", type: "subNote", postId: "n" },
      { connectionId: "second", type: "unsubNote", postId: "n" },
      { connectionId: "third", type: "subNote", postId: "elsewhere" },
    ]);
  });

  it.each(["did-navigate", "render-process-gone", "destroyed"])("releases only the lost document on %s", (event) => {
    const { timeline, composer, handle, open, view, commands } = setup();
    handle(timeline, "stream:sub-note", view("main"));
    handle(composer, "stream:sub-note", view("reply"));
    handle(composer, "stream:sub-note", view("other", "x"));
    open("first");
    composer.emit(event);
    open("second");
    expect(commands()).toEqual([
      { connectionId: "first", type: "subNote", postId: "n" },
      { connectionId: "first", type: "subNote", postId: "x" },
      { connectionId: "first", type: "unsubNote", postId: "x" },
      { connectionId: "second", type: "subNote", postId: "n" },
    ]);
  });

  it("restores the composer across timeline reload and suspends hidden previews", () => {
    const { timeline, composer, post, handle, open, view, commands } = setup();
    handle(timeline, "stream:sub-note", view("main"));
    handle(composer, "stream:sub-note", view("reply", "x"));
    open("first");
    timeline.emit("did-navigate");
    open("second");
    post.emit("hide");
    open("third");
    post.emit("show");
    expect(commands()).toEqual([
      { connectionId: "first", type: "subNote", postId: "n" },
      { connectionId: "first", type: "subNote", postId: "x" },
      { connectionId: "second", type: "subNote", postId: "x" },
      { connectionId: "second", type: "unsubNote", postId: "x" },
      { connectionId: "third", type: "subNote", postId: "x" },
    ]);
  });

  it("ignores malformed messages, unrelated windows and composer transport events", () => {
    const { timeline, composer, handle, open, view, commands } = setup();
    const foreign = new EventEmitter() as unknown as WebContents;
    handle(foreign, "stream:sub-note", view("a"));
    for (const invalid of [undefined, "not-json", "null", "{}", view(""), view("b", " ")]) {
      handle(timeline, "stream:sub-note", invalid);
    }
    open("real");
    handle(composer, "stream:opened", JSON.stringify({ ...bob, connectionId: "foreign" }));
    handle(composer, "stream:closed", JSON.stringify({ connectionId: "real" }));
    expect(commands()).toEqual([]);
    handle(timeline, "stream:sub-note", view("valid"));
    expect(commands()).toEqual([{ connectionId: "real", type: "subNote", postId: "n" }]);
  });
});
