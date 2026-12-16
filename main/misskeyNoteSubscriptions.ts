/** Coordinate note capture across the timeline and composer using the timeline's single socket. */
import type { BrowserWindow, WebContents } from "electron";
import type { MisskeyNoteCommand, MisskeyNoteSubscription, MisskeyStreamConnection } from "../shared/types/ipc";

type TrackedNote = Omit<MisskeyNoteSubscription, "subscriptionId"> & {
  views: Map<WebContents, Set<string>>;
};

/** Accept only populated identifiers from renderer messages. */
const isId = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** Track requested notes independently of which account currently has an open socket. */
export function createMisskeyNoteSubscriptions(timeline: WebContents, postWindow: BrowserWindow) {
  const composer = postWindow.webContents;
  const notes = new Map<string, TrackedNote>();
  let connection: (MisskeyStreamConnection & { sent: Set<string> }) | undefined;
  let composerVisible = postWindow.isVisible();

  /** Send only the first acquire or last release on this particular connection. */
  const sync = (note: TrackedNote, key: string) => {
    if (!note.views.size) notes.delete(key);
    if (!connection || connection.userId !== note.userId || connection.instanceUrl !== note.instanceUrl) return;
    const { connectionId, sent } = connection;
    const wanted = note.views.has(timeline) || (composerVisible && note.views.has(composer));
    if (wanted === sent.has(note.postId) || timeline.isDestroyed()) return;
    const command: MisskeyNoteCommand = {
      connectionId,
      type: wanted ? "subNote" : "unsubNote",
      postId: note.postId,
    };
    timeline.send("stream:note-command", command);
    if (wanted) sent.add(note.postId);
    else sent.delete(note.postId);
  };

  /** A hidden composer can keep a pending draft mounted until it is shown again. */
  const setComposerVisible = (visible: boolean) => {
    composerVisible = visible;
    notes.forEach(sync);
  };
  postWindow.on("hide", () => setComposerVisible(false));
  postWindow.on("show", () => setComposerVisible(true));

  for (const contents of [timeline, composer]) {
    /** A replaced or lost document cannot reliably send individual releases. */
    const releaseViews = () => {
      if (contents === timeline) connection = undefined;
      notes.forEach((note, key) => {
        if (note.views.delete(contents)) sync(note, key);
      });
    };
    contents.on("did-navigate", releaseViews);
    contents.on("render-process-gone", releaseViews);
    contents.once("destroyed", releaseViews);
  }

  /** Process trusted top-frame requests. Only the timeline can announce a socket. */
  return (sender: WebContents, name: string, payload: unknown) => {
    if ((sender !== timeline && sender !== composer) || typeof payload !== "string") return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(payload);
    } catch {
      return;
    }
    if (!data || typeof data !== "object") return;
    const { connectionId, userId, instanceUrl, postId, subscriptionId } = data;
    if (name === "stream:closed") {
      if (sender === timeline && connectionId === connection?.connectionId) connection = undefined;
      return;
    }
    if (!isId(userId) || !isId(instanceUrl)) return;
    if (name === "stream:opened") {
      if (sender !== timeline || !isId(connectionId) || connection?.connectionId === connectionId) return;
      connection = { userId, instanceUrl, connectionId, sent: new Set() };
      notes.forEach(sync);
      return;
    }
    if (!isId(postId) || !isId(subscriptionId)) return;
    const key = JSON.stringify([userId, instanceUrl, postId]);
    let note = notes.get(key);
    if (name === "stream:sub-note") {
      if (!note) {
        note = { userId, instanceUrl, postId, views: new Map() };
        notes.set(key, note);
      }
      const views = note.views.get(sender) ?? new Set<string>();
      views.add(subscriptionId);
      note.views.set(sender, views);
    } else if (name === "stream:unsub-note" && note) {
      const views = note.views.get(sender);
      if (!views?.delete(subscriptionId)) return;
      if (!views.size) note.views.delete(sender);
    } else {
      return;
    }
    sync(note, key);
  };
}
