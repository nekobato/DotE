/**
 * Coordinate each application exit with the composer that owns unsaved changes.
 * @module
 */
import type { PostQuitResult } from "../shared/types/ipc";

type SaveResult = PostQuitResult["status"] | "timeout";
type QuitChoice = "cancel" | "retry" | "discard";

/** Allow the renderer to finish attachment reads and disk writes before asking how to proceed. */
export const postQuitTimeout = 10_000;

/** Accept one current response, even when multiple windows ask to quit or a late save completes. */
export function createPostQuitGuard({
  requestSave,
  onFailure,
}: {
  requestSave: (requestId: number) => void;
  onFailure: (reason: "failed" | "timeout") => Promise<QuitChoice>;
}) {
  let sequence = 0;
  let checking = false;
  let pending: ((result: SaveResult) => void) | undefined;

  /** A timeout always asks the user. It never authorizes an exit by itself. */
  const flush = (requestId: number) =>
    new Promise<SaveResult>((resolve) => {
      /** Clear the deadline before resolving the current attempt. */
      const finish = (status: SaveResult) => {
        clearTimeout(timeout);
        pending = undefined;
        resolve(status);
      };
      const timeout = setTimeout(() => finish("timeout"), postQuitTimeout);
      pending = finish;
      try {
        requestSave(requestId);
      } catch {
        finish("failed");
      }
    });

  /** Only an explicit saved result for this attempt may authorize automatic shutdown. */
  const receive = ({ requestId, status }: PostQuitResult) => {
    if (requestId === sequence) pending?.(status);
  };

  /** Changing the composer also invalidates a decision dialog for the previous page. */
  const invalidate = () => {
    sequence += 1;
    pending?.("cancelled");
  };

  /** Suppress duplicate exit requests while the initial request is in progress. */
  const confirm = async (): Promise<boolean> => {
    if (checking) return false;
    checking = true;
    try {
      while (true) {
        const requestId = ++sequence;
        const status = await flush(requestId);
        if (requestId !== sequence || status === "cancelled") return false;
        if (status === "saved") return true;
        const choice = await onFailure(status);
        if (requestId !== sequence) return false;
        if (choice !== "retry") return choice === "discard";
      }
    } catch {
      return false;
    } finally {
      checking = false;
    }
  };

  return { confirm, receive, invalidate };
}
