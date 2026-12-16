/** Resolve the displayed Misskey note and manage its view's lifetime. */
import { computed, watch, type ComputedRef, type Ref } from "vue";
import type { MisskeyNote, MisskeyNoteProps, PostType, RenoteType } from "@shared/types/misskey";
import { note as misskeyNote } from "misskey-js";
import { nanoid } from "nanoid/non-secure";
import { parseMisskeyAttachments, resolveMisskeyNote } from "@/utils/misskey";
import { ipcSend } from "@/utils/ipc";

/** Derive display data and an optional subscription for a note component. */
export function useMisskeyNote(post: ComputedRef<MisskeyNote> | Ref<MisskeyNote> | MisskeyNote) {
  const postRef = computed(() => {
    if (typeof post === "object" && "value" in post) {
      return post.value;
    }
    return post as MisskeyNote;
  });

  const postType = computed((): PostType => {
    const currentPost = postRef.value;
    if (currentPost.renoteId != null) {
      return misskeyNote.isPureRenote(currentPost) ? "renote" : "quote";
    } else if (currentPost.replyId) {
      return "reply";
    } else {
      return "note";
    }
  });

  const renoteType = computed((): RenoteType => {
    return misskeyNote.isPureRenote(postRef.value) ? "renoted" : "quoted";
  });

  const displayNote = computed(() => resolveMisskeyNote(postRef.value));

  const postAttachments = computed(() => {
    return parseMisskeyAttachments(postRef.value);
  });

  /** Release the exact view previously acquired, even if this component is reused. */
  const setupStreamSubscription = (
    props: Pick<MisskeyNoteProps, "currentUserId" | "currentInstanceUrl" | "subscribeToUpdates">,
  ) => {
    watch(
      [
        () => props.subscribeToUpdates,
        () => props.currentUserId,
        () => props.currentInstanceUrl,
        () => displayNote.value.id,
      ],
      ([enabled, userId, instanceUrl, postId], _, onCleanup) => {
        if (!enabled || !userId || !instanceUrl || !postId) return;
        const subscription = { userId, instanceUrl, postId, subscriptionId: nanoid() };
        ipcSend("stream:sub-note", subscription);
        onCleanup(() => ipcSend("stream:unsub-note", subscription));
      },
      { immediate: true },
    );
  };

  return {
    postType,
    renoteType,
    displayNote,
    postAttachments,
    setupStreamSubscription,
  };
}
