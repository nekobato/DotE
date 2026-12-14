import { beforeEach, describe, expect, it, vi } from "vitest";
import { misskeyGetNotificationUnreadCount, misskeyGetNotifications } from "./misskey";
import { mastodonGetNotificationMarker, mastodonGetNotificationUnreadCount } from "./mastodon";
import { blueskyGetNotificationUnreadCount } from "./bluesky";

const { fetch, restore, countUnreadNotifications } = vi.hoisted(() => ({
  fetch: vi.fn(),
  restore: vi.fn(),
  countUnreadNotifications: vi.fn(),
}));
vi.mock("electron-fetch", () => ({ default: fetch }));
vi.mock("../db", () => ({ getInstanceMetaCache: vi.fn(), setInstanceMetaCache: vi.fn() }));
vi.mock("../oauth/client", () => ({ getBlueskyOAuthClient: async () => ({ restore }) }));
vi.mock("../oauth/agent", () => ({ createBlueskyAgent: () => ({ countUnreadNotifications }) }));

/** Make a JSON response that also supports the request helper's error diagnostics. */
const jsonResponse = (data: unknown, init: ResponseInit = {}) => Response.json(data, init);

beforeEach(() =>
  fetch.mockReset().mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => ({ notifications: { last_read_id: "10" } }),
  }),
);

describe("notification API requests", () => {
  it("fetches Misskey notifications without marking them read", async () => {
    await misskeyGetNotifications({ instanceUrl: "https://misskey.example", token: "test", limit: 40, sinceId: "1" });
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://misskey.example/api/i/notifications");
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body)).toEqual({ i: "test", limit: 40, sinceId: "1", markAsRead: false });
  });

  it("fetches the authenticated Mastodon notification marker", async () => {
    const result = await mastodonGetNotificationMarker({ instanceUrl: "https://mastodon.example", token: "test" });
    const [url, options] = fetch.mock.calls[0];
    expect(new URL(url).pathname).toBe("/api/v1/markers");
    expect(new URL(url).searchParams.getAll("timeline[]")).toEqual(["notifications"]);
    expect(options.headers.Authorization).toBe("Bearer test");
    expect(options.method ?? "GET").toBe("GET");
    expect(result).toEqual({ notifications: { last_read_id: "10" } });
  });

  it("gets Misskey's count from the account without fetching notifications", async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ unreadNotificationsCount: 4, hasUnreadNotification: true }));
    await expect(
      misskeyGetNotificationUnreadCount({ instanceUrl: "https://misskey.example", token: "test" }),
    ).resolves.toBe(4);
    expect(fetch).toHaveBeenCalledWith(
      "https://misskey.example/api/i",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ i: "test" }) }),
    );
  });

  it("uses Mastodon's authenticated account unread count", async () => {
    fetch.mockResolvedValueOnce(jsonResponse({ count: 8 }));
    await expect(
      mastodonGetNotificationUnreadCount({ instanceUrl: "https://mastodon.example", token: "test" }),
    ).resolves.toBe(8);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://mastodon.example/api/v1/notifications/unread_count?limit=100",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer test" }) }),
    );
  });

  it("counts newer pages on Mastodon versions without the unread count endpoint", async () => {
    fetch
      .mockResolvedValueOnce(jsonResponse({ error: "not found" }, { status: 404 }))
      .mockResolvedValueOnce(jsonResponse({ notifications: { last_read_id: "10" } }))
      .mockResolvedValueOnce(
        jsonResponse([{ id: "13" }, { id: "12" }], {
          headers: { link: '<https://mastodon.example/api/v1/notifications?max_id=12>; rel="next"' },
        }),
      )
      .mockResolvedValueOnce(jsonResponse([{ id: "11" }]));

    await expect(
      mastodonGetNotificationUnreadCount({ instanceUrl: "https://mastodon.example", token: "test" }),
    ).resolves.toBe(3);
    const pages = fetch.mock.calls.slice(2).map(([url]) => new URL(url));
    expect(pages.map(({ searchParams }) => searchParams.get("since_id"))).toEqual(["10", "10"]);
    expect(pages.map(({ searchParams }) => searchParams.get("max_id"))).toEqual([null, "12"]);
  });

  it("gets Bluesky's unread count using the selected account's session", async () => {
    restore.mockResolvedValueOnce({});
    countUnreadNotifications.mockResolvedValueOnce({ data: { count: 6 } });
    await expect(blueskyGetNotificationUnreadCount({ did: "did:plc:fixture" })).resolves.toBe(6);
    expect(restore).toHaveBeenCalledWith("did:plc:fixture", "auto");
    expect(countUnreadNotifications).toHaveBeenCalledWith(undefined, { signal: expect.any(AbortSignal) });
  });
});
