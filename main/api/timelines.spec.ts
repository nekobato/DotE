/** Check the outgoing timeline filters without contacting a server. @module */
import { beforeEach, expect, it, vi } from "vitest";
import { misskeyGetTimelineSocial } from "./misskey";
import { mastodonGetTimelineLocal, mastodonGetTimelinePublic } from "./mastodon";

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("electron-fetch", () => ({ default: fetch }));
vi.mock("../db", () => ({ getInstanceMetaCache: vi.fn(), setInstanceMetaCache: vi.fn() }));

beforeEach(() => {
  fetch.mockReset().mockImplementation(async () => Response.json([]));
});

it.each([{}, { sinceId: "11" }, { untilId: "9" }])("keeps timeline filters on page %#", async (page) => {
  const request = { instanceUrl: "https://social.example", token: "fixture", limit: 20, ...page };
  await misskeyGetTimelineSocial(request);
  await mastodonGetTimelineLocal(request);
  await mastodonGetTimelinePublic(request);
  const [[social, options], [local], [world]] = fetch.mock.calls;
  expect(new URL(social).pathname).toBe("/api/notes/hybrid-timeline");
  expect(JSON.parse(options.body)).toEqual({ i: "fixture", limit: 20, ...page });
  expect(new URL(local).searchParams.get("local")).toBe("true");
  expect(new URL(world).searchParams.has("local")).toBe(false);
});
