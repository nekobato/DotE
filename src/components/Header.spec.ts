/** Settings navigation during first-time setup. @module */
import { describe, expect, it, vi } from "vitest";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import Header from "./Header.vue";

vi.mock("vue-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));

describe("settings navigation", () => {
  it.each([false, true])("only renders Back for a usable timeline (canBack = %s)", async (canBack) => {
    const html = await renderToString(createSSRApp(Header, { windowType: "settings", canBack }));
    expect(html.includes('aria-label="戻る"')).toBe(canBack);
  });
});
