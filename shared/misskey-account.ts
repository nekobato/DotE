/**
 * Map authenticated Misskey profiles to local accounts without conflating the two ids.
 * @module
 */
import type { Instance, MisskeyIdentity, User } from "./types/store";
import type { MisskeyNote } from "./types/misskey";

export type MisskeyProfile = Pick<User, "name" | "avatarUrl"> & { misskey: MisskeyIdentity };
export type MisskeyAccount = MisskeyProfile & { instanceUrl: string; token: string };
export type MisskeyRegistration = MisskeyAccount & { instance: Pick<Instance, "name" | "iconUrl"> };

/** Validate both MiAuth and /api/i responses and retain only the fields needed by DotE. */
export function misskeyProfile(data: unknown): MisskeyProfile | undefined {
  if (!data || typeof data !== "object") return;
  const { id, username, name, avatarUrl, host } = data as Record<string, unknown>;
  if (typeof id !== "string" || !id.trim() || typeof username !== "string" || !username.trim()) return;
  if (host != null || (name !== null && typeof name !== "string")) return;
  if (avatarUrl != null && typeof avatarUrl !== "string") return;
  return { name: name?.trim() ? name : username, avatarUrl: avatarUrl ?? "", misskey: { id, username, name } };
}

/** A remote author or an unverified legacy profile must never enable the delete action. */
export function ownsMisskeyNote(
  user: User | undefined,
  instance: Instance | undefined,
  note: Pick<MisskeyNote, "userId" | "user">,
): boolean {
  return Boolean(
    instance?.type === "misskey" &&
    user?.instanceId === instance.id &&
    user.misskey?.id &&
    !note.user.host &&
    note.userId === user.misskey.id,
  );
}
