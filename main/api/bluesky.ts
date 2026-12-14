import {
  Agent,
  AppBskyActorDefs,
  AppBskyFeedGetPostThread,
  AppBskyRichtextFacet,
  AtUri,
  BlobRef,
  ComAtprotoRepoGetRecord,
  RichText,
  XRPCError,
} from "@atproto/api";
import type {
  AppBskyEmbedImages,
  AppBskyEmbedRecord,
  AppBskyEmbedRecordWithMedia,
  AppBskyFeedPost,
} from "@atproto/api";
import { isExpectedSessionError, type OAuthSession } from "@atproto/oauth-client";
import { createBlueskyAgent } from "../oauth/agent";
import { getBlueskyOAuthClient, hasBlueskyOAuthSession } from "../oauth/client";
import { ApiError, resolveUploadFileData } from "./helpers";
import { normalizeBlueskyPostLanguages } from "../../shared/bluesky-post-languages";
import { BLUESKY_RECONNECT_REQUIRED } from "../../shared/bluesky-oauth";
import type { BlueskyFeedEntry, BlueskyPostPage, BlueskySearchSort } from "../../shared/types/bluesky";

const BLUESKY_IMAGE_MAX_COUNT = 4;
const BLUESKY_IMAGE_MAX_BYTES = 1_000_000;

type BlueskyPostRef = {
  uri: string;
  cid: string;
};

type BlueskyReplyRef = {
  root: BlueskyPostRef;
  parent: BlueskyPostRef;
};

type BlueskyImageAspectRatio = {
  width: number;
  height: number;
};

type BlueskyUploadedImage = {
  blob: unknown;
  alt?: string;
  aspectRatio?: BlueskyImageAspectRatio;
};

type SerializedBlueskyBlob = {
  cid: string;
  mimeType: string;
  size: number;
};

type BlueskyImagesEmbed = AppBskyEmbedImages.Main & {
  $type: "app.bsky.embed.images";
};

type BlueskyRecordEmbed = AppBskyEmbedRecord.Main & {
  $type: "app.bsky.embed.record";
};

const reconnectRequired = () => {
  const message = "Blueskyアカウントの再接続が必要です";
  return new ApiError(message, { type: "http", status: 401, message, code: BLUESKY_RECONNECT_REQUIRED });
};

const restoreSession = async (did: string, refresh: boolean | "auto" = "auto"): Promise<OAuthSession> => {
  if (!did) throw new Error("Bluesky DID is required");
  const client = await getBlueskyOAuthClient();
  try {
    return await client.restore(did, refresh);
  } catch (error) {
    if (isExpectedSessionError(error) && !(error instanceof TypeError)) throw reconnectRequired();
    throw error;
  }
};

const withAgent = async <T>(did: string, fn: (agent: Agent, session: OAuthSession) => Promise<T>): Promise<T> => {
  const session = await restoreSession(did);
  const agent = createBlueskyAgent(session);
  try {
    return await fn(agent, session);
  } catch (error) {
    if (error instanceof XRPCError && error.status === 401) {
      const challenge = error.headers?.["www-authenticate"];
      // The SDK can return the original 401 when a refresh fails temporarily.
      if (!challenge?.includes('error="invalid_token"') || !hasBlueskyOAuthSession(did)) throw reconnectRequired();
    }
    throw error;
  }
};

export const blueskyCheckSession = async ({ did }: { did: string }) => {
  await restoreSession(did);
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null;
};

/**
 * Serialize BlobRef across IPC without relying on class prototypes surviving the round-trip.
 */
const serializeBlobRef = (blob: BlobRef): SerializedBlueskyBlob => ({
  cid: blob.ref.toString(),
  mimeType: blob.mimeType,
  size: blob.size,
});

/**
 * Ensure BlobRef serializes as the typed blob shape expected by app.bsky.feed.post.
 */
const toTypedBlobRef = (blob: BlobRef, fallbackSize = -1): BlobRef => {
  return new BlobRef(blob.ref, blob.mimeType, blob.size >= 0 ? blob.size : fallbackSize);
};

const extractCidString = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return undefined;

  const link = value.$link ?? value["/"];
  if (typeof link === "string") return link;
  return undefined;
};

/**
 * Restore a BlobRef received from renderer IPC before putting it into an ATProto record.
 */
