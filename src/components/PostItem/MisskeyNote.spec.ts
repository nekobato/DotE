import { describe, expect, it, vi } from "vitest";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import type { MisskeyNote as Note } from "@shared/types/misskey";
import { openPostThreadKey } from "@/types/post-thread";
import MisskeyNote from "./MisskeyNote.vue";

vi.mock("./MisskeyNoteContent.vue", () => ({ default: { inheritAttrs: false, render: () => null } }));
vi.mock("./PostActionDropdown.vue", () => ({ default: { inheritAttrs: false, render: () => null } }));

const original = {
  id: "original",
  createdAt: "2026-10-01T00:00:00.000Z",
  text: "Original",
  renoteId: null,
  repliesCount: 7,
  renoteCount: 12,
  reactions: {},
  reactionEmojis: {},
} as Note;

async function render(post: Note, canOpenThread = false) {
  const app = createSSRApp(MisskeyNote, { post, emojis: [], lineStyle: "all", hideCw: false, showReactions: false });
  if (canOpenThread) app.provide(openPostThreadKey, vi.fn());
  const html = await renderToString(app);
  return html.replace(/\s+/g, " ");
}

describe("Misskey note counts in the timeline", () => {
  it("offers a separate way to recheck an unconfirmed reaction even when the note has no reactions", async () => {
    const app = createSSRApp(MisskeyNote, {
      post: original,
      lineStyle: "all",
      hideCw: false,
      reactionUnconfirmed: true,
    });
    const html = await renderToString(app);
    expect(html).toContain("リアクションの送信結果を確認できません");
    expect(html).toContain("再確認");
  });

  it("displays the counts with icon-only labels that remain accessible", async () => {
    const html = await render(original);
    expect(html).toContain('aria-label="返信 7件"');
    expect(html).toContain('aria-label="Renote・引用 合計12件"');
    expect(html).toMatch(/<span class="count"[^>]*>7<\/span>/);
    expect(html).toMatch(/<span class="count"[^>]*>12<\/span>/);
    expect(html).not.toMatch(/>\s*(返信|Renote・引用)\s*<span class="count"/);
    expect(html).toContain('title="Renoteと引用の合計"');
  });

  it("displays zero counts without hiding them", async () => {
    const html = await render({ ...original, repliesCount: 0, renoteCount: 0 });
    expect(html).toContain('aria-label="返信 0件"');
    expect(html).toContain('aria-label="Renote・引用 合計0件"');
    expect(html.match(/<span class="count"[^>]*>0<\/span>/g)).toHaveLength(2);
  });

  it("offers the Renote list even when the aggregate is zero", async () => {
    const html = await render({ ...original, renoteCount: 0 }, true);
    expect(html).toMatch(/<button[^>]*aria-label="Renote・引用を表示（0件）"/);
  });

  it("does not invent counts when the API omits them", async () => {
    const html = await render({ ...original, repliesCount: undefined, renoteCount: undefined } as unknown as Note);
    expect(html).not.toContain('class="note-stats"');
  });

  it("displays the referenced note's counts on a pure Renote", async () => {
    const html = await render({
      ...original,
      id: "shared",
      text: null,
      renoteId: "original",
      renote: original,
      repliesCount: 0,
      renoteCount: 0,
    });
    expect(html).toContain('aria-label="返信 7件"');
    expect(html).toContain('aria-label="Renote・引用 合計12件"');
  });

  it("displays a CW-only quote's counts without mixing in the original counts", async () => {
    const html = await render({
      ...original,
      id: "quoted",
      text: null,
      cw: "Spoiler",
      renoteId: "original",
      renote: original,
      repliesCount: 2,
      renoteCount: 4,
    });
    expect(html).toContain('aria-label="返信 2件"');
    expect(html).toContain('aria-label="Renote・引用 合計4件"');
    expect(html).not.toContain('aria-label="返信 7件"');
  });
});
