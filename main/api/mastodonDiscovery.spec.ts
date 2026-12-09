import { beforeEach, describe, expect, it, vi } from "vitest";
import { mastodonRelationshipActions } from "../../shared/types/mastodon";
import {
  mastodonGetAccountStatuses,
  mastodonGetBookmarks,
  mastodonGetProfile,
  mastodonGetRelationship,
  mastodonReport,
  mastodonSearch,
  mastodonSetBookmark,
  mastodonSetRelationship,
} from "./mastodon";

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("electron-fetch", () => ({ default: fetch }));
vi.mock("../db", () => ({ getInstanceMetaCache: vi.fn(), setInstanceMetaCache: vi.fn() }));

const access = { instanceUrl: "https://home.example", token: "test" };
const response = (body: unknown, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json", ...headers } });

beforeEach(() => fetch.mockReset().mockImplementation(() => response([])));

describe("Mastodon discovery API", () => {
  it.each([
    ["accounts", "@nagi@remote.example", "true"],
    ["accounts", "青井ナギ", null],
    ["statuses", "https://remote.example/@nagi/42", "true"],
    ["statuses", "写真", null],
  ] as const)("searches %s for %s with the appropriate remote resolution", async (type, query, resolve) => {
    await mastodonSearch({ ...access, query, type, offset: 20 });

    const [[url, options]] = fetch.mock.calls;
    const endpoint = new URL(url);
    expect(endpoint.pathname).toBe("/api/v2/search");
    expect(endpoint.searchParams.get("q")).toBe(query);
    expect(endpoint.searchParams.get("type")).toBe(type);
    expect(endpoint.searchParams.get("resolve")).toBe(resolve);
    expect(endpoint.searchParams.get("offset")).toBe("20");
    expect(options.headers.Authorization).toBe("Bearer test");
  });

  it("loads the local account ID's profile and relationship", async () => {
    const relation = { id: "42", following: true };
    fetch.mockImplementationOnce(() => response({ id: "42" })).mockImplementationOnce(() => response([relation]));
    await expect(mastodonGetProfile({ ...access, id: "42" })).resolves.toEqual({ id: "42" });
    await expect(mastodonGetRelationship({ ...access, id: "42" })).resolves.toEqual(relation);

    expect(new URL(fetch.mock.calls[0][0]).pathname).toBe("/api/v1/accounts/42");
    const relationships = new URL(fetch.mock.calls[1][0]);
    expect(relationships.pathname).toBe("/api/v1/accounts/relationships");
    expect(relationships.searchParams.getAll("id[]")).toEqual(["42"]);
  });

  it.each(mastodonRelationshipActions)("sends %s for the selected account", async (action) => {
    await mastodonSetRelationship({ ...access, id: "42", action });
    const [[url, options]] = fetch.mock.calls;
    expect(new URL(url).pathname).toBe("/api/v1/accounts/42/" + action);
    expect(options.method).toBe("POST");
    expect(options.headers.Authorization).toBe("Bearer test");
  });

  it("attaches the status only when the user reports a post", async () => {
    await mastodonReport({ ...access, accountId: "42", statusId: "765", comment: "理由" });
    await mastodonReport({ ...access, accountId: "42" });
    const [[url, withPost], [, accountOnly]] = fetch.mock.calls;
    expect(new URL(url).pathname).toBe("/api/v1/reports");
    expect(withPost.method).toBe("POST");
    expect(JSON.parse(withPost.body)).toEqual({ account_id: "42", status_ids: ["765"], comment: "理由" });
    expect(JSON.parse(accountOnly.body)).toEqual({ account_id: "42" });
  });

  it("gets account posts and reads the next cursor", async () => {
    fetch.mockImplementationOnce(() =>
      response([{ id: "88" }], { Link: '</api/v1/accounts/42/statuses?max_id=88>; rel="next"' }),
    );
    const page = await mastodonGetAccountStatuses({ ...access, id: "42" });
    expect(new URL(fetch.mock.calls[0][0]).pathname).toBe("/api/v1/accounts/42/statuses");
    expect(page).toEqual({ posts: [{ id: "88" }], nextCursor: "88" });
  });
});

describe("Mastodon bookmarks API", () => {
  it("uses the bookmark cursor from Link and keeps the request on the connected server", async () => {
    fetch.mockImplementationOnce(() =>
      response([{ id: "post-1" }], {
        Link: '<https://another.example/api/v1/bookmarks?min_id=901>; rel="prev", <https://another.example/api/v1/bookmarks?max_id=800>; rel="next"',
      }),
    );

    const page = await mastodonGetBookmarks({ ...access, limit: 10 });
    expect(page).toEqual({ posts: [{ id: "post-1" }], nextCursor: "800" });
    await mastodonGetBookmarks({ ...access, cursor: page.nextCursor });

    const endpoint = new URL(fetch.mock.calls[1][0]);
    expect(endpoint.origin).toBe("https://home.example");
    expect(endpoint.pathname).toBe("/api/v1/bookmarks");
    expect(endpoint.searchParams.get("max_id")).toBe("800");
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get("limit")).toBe("10");
  });

  it.each([true, false])("sets bookmark state to %s", async (bookmarked) => {
    await mastodonSetBookmark({ ...access, id: "42", bookmarked });
    const [[url, options]] = fetch.mock.calls;
    expect(new URL(url).pathname).toBe("/api/v1/statuses/42/" + (bookmarked ? "bookmark" : "unbookmark"));
    expect(options.method).toBe("POST");
  });

  it("preserves the server's HTTP status for scope errors", async () => {
    fetch.mockImplementationOnce(() => new Response("Forbidden", { status: 403 }));
    await expect(mastodonGetBookmarks(access)).rejects.toMatchObject({ details: { status: 403 } });
  });
});
