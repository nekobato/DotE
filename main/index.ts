import electron, {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  type MessageBoxOptions,
  powerMonitor,
  protocol,
} from "electron";
import path from "node:path";
import { openExternalWebUrl } from "./externalWebUrl";
import { createMainWindow } from "./windows/mainWindow";
import { createPostWindow } from "./windows/postWindow";
import { createMediaViewerWindow } from "./windows/mediaViewerWindow";
import { DEBUG, isMac } from "./env";
import { initializeMainSentry } from "./sentry";
import { release } from "os";
import menuTemplate from "./menu";
import * as db from "./db";
import { apiRequest } from "./api";
import { checkForAppUpdates, getAutoUpdateState, installDownloadedUpdate, setupAutoUpdater } from "./autoupdate";
import type { Settings } from "../shared/types/store";
import { ApiError } from "./api/helpers";
import { summarizeDiagnosticError } from "../shared/diagnostics";
import type { ApiErrorPayload, ApiInvokeResult } from "../shared/types/ipc";
import { notifyOAuthRedirect } from "./oauth/callback-router";
import { APP_PROTOCOL_PREFIX, APP_PROTOCOL_SCHEME } from "./oauth/constants";
import { getFonts } from "font-list";
import { isTrustedIpcSender, trustedIpcHandler } from "./windows/windowSecurity";
import { createPostDraftService } from "./postDrafts";
import { createPostQuitGuard } from "./postQuit";
import { createMisskeyNoteSubscriptions } from "./misskeyNoteSubscriptions";

const isElectronRuntime = Boolean(process.versions?.electron);
const electronApp = (electron as unknown as { app?: typeof app }).app ?? app;

initializeMainSentry();

const extractCustomSchemeUrls = (args: readonly string[]): string[] => {
  return args.filter((arg) => typeof arg === "string" && arg.startsWith(APP_PROTOCOL_PREFIX));
};

const handleOAuthRedirectUrl = (url: string) => {
  notifyOAuthRedirect(url);
  if (mainWindow) {
    if (!mainWindow.isVisible()) {
      mainWindow.show();
    }
    mainWindow.focus();
  }
};

/**
 * Load installed system fonts for selection UI.
 */
const getSystemFonts = async (): Promise<string[]> => {
  try {
    const fonts = await getFonts();
    return Array.from(new Set(fonts)).sort((a, b) => a.localeCompare(b));
  } catch (error) {
    console.error("[system:get-fonts] failed", error);
    return [];
  }
};

process.on("uncaughtException", function (error) {
  if (isElectronRuntime && dialog?.showErrorBox) {
    dialog.showErrorBox("Error", error.message);
  } else {
    console.error(`[Error] ${error.message}`);
  }
});

// Disable GPU Acceleration for Windows 7
if (isElectronRuntime && electronApp?.disableHardwareAcceleration && release().startsWith("6.1")) {
  electronApp.disableHardwareAcceleration();
}

// Set application name for Windows 10+ notifications
if (isElectronRuntime && process.platform === "win32" && electronApp?.setAppUserModelId) {
  electronApp.setAppUserModelId(electronApp.getName());
}

if (isElectronRuntime && electronApp?.requestSingleInstanceLock) {
  if (!electronApp.requestSingleInstanceLock()) {
    electronApp.quit();
    process.exit(0);
  }

  electronApp.on("second-instance", (_event, commandLine) => {
    const urls = extractCustomSchemeUrls(commandLine);
    urls.forEach(handleOAuthRedirectUrl);
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });
}

const registerCustomProtocolClient = () => {
  if (!isElectronRuntime || !electronApp?.setAsDefaultProtocolClient) return;

  try {
    if (process.defaultApp && process.argv.length > 1) {
      const executable = process.execPath;
      const entry = path.resolve(process.argv[1]);
      electronApp.setAsDefaultProtocolClient(APP_PROTOCOL_SCHEME, executable, [entry]);
    } else {
      electronApp.setAsDefaultProtocolClient(APP_PROTOCOL_SCHEME);
    }
  } catch (error) {
    console.warn("[oauth] Failed to register custom protocol", { error });
  }
};

let mainWindow: BrowserWindow | null = null;
let mediaViewerWindow: BrowserWindow | null = null;
let postWindow: BrowserWindow | null = null;
let postPageOpen = false;
let allowQuit = false;

/** An update may close individual windows before the application's before-quit event. */
const isQuitting = () => allowQuit || getAutoUpdateState().status === "installing";

