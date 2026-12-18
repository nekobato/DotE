/**
 * Exercise the shutdown handshake with virtual time and isolated renderer messages.
 * @module
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostQuitGuard, postQuitTimeout } from "./postQuit";

/** Build a fresh main-process guard with observable save requests and prompts. */
function setup() {
  const requestSave = vi.fn<(id: number) => void>();
  const onFailure = vi.fn<Parameters<typeof createPostQuitGuard>[0]["onFailure"]>().mockResolvedValue("cancel");
  const guard = createPostQuitGuard({ requestSave, onFailure });
  return { ...guard, requestSave, onFailure };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

describe("post draft quit guard", () => {
  it("waits past two seconds for a successful save and ignores duplicate quit attempts", async () => {
    const guard = setup();
    const allowed = guard.confirm();
    expect(await guard.confirm()).toBe(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(guard.requestSave).toHaveBeenCalledOnce();
    expect(guard.onFailure).not.toHaveBeenCalled();
    guard.receive({ requestId: 1, status: "saved" });
    expect(await allowed).toBe(true);
  });

  it.each(["cancel", "discard"] as const)("respects %s after a failed save", async (choice) => {
    const guard = setup();
    guard.onFailure.mockResolvedValue(choice);
    const allowed = guard.confirm();
    guard.receive({ requestId: 1, status: "failed" });
    expect(await allowed).toBe(choice === "discard");
    expect(guard.onFailure).toHaveBeenCalledWith("failed");
  });

  it("never grants permission on timeout and rejects the old response after retry", async () => {
    const guard = setup();
    guard.onFailure.mockResolvedValueOnce("retry");
    const allowed = guard.confirm();
    await vi.advanceTimersByTimeAsync(postQuitTimeout);
    expect(guard.onFailure).toHaveBeenCalledWith("timeout");
    expect(guard.requestSave.mock.calls).toEqual([[1], [2]]);
    guard.receive({ requestId: 1, status: "saved" });
    guard.receive({ requestId: 2, status: "failed" });
    expect(await allowed).toBe(false);
  });

  it("allows retrying a failed save without discarding the draft", async () => {
    const guard = setup();
    guard.onFailure.mockResolvedValueOnce("retry");
    const allowed = guard.confirm();
    guard.receive({ requestId: 1, status: "failed" });
    await vi.advanceTimersByTimeAsync(0);
    guard.receive({ requestId: 2, status: "saved" });
    expect(await allowed).toBe(true);
  });

  it("cancels a pending save when the user opens another composer", async () => {
    const guard = setup();
    const allowed = guard.confirm();
    guard.invalidate();
    guard.receive({ requestId: 1, status: "saved" });
    expect(await allowed).toBe(false);
    expect(guard.onFailure).not.toHaveBeenCalled();
  });

  it("cancels if sending to the renderer or opening the confirmation fails", async () => {
    const guard = setup();
    guard.requestSave.mockImplementation(() => {
      throw new Error("closed");
    });
    guard.onFailure.mockRejectedValueOnce(new Error("unavailable"));
    expect(await guard.confirm()).toBe(false);
    expect(guard.onFailure).toHaveBeenCalledWith("failed");
  });

  it("does not apply a discard decision to another composer opened during the dialog", async () => {
    const guard = setup();
    guard.onFailure.mockImplementationOnce(async () => {
      guard.invalidate();
      return "discard";
    });
    const allowed = guard.confirm();
    guard.receive({ requestId: 1, status: "failed" });
    expect(await allowed).toBe(false);
  });
});
