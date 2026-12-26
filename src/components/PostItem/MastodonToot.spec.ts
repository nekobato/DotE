/** Verify media and sensitive content rendering for Mastodon boosts. @module */
import { describe, expect, it } from "vitest";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import type { MastodonToot } from "@/types/mastodon";
import Toot from "./MastodonToot.vue";

const preview = "https://example.test/preview.png";
type Card = Pick<MastodonToot, "id" | "content" | "created_at" | "emojis" | "sensitive"> & {
  account: Pick<MastodonToot["account"], "username">;
  media_attachments: Pick<MastodonToot["media_attachments"][number], "id" | "type" | "url" | "preview_url">[];
};
const original: Card = {
  id: "original",
  content: "Photo",
  created_at: "2026-12-01T00:00:00Z",
  account: { username: "author" },
  emojis: [],
  sensitive: true,
  media_attachments: [{ id: "1", type: "image", url: "https://example.test/photo.png", preview_url: preview }],
};

/** Render the timeline card with its actual attachment components. */
const render = (post: Card & { reblog?: Card }) =>
  renderToString(createSSRApp(Toot, { post, lineStyle: "all", showActions: false, showReactions: false }));

describe("Mastodon boost attachments", () => {
  it.each([true, false])("uses the original image and its sensitivity (%s)", async (sensitive) => {
    const post = { ...original, sensitive };
    const boost = { ...original, id: "boost", reblog: post, media_attachments: [], sensitive: !sensitive };
    for (const html of [await render(post), await render(boost)]) {
      expect(html).toContain(preview);
      expect(html.includes("sensitive-filter")).toBe(sensitive);
    }
  });

  it("omits the media container when the original has no attachments", async () => {
    expect(await render({ ...original, reblog: { ...original, media_attachments: [] } })).not.toContain(
      "attachments-container",
    );
  });
});