const restoreBlobRef = (value: unknown): BlobRef => {
  if (value instanceof BlobRef) return toTypedBlobRef(value);

  const blob = BlobRef.asBlobRef(value);
  if (blob) return toTypedBlobRef(blob);

  if (!isRecord(value)) {
    throw new Error("Bluesky画像のblob参照を復元できませんでした");
  }

  if (value.original) {
    try {
      return restoreBlobRef(value.original);
    } catch {
      // Fall through and try the copied top-level fields.
    }
  }

  const mimeType = typeof value.mimeType === "string" ? value.mimeType : undefined;
  const size = typeof value.size === "number" ? value.size : -1;
  const cid = typeof value.cid === "string" ? value.cid : extractCidString(value.ref);

  if (!cid || !mimeType) {
    throw new Error("Bluesky画像のblob参照を復元できませんでした");
  }

  const blobRef = BlobRef.fromJsonRef({ cid, mimeType });
  return toTypedBlobRef(blobRef, size);
};

/** Read an actor's profile using the viewing account's authenticated session. */
export const blueskyGetProfile = async ({ did, actor = did }: { did: string; actor?: string }) => {
  return withAgent(did, async (agent) => {
    const res = await agent.getProfile({ actor });
    return res.data;
  });
};

export const blueskyGetTimeline = async ({
  did,
  cursor,
  limit = 30,
}: {
  did: string;
  cursor?: string;
  limit?: number;
}) => {
  return withAgent(did, async (agent) => {
    const res = await agent.getTimeline({ cursor, limit });
    return res.data;
  });
};

type FeedPageRequest = { did: string; cursor?: string; limit?: number };
const feedCollection = "app.bsky.feed.generator";

export const blueskyGetCustomFeed = ({ did, feed, cursor, limit }: FeedPageRequest & { feed: string }) =>
  withAgent(did, async (agent): Promise<BlueskyPostPage> => {
    const { data } = await agent.app.bsky.feed.getFeed({ feed, cursor, limit });
    return data;
  });

export const blueskyGetAuthorFeed = ({ did, actor, cursor, limit }: FeedPageRequest & { actor: string }) =>
  withAgent(did, async (agent): Promise<BlueskyPostPage> => {
    const { data } = await agent.getAuthorFeed({ actor, cursor, limit, filter: "posts_and_replies_only" });
    return data;
  });

export const blueskySearchPosts = ({
  did,
  query,
  sort,
  cursor,
  limit,
}: FeedPageRequest & { query: string; sort: BlueskySearchSort }) =>
  withAgent(did, async (agent): Promise<BlueskyPostPage> => {
    const { data } = await agent.app.bsky.feed.searchPosts({ q: query, sort, cursor, limit });
    return { feed: data.posts.map((post) => ({ post })), cursor: data.cursor };
  });

const parseFeedUri = (input: string): AtUri | undefined => {
  if (!input.startsWith("at://")) return undefined;
  try {
    const uri = new AtUri(input);
    if (
      uri.pathname === `/${feedCollection}/${uri.rkey}` &&
      /^[a-zA-Z0-9._~:-]{1,512}$/.test(uri.rkey) &&
      uri.rkey !== "." &&
      uri.rkey !== ".." &&
      !uri.search &&
      !uri.hash
    ) {
      return uri;
    }
  } catch {
    // A malformed URI is not a feed reference.
  }
};

const parseFeedReference = (value: string): AtUri | undefined => {
  const input = value.trim();
  if (input.startsWith("at://")) return parseFeedUri(input);
  try {
    const url = new URL(input);
    if (url.origin !== "https://bsky.app" || url.username || url.password) return undefined;
    const path = /^\/profile\/([^/]+)\/feed\/([^/]+)\/?$/.exec(url.pathname);
    if (path)
      return parseFeedUri(`at://${decodeURIComponent(path[1])}/${feedCollection}/${decodeURIComponent(path[2])}`);
  } catch {
    // A plain string or malformed escape is not a Bluesky share URL.
  }
};

export const blueskyResolveFeed = ({ did, input }: { did: string; input: string }) => {
  const uri = parseFeedReference(input);
  if (!uri) {
    const message = "Blueskyのフィード共有URLを入力してください";
    throw new ApiError(message, { type: "unknown", code: "InvalidBlueskyFeedUrl", message });
  }
  return withAgent(did, async (agent): Promise<BlueskyFeedEntry> => {
    const actor = uri.hostname.startsWith("did:")
      ? uri.hostname
      : (await agent.resolveHandle({ handle: uri.hostname })).data.did;
    const { data } = await agent.app.bsky.feed.getFeedGenerator({
      feed: `at://${actor}/${feedCollection}/${uri.rkey}`,
    });
    return { uri: data.view.uri, name: data.view.displayName };
  });
};

