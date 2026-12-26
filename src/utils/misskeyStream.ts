/** Transport for the active Misskey timeline and main-process note commands. */
import type { MisskeyNoteCommand, MisskeyStreamAccount, MisskeyStreamConnection } from "@shared/types/ipc";
import type { MisskeyNote } from "@shared/types/misskey";
import { computed, ref } from "vue";
import { nanoid } from "nanoid/non-secure";
import { useWebSocket } from "@vueuse/core";
import { ipcSend } from "./ipc";

export const webSocketState = {
  CONNECTING: "CONNECTING",
  OPEN: "OPEN",
  CLOSING: "CLOSING",
  CLOSED: "CLOSED",
} as const;

// https://github.com/misskey-dev/misskey/blob/master/packages/backend/src/server/api/stream/ChannelsService.ts
export type MisskeyStreamChannel =
  | "globalTimeline"
  | "homeTimeline"
  | "main"
  | "hybridTimeline"
  | "localTimeline"
  | "userList"
  | "hashtag"
  | "antenna"
  | "channel";

export type MisskeyStreamMessage = {
  id: string;
  type: "note";
  body: MisskeyNote;
};

type ConnectOptions = MisskeyStreamAccount & {
  token: string;
  channel: MisskeyStreamChannel;
  channelId?: string;
  antennaId?: string;
  tag?: string;
  listId?: string;
  query?: string;
};

/** Open one socket, assigning a fresh ID to every successful connection. */
export const useMisskeyStream = ({
  onChannel,
  onNoteUpdated,
  onEmojiAdded,
  onReconnect,
}: {
  onChannel: (event: string, data: any) => void;
  onNoteUpdated: (event: string, data: any, account: MisskeyStreamAccount) => void;
  onEmojiAdded: (event: string, data: any) => void;
  onReconnect: () => void;
}) => {
  const shouldReconnect = ref(false);
  const reconnecting = ref(false);
  let connection: MisskeyStreamConnection | undefined;
  const url = ref<string>();
  const lastConnectOptions = ref<ConnectOptions | null>(null);

  /** Retire the old socket before closing it or starting its replacement. */
  const retireConnection = () => {
    if (connection) ipcSend("stream:closed", { connectionId: connection.connectionId });
    connection = undefined;
  };

  const { status, send, open, close, ws } = useWebSocket(url, {
    immediate: false,
    autoConnect: false,
    autoReconnect: {
      retries: () => shouldReconnect.value,
      delay: 500,
    },
    /** Request a fresh replay on both initial open and automatic retry. */
    onConnected() {
      const options = lastConnectOptions.value;
      if (!options) return;
      const { userId, instanceUrl } = options;
      connection = { userId, instanceUrl, connectionId: nanoid() };

      send(
        JSON.stringify({
          type: "connect",
          body: {
            channel: options.channel,
            id: connection.connectionId,
            params: {
              ...(options.channel === "channel" ? { channelId: options.channelId } : {}),
              ...(options.channel === "antenna" ? { antennaId: options.antennaId } : {}),
              ...(options.channel === "userList" ? { listId: options.listId } : {}),
              ...(options.channel === "hashtag" ? { q: [[options.tag]] } : {}),
              ...(options.query ? { query: options.query } : {}),
            },
          },
        }),
      );
      // Note capture is socket-wide. The channel's optional "connected" reply may never arrive.
      ipcSend("stream:opened", connection);

      if (reconnecting.value) {
        reconnecting.value = false;
        onReconnect();
      }
    },
    /** Ignore a delayed close from the socket replaced during resume. */
    onDisconnected(socket) {
      if (socket !== ws.value) return;
      retireConnection();
      reconnecting.value = shouldReconnect.value;
    },
    onError(_, error) {
      console.error("ws:error", error);
    },
    onMessage(socket, event) {
      if (socket !== ws.value || !connection) return;
      try {
        const data = JSON.parse(event.data);
        switch (data.type) {
          case "connected":
            break;
          case "channel":
            onChannel(data.body.type, data.body);
            break;
          case "noteUpdated":
            if (connection) onNoteUpdated(data.body.type, data.body, connection);
            break;
          case "emojiAdded":
            onEmojiAdded(data.body.type, data.body);
            break;
          default:
            console.info("unhandled stream message", data);
            break;
        }
      } catch (error) {
        console.error("ws:message parse error", error);
      }
    },
  });

  /** Start the selected timeline without retaining any previous socket identity. */
  const connect = (options: ConnectOptions) => {
    const { instanceUrl, token, channel, channelId, antennaId, tag, listId } = options;
    if (channel === "channel" && !channelId) return;
    if (channel === "antenna" && !antennaId) return;
    if (channel === "userList" && !listId) return;
    if (channel === "hashtag" && !tag) return;

    retireConnection();
    shouldReconnect.value = true;
    reconnecting.value = false;
    lastConnectOptions.value = options;
    const host = instanceUrl.replace(/https?:\/\//, "");
    url.value = `wss://${host}/streaming?i=${token}`;
    open();
  };

  /** Reopen the configured URL on resume or after a failed health check. */
  const reconnect = (force = false) => {
    if (!lastConnectOptions.value) return;
    if (!force && (state.value === webSocketState.OPEN || state.value === webSocketState.CONNECTING)) {
      return;
    }

    shouldReconnect.value = true;
    reconnecting.value = true;
    retireConnection();
    open();
  };

  /** Stop automatic retries and detach the transport from the note registry. */
  const disconnect = () => {
    shouldReconnect.value = false;
    reconnecting.value = false;
    lastConnectOptions.value = null;
    retireConnection();
    close();
  };

  const state = computed(() => status.value);

  /** Never buffer a command for a later socket or forward a stale IPC delivery. */
  const sendNoteCommand = ({ connectionId, type, postId }: MisskeyNoteCommand) => {
    if (!connection || connection.connectionId !== connectionId || status.value !== webSocketState.OPEN) return;
    send(JSON.stringify({ type, body: { id: postId } }), false);
  };

  return { connect, reconnect, disconnect, state, sendNoteCommand };
};
