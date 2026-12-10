import type { AppBskyActorDefs } from "@atproto/api";
import type { BlueskySearchSort } from "@shared/types/bluesky";
import type { InjectionKey } from "vue";

export type BlueskyPostQuery =
  | { method: "bluesky:getCustomFeed"; feed: string }
  | { method: "bluesky:getAuthorFeed"; actor: string }
  | { method: "bluesky:searchPosts"; query: string; sort: BlueskySearchSort };

export type BlueskyAuthor = { did: string; name: string };

export type BlueskyDiscoveryDestination =
  | { kind: "author"; author: BlueskyAuthor }
  | { kind: "blueskyProfile"; actor: AppBskyActorDefs.ProfileViewBasic }
  | { kind: "search" }
  | { kind: "addFeed" };

type OpenBlueskyAuthor = (author: BlueskyAuthor, trigger: HTMLElement | null) => void;
export const openBlueskyAuthorKey: InjectionKey<OpenBlueskyAuthor | null> = Symbol("openBlueskyAuthor");

type OpenBlueskyProfile = (actor: AppBskyActorDefs.ProfileViewBasic, trigger: HTMLElement) => void;

/** Open an actor's profile from a post and return focus to the activating control on Back. */
export const openBlueskyProfileKey: InjectionKey<OpenBlueskyProfile | null> = Symbol("openBlueskyProfile");