export const blueskyGetSavedFeeds = ({ did }: { did: string }) =>
  withAgent(did, async (agent): Promise<BlueskyFeedEntry[]> => {
    // The Agent convenience method can migrate preferences by writing back to the account.
    const { data } = await agent.app.bsky.actor.getPreferences({});
    const current = data.preferences.find((pref) => AppBskyActorDefs.isSavedFeedsPrefV2(pref));
    const legacy = data.preferences.find((pref) => AppBskyActorDefs.isSavedFeedsPref(pref));
    const saved = current
      ? current.items.filter((item) => item.type === "feed").map((item) => item.value)
      : [...(legacy?.pinned ?? []), ...(legacy?.saved ?? [])];
    const uris = [...new Set(saved.filter((uri) => parseFeedUri(uri)))];
    const names = new Map<string, string>();
    const batchSize = 25;
    for (let start = 0; start < uris.length; start += batchSize) {
      const result = await agent.app.bsky.feed.getFeedGenerators({ feeds: uris.slice(start, start + batchSize) });
      for (const feed of result.data.feeds) names.set(feed.uri, feed.displayName);
    }
    return uris.flatMap((uri) => {
      const name = names.get(uri);
      return name === undefined ? [] : [{ uri, name }];
    });
  });

export const blueskyGetNotifications = async ({
  did,
  cursor,
  limit = 30,
}: {
  did: string;
  cursor?: string;
  limit?: number;
}) => {
  return withAgent(did, async (agent) => {
    const res = await agent.listNotifications({ cursor, limit });
    return res.data;
  });
};

/** Read Bluesky's account-wide notification count without advancing its seen timestamp. */
export const blueskyGetNotificationUnreadCount = async ({ did }: { did: string }) => {
  return withAgent(did, async (agent) => {
    const result = await agent.countUnreadNotifications(undefined, { signal: AbortSignal.timeout(10_000) });
    return result.data.count;
  });
};

/**
 * Mark Bluesky notifications as seen up to the supplied timestamp.
 */
export const blueskyUpdateSeenNotifications = async ({ did, seenAt }: { did: string; seenAt?: string }) => {
  return withAgent(did, async (agent) => {
    return agent.updateSeenNotifications(seenAt);
  });
};

/**
 * Fetch hydrated Bluesky post views for AT URIs.
 */
export const blueskyGetPosts = async ({ did, uris }: { did: string; uris: string[] }) => {
  return withAgent(did, async (agent) => {
    const res = await agent.getPosts({ uris });
    return res.data;
  });
};

export const blueskyGetPostThread = async ({
  did,
  uri,
  depth,
  parentHeight,
}: { did: string } & AppBskyFeedGetPostThread.QueryParams) => {
  return withAgent(did, async (agent) => {
    try {
      const res = await agent.getPostThread({ uri, depth, parentHeight });
      return res.data;
    } catch (error) {
      if (!(error instanceof AppBskyFeedGetPostThread.NotFoundError)) throw error;
      throw new ApiError("Bluesky post not found", { type: "http", status: 404, message: "NotFound" });
    }
  });
};

/**
 * Upload a local image file as a Bluesky blob that can be referenced by a post embed.
 */
export const blueskyUploadImage = async ({
  did,
  filePath,
  fileDataBase64,
  fileName,
  fileType,
}: {
  did: string;
  filePath?: string;
  fileDataBase64?: string;
  fileName?: string;
  fileType?: string;
}) => {
  const contentType = fileType || "application/octet-stream";
  if (!contentType.startsWith("image/")) {
    throw new Error("Blueskyに添付できるのは画像ファイルのみです");
  }

  return withAgent(did, async (agent) => {
    const { data } = await resolveUploadFileData({
      filePath,
      fileDataBase64,
      fileName,
      fallbackFileName: "upload",
    });
    if (data.byteLength > BLUESKY_IMAGE_MAX_BYTES) {
      throw new Error("Blueskyの画像添付は1,000,000 bytes以下にしてください");
    }

    const res = await agent.uploadBlob(data, {
      encoding: contentType,
    });
    return {
      ...res.data,
      blob: serializeBlobRef(res.data.blob),
    };
  });
};

/**
 * Build an app.bsky.embed.images payload from already-uploaded image blobs.
 */
const buildImagesEmbed = (images: BlueskyUploadedImage[]): BlueskyImagesEmbed | undefined => {
  if (!images.length) return undefined;
  if (images.length > BLUESKY_IMAGE_MAX_COUNT) {
    throw new Error("Blueskyの画像添付は最大4枚までです");
  }

  return {
    $type: "app.bsky.embed.images",
    images: images.map((image) => ({
      image: restoreBlobRef(image.blob),
      alt: image.alt ?? "",
      ...(image.aspectRatio ? { aspectRatio: image.aspectRatio } : {}),
    })),
  };
};

/**
 * Build the post embed, using recordWithMedia when a quote and media coexist.
 */
