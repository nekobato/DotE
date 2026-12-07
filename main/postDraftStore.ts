import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AppBskyFeedPost } from "@atproto/api";
import {
  postDraftContextKey,
  type DraftAttachment,
  type PostDraft,
  type PostDraftContext,
  type PostDraftSummary,
  type PostRequest,
} from "../shared/types/postDraft";

export type PostAttempt = { id: string; instanceUrl: string } & (
  | { request: Exclude<PostRequest, { platform: "bluesky" }> }
  | { did: string; request: Extract<PostRequest, { platform: "bluesky" }>; record: AppBskyFeedPost.Record }
);

export type StoredPostDraft = PostDraft & { attempt?: PostAttempt };

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const fileName = (id: string) => "attachment-" + id;
const validAttachmentId = (id: string) => /^[a-z0-9-]{1,80}$/i.test(id);

function draftDirectory(root: string, context: PostDraftContext) {
  return join(root, createHash("sha256").update(postDraftContextKey(context)).digest("hex"));
}

async function readManifest(directory: string): Promise<StoredPostDraft | null> {
  try {
    return JSON.parse(await readFile(join(directory, "draft.json"), "utf8")) as StoredPostDraft | null;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

async function atomicWrite(directory: string, name: string, content: Buffer | string) {
  const tmp = join(directory, randomUUID() + ".tmp");
  try {
    await writeFile(tmp, content, { mode: 0o600, flag: "wx", flush: true });
    await rename(tmp, join(directory, name));
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

export function summarizePostDraft(draft: StoredPostDraft): PostDraftSummary {
  const { context, platform, revision, updatedAt, excerpt, status, source } = draft;
  return { context, platform, revision, updatedAt, excerpt, status, source };
}

export function createPostDraftStore(root: string) {
  const read = (context: PostDraftContext) => readManifest(draftDirectory(root, context));

  const list = async () => {
    let names: string[];
    try {
      names = await readdir(root);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }

    const drafts = await Promise.all(
      names.filter((name) => /^[a-f0-9]{64}$/.test(name)).map((name) => readManifest(join(root, name))),
    );
    return drafts.filter((draft): draft is StoredPostDraft => draft !== null);
  };

  const loadAttachments = async (draft: StoredPostDraft): Promise<DraftAttachment[]> => {
    const directory = draftDirectory(root, draft.context);
    return Promise.all(
      draft.content.attachments.map(async (item) => {
        if (!validAttachmentId(item.id)) return item;
        try {
          const bytes = await readFile(join(directory, fileName(item.id)));
          if (bytes.length === item.size) return { ...item, fileDataBase64: bytes.toString("base64") };
        } catch (error) {
          // The rest of the draft can still be restored when an attachment is unreadable.
        }
        return item;
      }),
    );
  };

  const write = async (draft: StoredPostDraft) => {
    const directory = draftDirectory(root, draft.context);
    const ids = new Set<string>();
    for (const item of draft.content.attachments) {
      if (!validAttachmentId(item.id) || ids.has(item.id)) throw new Error("添付ファイルの識別子が無効です");
      ids.add(item.id);
    }

    await mkdir(directory, { recursive: true, mode: 0o700 });
    const previous = await readManifest(directory);
    const previousIds = new Set(previous?.content.attachments.map(({ id }) => id));
    const attachments: DraftAttachment[] = [];
    for (const { fileDataBase64, ...item } of draft.content.attachments) {
      if (!previousIds.has(item.id)) {
        if (fileDataBase64 === undefined) throw new Error("添付ファイルの保存データがありません");
        const bytes = Buffer.from(fileDataBase64, "base64");
        if (bytes.length !== item.size) throw new Error("添付ファイルの保存データが無効です");
        await atomicWrite(directory, fileName(item.id), bytes);
      }
      attachments.push(item);
    }
    await atomicWrite(
      directory,
      "draft.json",
      JSON.stringify({ ...draft, content: { ...draft.content, attachments } }),
    );

    // Publish the manifest first so an interrupted write never removes files from the previous revision.
    await readdir(directory)
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith("attachment-") && !ids.has(name.slice("attachment-".length)))
            .map((name) => rm(join(directory, name), { force: true })),
        ),
      )
      .catch(() => {});
  };

  const erase = async (context: PostDraftContext) => {
    const directory = draftDirectory(root, context);
    await atomicWrite(directory, "draft.json", "null");
    await rm(directory, { force: true, recursive: true }).catch(() => {});
  };

  return { read, list, loadAttachments, write, erase };
}