const postQuit = createPostQuitGuard({
  requestSave(requestId) {
    if (!postWindow || postWindow.isDestroyed() || postWindow.webContents.isDestroyed())
      throw new Error("投稿画面に接続できません");
    postWindow.webContents.send("post:prepare-quit", { requestId });
  },
  async onFailure(reason) {
    const composer = postWindow && !postWindow.isDestroyed() ? postWindow : undefined;
    composer?.show();
    composer?.focus();
    const options: MessageBoxOptions = {
      type: "warning",
      title: "下書きの保存",
      message: reason === "timeout" ? "下書きの保存を確認できませんでした" : "下書きを保存できませんでした",
      detail: "このまま終了すると、最後に保存した後の変更は失われる可能性があります。",
      buttons: [composer ? "編集に戻る" : "終了を取り消す", "保存を再試行", "未保存の変更を破棄して終了"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const { response } = await (composer ? dialog.showMessageBox(composer, options) : dialog.showMessageBox(options));
    return response === 1 ? "retry" : response === 2 ? "discard" : "cancel";
  },
});

/** Keep both windows available when saving fails or the user returns to editing. */
const requestQuit = async () => {
  if (!(await postQuit.confirm())) return;
  allowQuit = true;
  electronApp.quit();
};

const normalizeApiError = (error: unknown, fallback: Partial<ApiErrorPayload> = {}): ApiErrorPayload => {
  if (error instanceof ApiError) {
    return {
      ...error.details,
      message: error.details.message || error.message,
    };
  }

  if (error instanceof Error) {
    return {
      type: fallback.type ?? "unknown",
      status: fallback.status,
      url: fallback.url,
      bodyPreview: fallback.bodyPreview,
      headers: fallback.headers,
      message: error.message,
    };
  }

  return {
    type: fallback.type ?? "unknown",
    status: fallback.status,
    url: fallback.url,
    bodyPreview: fallback.bodyPreview,
    headers: fallback.headers,
    message: typeof error === "string" ? error : "Unknown error",
  };
};

if (isElectronRuntime) {
  protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { secure: true, standard: true } }]);
}

if (isElectronRuntime && electronApp) {
  electronApp.on("open-url", (event, url) => {
    event.preventDefault();
    if (url.startsWith(APP_PROTOCOL_PREFIX)) {
      handleOAuthRedirectUrl(url);
    }
  });
}

const initialize = async () => {
  const mode = (await db.getSetting("mode")) as Settings["mode"];
  setMainWindowMode(mode);
};

const toggleTimeline = async () => {
  if (mainWindow?.isVisible()) {
    mainWindow?.hide();
  } else {
    mainWindow?.show();
  }
};

let registeredShortcut = "";

function setGlobalShortcut(accelerator = db.getSettingAll().shortcuts.toggleTimeline) {
  try {
    if (accelerator && globalShortcut.isRegistered(accelerator)) return true;
    if (accelerator && !globalShortcut.register(accelerator, toggleTimeline)) return false;
  } catch {
    return false;
  }
  if (registeredShortcut) globalShortcut.unregister(registeredShortcut);
  registeredShortcut = accelerator;
  return true;
}

const setMainWindowMode = async (mode: string) => {
  switch (mode) {
    case "show":
    case "settings":
    case "tutorial":
      mainWindow?.show();
      mainWindow?.setAlwaysOnTop(false);
      mainWindow?.setIgnoreMouseEvents(false);
      mainWindow?.setOpacity(1);
      mainWindow?.setVisibleOnAllWorkspaces(false);
      break;
    case "haze":
      mainWindow?.show();
      mainWindow?.setAlwaysOnTop(true, "floating");
      mainWindow?.setIgnoreMouseEvents(true);
      mainWindow?.setVisibleOnAllWorkspaces(true);
      mainWindow?.blur();
      break;
    case "hide":
      mainWindow?.hide();
      break;
  }
};

