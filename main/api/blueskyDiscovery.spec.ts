import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  blueskyGetAuthorFeed,
  blueskyGetProfile,
  blueskyGetSavedFeeds,
  blueskyResolveFeed,
  blueskySearchPosts,
} from "./bluesky";

const {
  restore,
  resolveHandle,
  getPreferences,
  getFeedGenerator,
  getFeedGenerators,
  getAuthorFeed,
  getProfile,
  searchPosts,
} = vi.hoisted(() => ({
  restore: vi.fn(),
  resolveHandle: vi.fn(),
  getPreferences: vi.fn(),
  getFeedGenerator: vi.fn(),
  getFeedGenerators: vi.fn(),
  getAuthorFeed: vi.fn(),
  getProfile: vi.fn(),
  searchPosts: vi.fn(),
}));

vi.mock("../oauth/client", () => ({ getBlueskyOAuthClient: async () => ({ restore }) }));
vi.mock("../oauth/agent", () => ({
  createBlueskyAgent: () => ({
    resolveHandle,
    getAuthorFeed,
    getProfile,
    app: { bsky: { actor: { getPreferences }, feed: { getFeedGenerator, getFeedGenerators, searchPosts } } },
  }),
}));

const did = "did:plc:viewer";
const feed = "at://did:plc:creator/app.bsky.feed.generator/photos";
const otherFeed = "at://did:plc:creator/app.bsky.feed.generator/news";
const list = "at://did:plc:creator/app.bsky.graph.list/friends";

beforeEach(() => {
  vi.resetAllMocks();
  restore.mockResolvedValue({});
});

describe("Bluesky feed registration", () => {
  it("resolves a shared feed link to the canonical record URI and display name", async () => {
    resolveHandle.mockResolvedValue({ data: { did: "did:plc:creator" } });
    getFeedGenerator.mockResolvedValue({ data: { view: { uri: feed, displayName: "写真と散歩" } } });

    await expect(
      blueskyResolveFeed({ did, input: "https://bsky.app/profile/creator.example/feed/photos?ref=share" }),
    ).resolves.toEqual({ uri: feed, name: "写真と散歩" });
    expect(restore).toHaveBeenCalledWith(did, "auto");
    expect(resolveHandle).toHaveBeenCalledWith({ handle: "creator.example" });
    expect(getFeedGenerator).toHaveBeenCalledWith({ feed });
  });

  it.each([
    "https://example.org/profile/creator.example/feed/photos",
    "https://bsky.app/profile/creator.example/post/photos",
    "https://bsky.app/profile/creator.example/feed/photos%2Fother",
    list,
  ])("rejects %s before making a request", (input) => {
    expect(() => blueskyResolveFeed({ did, input })).toThrow("Blueskyのフィード共有URLを入力してください");
    expect(restore).not.toHaveBeenCalled();
  });

  it("reads legacy saved feeds in their configured order and omits lists and duplicates", async () => {
    getPreferences.mockResolvedValue({
      data: {
        preferences: [{ $type: "app.bsky.actor.defs#savedFeedsPref", pinned: [feed, list], saved: [otherFeed, feed] }],
      },
    });
    getFeedGenerators.mockResolvedValue({
      data: {
        feeds: [
          { uri: otherFeed, displayName: "News" },
          { uri: feed, displayName: "Photos" },
        ],
      },
    });
    await expect(blueskyGetSavedFeeds({ did })).resolves.toEqual([
      { uri: feed, name: "Photos" },
      { uri: otherFeed, name: "News" },
    ]);
    expect(getFeedGenerators).toHaveBeenCalledWith({ feeds: [feed, otherFeed] });
  });

  it("uses saved-feed v2 without restoring feeds removed from the older preference", async () => {
    getPreferences.mockResolvedValue({
      data: {
        preferences: [
          { $type: "app.bsky.actor.defs#savedFeedsPref", pinned: [feed], saved: [feed] },
          { $type: "app.bsky.actor.defs#savedFeedsPrefV2", items: [{ type: "timeline", value: "following" }] },
        ],
      },
    });
    await expect(blueskyGetSavedFeeds({ did })).resolves.toEqual([]);
    expect(getFeedGenerators).not.toHaveBeenCalled();
  });
});

describe("Bluesky discovery reads", () => {
  it.each([undefined, "did:plc:creator"])("reads profile %s with the viewer's session", async (actor) => {
    const requestedDid = actor ?? did;
    const profile = { did: requestedDid, handle: "profile.example", postsCount: 0 };
    getProfile.mockResolvedValue({ data: profile });

    await expect(blueskyGetProfile({ did, ...(actor ? { actor } : {}) })).resolves.toEqual(profile);
    expect(restore).toHaveBeenCalledWith(did, "auto");
    expect(getProfile).toHaveBeenCalledWith({ actor: requestedDid });
  });

  it("loads the target author's own posts and replies through the viewer's session", async () => {
    getAuthorFeed.mockResolvedValue({ data: { feed: [], cursor: "next" } });
    await expect(
      blueskyGetAuthorFeed({ did, actor: "did:plc:creator", cursor: "current", limit: 30 }),
    ).resolves.toEqual({
      feed: [],
      cursor: "next",
    });
    expect(restore).toHaveBeenCalledWith(did, "auto");
    expect(getAuthorFeed).toHaveBeenCalledWith({
      actor: "did:plc:creator",
      cursor: "current",
      limit: 30,
      filter: "posts_and_replies_only",
    });
  });

  it("adapts search results in API order and preserves the next-page cursor", async () => {
    const posts = [{ uri: "ranked-first" }, { uri: "ranked-second" }];
    searchPosts.mockResolvedValue({ data: { posts, cursor: "search-next" } });
    await expect(
      blueskySearchPosts({ did, query: "散歩", sort: "top", cursor: "search-current", limit: 20 }),
    ).resolves.toEqual({
      feed: posts.map((post) => ({ post })),
      cursor: "search-next",
    });
    expect(searchPosts).toHaveBeenCalledWith({ q: "散歩", sort: "top", cursor: "search-current", limit: 20 });
  });
});