const buildPostEmbed = ({
  quote,
  images,
}: {
  quote?: BlueskyPostRef;
  images?: BlueskyUploadedImage[];
}): AppBskyFeedPost.Record["embed"] | undefined => {
  const imageEmbed = buildImagesEmbed(images ?? []);
  const recordEmbed: BlueskyRecordEmbed | undefined = quote
    ? {
        $type: "app.bsky.embed.record",
        record: {
          uri: quote.uri,
          cid: quote.cid,
        },
      }
    : undefined;

  if (recordEmbed && imageEmbed) {
    return {
      $type: "app.bsky.embed.recordWithMedia",
      record: recordEmbed,
      media: imageEmbed,
    } satisfies AppBskyEmbedRecordWithMedia.Main;
  }

  return imageEmbed ?? recordEmbed;
};

type BlueskyPostInput = {
  text: string;
  replyTo?: BlueskyReplyRef;
  quote?: BlueskyPostRef;
  images?: BlueskyUploadedImage[];
  langs?: string[];
};

const buildBlueskyPostRecord = async (
  agent: Agent,
  { text, replyTo, quote, images, langs }: BlueskyPostInput,
): Promise<AppBskyFeedPost.Record> => {
  const richText = new RichText({ text });
  await richText.detectFacets(agent);
  // Unresolved handles remain plain text; an empty DID is not a valid mention.
  const facets = richText.facets
    ?.map((facet) => ({
      ...facet,
      features: facet.features.filter((feature) => !AppBskyRichtextFacet.isMention(feature) || Boolean(feature.did)),
    }))
    .filter((facet) => facet.features.length);
  const embed = buildPostEmbed({ quote, images });
  return {
    $type: "app.bsky.feed.post",
    text: richText.text,
    createdAt: new Date().toISOString(),
    ...(facets?.length ? { facets } : {}),
    ...(langs?.length ? { langs } : {}),
    ...(replyTo ? { reply: { root: { ...replyTo.root }, parent: { ...replyTo.parent } } } : {}),
    ...(embed ? { embed } : {}),
  };
};

export const blueskyCreatePost = async ({ did, ...input }: BlueskyPostInput & { did: string }) => {
  const langs = normalizeBlueskyPostLanguages(input.langs);
  return withAgent(did, async (agent) => agent.post(await buildBlueskyPostRecord(agent, { ...input, langs })));
};

export const prepareBlueskyPost = async (did: string, input: BlueskyPostInput) => {
  const langs = normalizeBlueskyPostLanguages(input.langs);
  return withAgent(did, (agent) => buildBlueskyPostRecord(agent, { ...input, langs }));
};

export const publishBlueskyPost = (did: string, rkey: string, record: AppBskyFeedPost.Record) =>
  withAgent(did, async (agent) => {
    const result = await agent.com.atproto.repo.createRecord(
      { repo: did, collection: "app.bsky.feed.post", rkey, record },
      { signal: AbortSignal.timeout(30_000) },
    );
    return result.data;
  });

export const readPublishedBlueskyRecord = (did: string, rkey: string) =>
  withAgent(did, async (agent) => {
    try {
      const result = await agent.com.atproto.repo.getRecord(
        { repo: did, collection: "app.bsky.feed.post", rkey },
        { signal: AbortSignal.timeout(10_000) },
      );
      return result.data;
    } catch (error) {
      if (error instanceof ComAtprotoRepoGetRecord.RecordNotFoundError) return null;
      throw error;
    }
  });

/**
 * Create a native Bluesky repost record for the authenticated account.
 */
export const blueskyCreateRepost = async ({ did, uri, cid }: { did: string; uri: string; cid: string }) => {
  return withAgent(did, async (agent) => {
    const res = await agent.repost(uri, cid);
    return res;
  });
};

export const blueskyLike = async ({ did, uri, cid }: { did: string; uri: string; cid: string }) => {
  return withAgent(did, async (agent) => {
    const res = await agent.like(uri, cid);
    return res;
  });
};

export const blueskyDeleteLike = async ({ did, uri }: { did: string; uri: string }) => {
  return withAgent(did, async (agent) => {
    await agent.deleteLike(uri);
    return;
  });
};

/**
 * Delete a Bluesky post record owned by the authenticated account.
 */
export const blueskyDeletePost = async ({ did, uri }: { did: string; uri: string }) => {
  return withAgent(did, async (agent) => {
    await agent.deletePost(uri);
    return;
  });
};

/**
 * Delete a Bluesky repost record owned by the authenticated account.
 */
export const blueskyDeleteRepost = async ({ did, uri }: { did: string; uri: string }) => {
  return withAgent(did, async (agent) => {
    await agent.deleteRepost(uri);
    return;
  });
};