const start = async () => {
  const menu = Menu.buildFromTemplate(menuTemplate());
  Menu.setApplicationMenu(menu);
  setGlobalShortcut();

  mainWindow = await createMainWindow();
  const resumeShortcuts = () => globalShortcut.setSuspended(false);
  mainWindow.on("blur", resumeShortcuts);
  mainWindow.on("closed", resumeShortcuts);
  mainWindow.webContents.on("did-start-loading", resumeShortcuts);
  mainWindow.webContents.on("render-process-gone", resumeShortcuts);
  mediaViewerWindow = createMediaViewerWindow();
  postWindow = createPostWindow(isQuitting);
  const noteSubscriptions = createMisskeyNoteSubscriptions(mainWindow.webContents, postWindow);
  const postDraft = createPostDraftService({
    directory: path.join(electronApp.getPath("userData"), "post-drafts-v1"),
    getAccount: async ({ userId, instanceId }) => {
      const user = await db.getUser(userId, instanceId);
      const instance = db.getInstanceAll().find((item) => item.id === instanceId);
      if (user && instance) return { user, instance };
    },
    onPublished: (post) => {
      if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send("post:published", post);
    },
  });

  mainWindow.webContents.on("did-finish-load", () => {
    mainWindow?.webContents.send("app:update-state", getAutoUpdateState());
  });

  const onRendererEvent = trustedIpcHandler(async (event: string, payload?: any) => {
    const data = payload ? JSON.parse(payload) : null;
    switch (event) {
      case "set-mode":
        setMainWindowMode(data.mode);
        db.setSetting("mode", data.mode);
        mainWindow?.webContents.send("set-mode", data);
        break;
      case "init-shortcuts":
        setGlobalShortcut();
        break;
      case "open-url":
        await openExternalWebUrl(data?.url);
        break;
      case "media-viewer:open":
        const pointerDisplay = electron.screen.getDisplayNearestPoint(electron.screen.getCursorScreenPoint());
        const workAreaSize = pointerDisplay.workAreaSize;
        mediaViewerWindow?.setBounds({
          x: pointerDisplay.bounds.x,
          y: pointerDisplay.bounds.y,
          width: workAreaSize.width,
          height: workAreaSize.height,
        });
        mediaViewerWindow?.center();
        mediaViewerWindow?.webContents.send(event, data);
        mediaViewerWindow?.show();
        mediaViewerWindow?.focus();
        break;
      case "media-viewer:close":
        mediaViewerWindow?.webContents.send(event, data);
        mediaViewerWindow?.hide();
        break;
      case "main:reload":
        db.setSetting("mode", "show");
        mainWindow?.webContents.reload();
        break;
      case "main:reaction":
        mainWindow?.webContents.send(event, data);
        break;
      case "timeline:add-post":
        mainWindow?.webContents.send(event, data);
        break;
      case "post:create":
      case "post:reaction":
      case "post:repost":
        if (isQuitting()) return;
        postQuit.invalidate();
        postPageOpen = true;
        postWindow?.webContents.send(event, data);
        postWindow?.center();
        postWindow?.show();
        break;
      case "post:close":
        postQuit.invalidate();
        postPageOpen = false;
        postWindow?.webContents.send(event, data);
        postWindow?.hide();
        break;
      case "post:hide":
        // An in-flight post can still own a draft while the window is hidden.
        postWindow?.hide();
        break;
      case "post:quit-result":
        postQuit.receive(data);
        break;
      case "quit":
        electronApp?.quit();
        break;
      case "test":
        console.log("test");
        break;
      default:
        throw new Error(`${event} is not defined event.`);
    }
  });
  ipcMain.on("renderer-event", (event, name, payload) => {
    if (typeof name === "string" && name.startsWith("stream:")) {
      if (isTrustedIpcSender(event)) noteSubscriptions(event.sender, name, payload);
      return;
    }
    if (["post:hide", "post:close", "post:quit-result"].includes(name) && event.sender !== postWindow?.webContents)
      return;
    return onRendererEvent(event, name, payload);
  });

  // invoke
  const onRendererInvoke = trustedIpcHandler(async (event: string, payload?: any) => {
    const data = payload ? JSON.parse(payload) : null;
    switch (event) {
      case "api":
        const method: keyof typeof apiRequest = data.method;
        if (!Object.prototype.hasOwnProperty.call(apiRequest, method)) {
          const errorPayload: ApiErrorPayload = {
            type: "unknown",
            message: `${data.method} is not defined method.`,
          };
          console.error("[ipc][api] method unavailable");
          return { ok: false, error: errorPayload } satisfies ApiInvokeResult<unknown>;
        }

        try {
          const result = await apiRequest[method](data);
          return { ok: true, data: result ?? null } satisfies ApiInvokeResult<unknown>;
        } catch (error) {
          const errorPayload = normalizeApiError(error, { url: data.instanceUrl });
          console.error(`[ipc][api] ${method} failed`, {
            ...summarizeDiagnosticError(errorPayload),
          });
          return { ok: false, error: errorPayload } satisfies ApiInvokeResult<unknown>;
        }
      case "post:draft":
        return postDraft(data);
      case "db:get-users":
        return db.getUserAll();
      case "db:register-misskey":
        return db.registerMisskey(data);
      case "db:upsert-user":
        return db.upsertUser(data);
      case "db:delete-user":
        return db.deleteUser(data.id);
      case "db:get-timeline-all":
        return db.getTimelineAll();
      case "db:set-timeline":
        return db.setTimeline(data);
      case "db:select-timeline":
        return db.selectTimeline(data.id);
      case "db:delete-timeline":
        return db.deleteTimeline(data.id);
      case "db:get-instance-all":
        return db.getInstanceAll();
      case "db:upsert-instance":
        return db.upsertInstance(data);
      case "settings:set":
        if (data.key === "shortcuts.toggleTimeline") {
          if (typeof data.value !== "string") throw new Error("Invalid global shortcut");
          if (!setGlobalShortcut(data.value)) throw new Error("The global shortcut could not be registered");
        }
        return db.setSetting(data.key, data.value);
      case "shortcuts:set-recording":
        if (typeof data?.recording !== "boolean" || (data.recording && !mainWindow?.isFocused())) return false;
        globalShortcut.setSuspended(data.recording);
        return true;
      case "settings:all":
        return db.getSettingAll();
      case "system:get-fonts":
        return getSystemFonts();
      case "app:update:get-state":
        return getAutoUpdateState();
      case "app:update:check":
        return await checkForAppUpdates();
      case "app:update:install":
        return installDownloadedUpdate();
      default:
        throw new Error(`${event} is not defined event.`);
    }
  });
  ipcMain.handle("renderer-event", (event, name, payload) => {
    if (name === "shortcuts:set-recording" && event.sender !== mainWindow?.webContents) return false;
    if (name === "post:draft" && (event.sender !== postWindow?.webContents || !isTrustedIpcSender(event))) {
      throw new Error("下書きは投稿ウィンドウから操作してください");
    }
    return onRendererInvoke(event, name, payload);
  });

  mainWindow.on("resize", () => {
    const [width, height] = mainWindow?.getSize() || [0, 0];
    db.setSetting("windowSize", { width, height });
  });

  mainWindow.on("close", (event) => {
    if (postPageOpen && !isQuitting()) {
      event.preventDefault();
      void requestQuit();
    }
  });
  mainWindow.on("closed", () => {
    if (!isQuitting()) electronApp.quit();
  });

  powerMonitor.on("resume", () => {
    mainWindow?.webContents.send("resume-timeline");
  });

  initialize();
};

