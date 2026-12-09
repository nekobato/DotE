import type { ComputedRef, InjectionKey } from "vue";
import type { MastodonAccount, MastodonReportTarget } from "./mastodon";

export type MastodonDiscoveryDestination =
  { kind: "mastodonSearch" } | { kind: "mastodonProfile"; account: MastodonAccount };

type MastodonViewActions = {
  userId: ComputedRef<string | undefined>;
  isOwnAccount: (account: MastodonAccount) => boolean;
  openProfile: (account: MastodonAccount, trigger: HTMLElement | null) => void;
  openReport: (target: MastodonReportTarget) => void;
  openSettings: () => void;
};

export const mastodonViewActionsKey: InjectionKey<MastodonViewActions> = Symbol("mastodonViewActions");
