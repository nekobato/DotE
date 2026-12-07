import { ref, watch } from "vue";
import { ipcInvoke } from "@/utils/ipc";
import {
  isPostResultUnresolved,
  type PostDraft,
  type PostDraftCommand,
  type PostDraftContent,
  type PostDraftContext,
  type PostDraftResult,
  type PostDraftStatus,
  type PostDraftReplies,
  type PostFailure,
} from "@shared/types/postDraft";

type Snapshot = Pick<PostDraft, "context" | "content" | "source">;

export async function postDraftRequest<Action extends PostDraftCommand["action"]>(
  command: Extract<PostDraftCommand, { action: Action }>,
): Promise<PostDraftReplies[Action]> {
  return (await ipcInvoke("post:draft", command)) as PostDraftReplies[Action];
}

const comparable = (content: PostDraftContent) =>
  JSON.stringify({
    ...content,
    attachments: content.attachments.map(({ fileDataBase64, ...item }) => item),
  });

export function usePostDraft({
  snapshot,
  restore,
}: {
  snapshot: () => Snapshot | undefined;
  restore: (draft: PostDraft) => void;
}) {
  const ready = ref(false);
  const restored = ref(false);
  const status = ref<PostDraftStatus>("editing");
  const failure = ref<PostFailure>();
  const storageError = ref("");
  const version = ref<string | null>(null);
  let generation = 0;
  let savedContent = "";
  let savedAttachments = new Set<string>();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<boolean> | undefined;

  function stopTimer() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
  }

  function reset() {
    generation += 1;
    stopTimer();
    savedContent = "";
    savedAttachments.clear();
    saving = undefined;
    ready.value = false;
    restored.value = false;
    storageError.value = "";
    status.value = "editing";
    failure.value = undefined;
    version.value = null;
  }

  async function load(context?: PostDraftContext) {
    const currentGeneration = generation;
    try {
      const draft = context ? await postDraftRequest<"load">({ action: "load", context }) : null;
      if (currentGeneration !== generation) return;
      if (draft) {
        restore(draft);
        version.value = draft.revision;
        status.value = draft.status;
        failure.value = draft.failure;
        savedAttachments = new Set(draft.content.attachments.map(({ id }) => id));
        restored.value = true;
      }
      const form = snapshot();
      savedContent = form ? comparable(form.content) : "";
      ready.value = true;
      storageError.value = "";
    } catch {
      if (currentGeneration === generation) storageError.value = "下書きを読み込めませんでした";
    }
  }

  function flush(create = false): Promise<boolean> {
    stopTimer();
    if (!ready.value) return Promise.resolve(!create);
    if (isPostResultUnresolved(status.value)) return Promise.resolve(!create);
    if (saving) return create ? saving.then((ok) => ok && flush(true)) : saving;
    const currentGeneration = generation;
    const work = async () => {
      while (generation === currentGeneration) {
        const form = snapshot();
        if (!form) return !create;
        const nextContent = comparable(form.content);
        if (nextContent === savedContent && (!create || version.value)) return true;
        try {
          const attachments = form.content.attachments.map(({ fileDataBase64, ...item }) =>
            savedAttachments.has(item.id) ? item : { ...item, fileDataBase64 },
          );
          const next = await postDraftRequest<"save">({
            ...form,
            action: "save",
            revision: version.value,
            content: { ...form.content, attachments },
          });
          if (generation !== currentGeneration) return false;
          version.value = next.revision;
          savedContent = nextContent;
          savedAttachments = new Set(attachments.map(({ id }) => id));
          storageError.value = "";
        } catch {
          if (generation === currentGeneration)
            storageError.value = "下書きを保存できませんでした。もう一度お試しください";
          return false;
        }
      }
      return false;
    };
    saving = work().finally(() => {
      if (generation === currentGeneration) saving = undefined;
    });
    return saving;
  }

  watch(snapshot, () => {
    stopTimer();
    if (ready.value && !isPostResultUnresolved(status.value)) {
      saveTimer = setTimeout(() => void flush(), 500);
    }
  });

  function applyResult(result: PostDraftResult) {
    if (result.status === "succeeded") {
      reset();
    } else {
      status.value = result.status;
      failure.value = result.status === "failed" ? result.failure : undefined;
    }
  }

  return { ready, restored, status, failure, storageError, version, reset, load, flush, applyResult };
}
