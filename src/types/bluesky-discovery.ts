import type { BlueskySearchSort } from "@shared/types/bluesky";
import type { InjectionKey } from "vue";

export type BlueskyPostQuery =
  | { method: "bluesky:getCustomFeed"; feed: string }
  | { method: "bluesky:getAuthorFeed"; actor: string }
  | { method: "bluesky:searchPosts"; query: string; sort: BlueskySearchSort };

export type BlueskyAuthor = { did: string; name: string };

export type BlueskyDiscoveryDestination =
  { kind: "author"; author: BlueskyAuthor } | { kind: "search" } | { kind: "addFeed" };

type OpenBlueskyAuthor = (author: BlueskyAuthor, trigger: HTMLElement | null) => void;
export const openBlueskyAuthorKey: InjectionKey<OpenBlueskyAuthor | null> = Symbol("openBlueskyAuthor");
