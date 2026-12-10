import { expect, it } from "vitest";
import type { MastodonToot } from "@/types/mastodon";
import { replaceRefreshedMastodonStatus } from "./mastodon";

/** Build the fields that a list refresh reads and replaces. */
const status = (id: string, content: string, favourites_count = 0): MastodonToot =>
  ({ id, content, favourites_count }) as MastodonToot;

it("replaces the displayed status and its boost references while preserving unrelated rows", () => {
  const original = status("100", "Before", 2);
  const boosted = { ...status("200", ""), reblog: original };
  const neighbor = status("300", "Other post");
  const updated = status("100", "After", 9);

  const result = replaceRefreshedMastodonStatus([neighbor, boosted, original], boosted, updated);

  expect(result).toEqual([neighbor, { ...boosted, reblog: updated }, updated]);
  expect(result[0]).toBe(neighbor);
  expect(boosted.reblog).toBe(original);
});

it("leaves a replaced search result alone when a refresh from the previous result finishes", () => {
  const original = status("100", "Before");
  const newResults = [status("100", "New result")];

  expect(replaceRefreshedMastodonStatus(newResults, original, status("100", "Delayed response"))).toBe(newResults);
});
