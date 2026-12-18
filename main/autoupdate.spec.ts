/**
 * Exercise both restart entry points without downloading or installing an update.
 * @module
 */
import { afterEach, expect, it, vi } from "vitest";
import { getAutoUpdateState, installDownloadedUpdate, setupAutoUpdater } from "./autoupdate";

const { updater, prompt } = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");
  return {
    updater: Object.assign(new EventEmitter(), { quitAndInstall: vi.fn() }),
    prompt: vi.fn(),
  };
});
vi.mock("electron", () => ({ app: { getVersion: () => "1.0.0" }, dialog: { showMessageBox: prompt } }));
vi.mock("electron-updater", () => ({ autoUpdater: updater }));
vi.mock("electron-log", () => ({ default: { info: vi.fn(), error: vi.fn(), transports: { file: {} } } }));

afterEach(() => {
  vi.useRealTimers();
});

it("keeps the update available after an aborted restart and requests approval again for a manual install", async () => {
  vi.useFakeTimers();
  const confirmInstall = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  setupAutoUpdater({ notifyState: vi.fn(), confirmInstall });
  prompt.mockResolvedValueOnce({ response: 0 });
  updater.emit("update-downloaded", { version: "2.0.0" });
  await vi.advanceTimersByTimeAsync(0);
  expect(confirmInstall).toHaveBeenCalledOnce();
  expect(updater.quitAndInstall).not.toHaveBeenCalled();
  expect(getAutoUpdateState().status).toBe("downloaded");

  expect((await installDownloadedUpdate()).status).toBe("installing");
  expect(confirmInstall).toHaveBeenCalledTimes(2);
  expect(updater.quitAndInstall).toHaveBeenCalledOnce();
});
