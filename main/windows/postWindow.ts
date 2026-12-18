import { join } from "path";
import { BrowserWindow } from "electron";
import { isDevelopment, pageRoot, preload } from "../static";
import { applicationArguments, secureApplicationWindow } from "./windowSecurity";

const pageName = "/post";

/** Keep ordinary close requests in the composer until shutdown has been approved. */
export function createPostWindow(isQuitting: () => boolean) {
  const win = new BrowserWindow({
    x: 0,
    y: 0,
    height: 320,
    width: 540,
    show: false,
    resizable: true,
    webPreferences: {
      preload: preload,
      additionalArguments: applicationArguments(),
    },
    useContentSize: false,
    center: true,
    frame: false,
    transparent: false,
    hasShadow: true,
    skipTaskbar: false,
    alwaysOnTop: false,
    fullscreenable: false,
    titleBarStyle: "hidden",
    titleBarOverlay: true,
    trafficLightPosition: { x: 8, y: 12 },
  });

  secureApplicationWindow(win);
  if (isDevelopment) {
    win.loadURL(pageRoot.development + "#" + pageName);
    win.webContents.openDevTools({ mode: "detach" });
  } else {
    win.loadFile(join(pageRoot.production), { hash: pageName });
  }

  win.on("close", (e) => {
    if (isQuitting()) return;
    e.preventDefault();
    win.webContents.send("post:request-close");
  });

  return win;
}