if (isElectronRuntime && electronApp) {
  electronApp.on("before-quit", (event) => {
    if (postPageOpen && !isQuitting()) {
      event.preventDefault();
      void requestQuit();
      return;
    }
    allowQuit = true;
    globalShortcut.setSuspended(false);
    globalShortcut.unregisterAll();
    postWindow?.removeAllListeners();
    mainWindow = null;
    mediaViewerWindow = null;
    postWindow = null;
  });

  electronApp.on("activate", async () => {
    if (mainWindow === null) {
      start();
    }
    const mode = (await db.getSetting("mode")) as Settings["mode"];
    if (mode === "haze" || mode === "hide") {
      setMainWindowMode("show");
      mainWindow?.webContents.send("set-mode", { mode: "show" });
    }
  });

  electronApp.on("window-all-closed", () => {
    if (isMac) {
      electronApp.quit();
    }
  });

  if (DEBUG) {
    if (process.platform === "win32") {
      process.on("message", (data) => {
        if (data === "graceful-exit") {
          electronApp.quit();
        }
      });
    } else {
      process.on("SIGTERM", () => {
        electronApp.quit();
      });
    }
  }

  electronApp.whenReady().then(async () => {
    registerCustomProtocolClient();
    await start();
    setupAutoUpdater({
      confirmInstall: async () => !postPageOpen || postQuit.confirm(),
      notifyState: (state) => {
        mainWindow?.webContents.send("app:update-state", state);
      },
    });
    void checkForAppUpdates();
    const initialUrls = extractCustomSchemeUrls(process.argv.slice(1));
    initialUrls.forEach(handleOAuthRedirectUrl);
  });
} else {
  console.info("Electron runtime not detected; main process lifecycle hooks skipped.");
}
