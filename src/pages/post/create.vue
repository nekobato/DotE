<script setup lang="ts">
import DoteAlert from "@/components/common/DoteAlert.vue";
import DoteButton from "@/components/common/DoteButton.vue";
import BlueskyPost from "@/components/PostItem/BlueskyPost.vue";
import MastodonToot from "@/components/PostItem/MastodonToot.vue";
import MisskeyNote from "@/components/PostItem/MisskeyNote.vue";
import EmojiPicker from "@/components/EmojiPicker.vue";
import { postDraftRequest, usePostDraft } from "@/composables/usePostDraft";
import { usePostSubmitShortcut } from "@/composables/usePostSubmitShortcut";
import type { BlueskyPost as BlueskyPostType } from "@/types/bluesky";
import type { MastodonToot as MastodonTootType, MediaAttachment as MastodonMediaAttachment } from "@/types/mastodon";
import { ipcInvoke, ipcSend } from "@/utils/ipc";
import { AppBskyFeedDefs } from "@atproto/api";
import type { BlobRef } from "@atproto/api";
import { Icon } from "@iconify/vue";
import type { MisskeyEntities, MisskeyNote as MisskeyNoteType } from "@shared/types/misskey";
import type { Instance, Settings, Timeline, User } from "@shared/types/store";
import { ElAvatar, ElInput } from "element-plus";
import { computed, nextTick, onBeforeUnmount, onMounted, PropType, reactive, ref, watch } from "vue";
import {
  isPostResultUnresolved,
  postDraftContextKey,
  type PostComposerPayload,
  type PostDraftContext,
  type PostDraftResult,
  type PostDraftSummary,
  type PostFailure,
  type PostRequest,
} from "@shared/types/postDraft";
import type { ApiInvokeResult } from "@shared/types/ipc";
import { mastodonVisibilities, type MastodonVisibility } from "@shared/types/mastodon";
import { normalizeBlueskyPostLanguages } from "@shared/bluesky-post-languages";
import { createMisskeyPollDraft, normalizeMisskeyPoll } from "@shared/misskey-poll";
import MisskeyPollEditor from "@/components/misskey/MisskeyPollEditor.vue";
import { resolveMisskeyNote } from "@/utils/misskey";

type UploadStatus = "ready" | "uploading" | "processing" | "uploaded" | "failed";

type BlueskyImageAspectRatio = {
  width: number;
  height: number;
};

type BlueskyCreateRecordResult = {
  uri: string;
  cid: string;
};

type AttachmentItem = {
  id: string;
  name: string;
  fileDataBase64?: string;
  size: number;
  type: string;
  previewUrl?: string;
  status: UploadStatus;
  fileId?: string;
  mediaId?: string;
  blob?: BlobRef;
  altText?: string;
  savedMastodonDescription?: string;
  aspectRatio?: BlueskyImageAspectRatio;
  error?: string;
};

type MastodonGetMediaResult =
  | {
      state: "processed";
      media: MastodonMediaAttachment;
    }
  | {
      state: "processing";
      media?: MastodonMediaAttachment;
    };

type TextInputRef = {
  focus?: () => void;
  textarea?: HTMLTextAreaElement | null;
};

const submitTextMap = {
  note: "Note",
  renote: "Renote",
  quote: "Quote",
  reply: "Reply",
  toot: "Toot",
  boost: "Boost",
  post: "Post",
  repost: "Repost",
};

const BLUESKY_IMAGE_MAX_COUNT = 4;
const BLUESKY_IMAGE_MAX_BYTES = 1_000_000;
const MASTODON_MEDIA_PROCESSING_TIMEOUT_MS = 120_000;
const MASTODON_MEDIA_PROCESSING_RETRY_DELAYS_MS = [1_000, 2_000, 3_000, 5_000] as const;
const imageExtensionMimeTypes: Record<string, string> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  tif: "image/tiff",
  tiff: "image/tiff",
  webp: "image/webp",
};
const imageMimeTypeExtensions: Record<string, string> = {
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/tiff": "tiff",
  "image/webp": "webp",
};

const props = defineProps({
  data: {
    type: Object as PropType<PostComposerPayload>,
    required: true,
  },
});

const emit = defineEmits<{ openDraft: [payload: PostComposerPayload] }>();
const state = reactive({
  user: undefined as User | undefined,
  accounts: [] as { id: string; label: string }[],
  timeline: undefined as Timeline | undefined,
  instance: undefined as Instance | undefined,
  settings: undefined as Settings | undefined,
  post: {
    isSending: false,
    error: "",
  },
});
const text = ref("");
const textCw = ref("");
const showEmojiPicker = ref(false);
const showMisskeyOptions = ref(false);
const showMastodonOptions = ref(false);
const hasMisskeyPoll = ref(false);
const misskeyPollDraft = ref(createMisskeyPollDraft());
const misskeyPollError = ref("");
const misskeyPollEditorRef = ref<{ $el: HTMLFieldSetElement } | null>(null);
const emojiPickerRef = ref<{
  focusSearch: () => void;
  resetSearch: () => void;
} | null>(null);
const textInputRef = ref<TextInputRef | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
const attachments = ref<AttachmentItem[]>([]);
const pendingAttachmentReads = ref(0);
const attachmentReads = new Set<Promise<void>>();
let postContextRequestId = 0;
let composerGeneration = 0;
let disposed = false;

const captureComposerOperation = () => ({
  generation: composerGeneration,
  payload: props.data,
  user: state.user
    ? { ...state.user, ...(state.user.blueskySession ? { blueskySession: { ...state.user.blueskySession } } : {}) }
    : undefined,
  instance: state.instance ? { ...state.instance } : undefined,
  timelineId: props.data.timelineId ?? state.timeline?.id,
  userId: props.data.userId ?? state.user?.id,
});
type ComposerOperation = ReturnType<typeof captureComposerOperation>;
const isCurrentOperation = (operation: ComposerOperation): boolean =>
  !disposed &&
  operation.generation === composerGeneration &&
  operation.payload === props.data &&
  operation.user?.id === state.user?.id &&
  operation.user?.instanceId === state.user?.instanceId &&
  operation.user?.token === state.user?.token &&
  operation.instance?.id === state.instance?.id &&
  operation.instance?.type === state.instance?.type &&
  operation.instance?.url === state.instance?.url &&
  operation.user?.blueskySession?.did === state.user?.blueskySession?.did;

const assertCurrentOperation = (operation: ComposerOperation) => {
  if (!isCurrentOperation(operation)) throw new Error("Composer operation was superseded");
};
const invokeComposerApi = async (operation: ComposerOperation, payload: Record<string, unknown>) => {
  assertCurrentOperation(operation);
  const result = await ipcInvoke("api", payload);
  assertCurrentOperation(operation);
  return result;
};
const misskeyVisibility = ref<"public" | "home" | "followers" | null>(null);
const misskeyLocalOnly = ref(false);
const misskeyNoExtractMentions = ref(false);
const misskeyNoExtractHashtags = ref(false);
const misskeyNoExtractEmojis = ref(false);
const misskeyNoExtractLinks = ref(false);
const mastodonVisibility = ref<MastodonVisibility | "">("");
const mastodonAccountPrivacy = ref<MastodonVisibility>();
const retryBlockedReason = ref<string>();
const mastodonSensitive = ref(false);
const mastodonLanguage = ref("");
const mastodonLanguageError = ref("");
const mastodonLanguageInputRef = ref<HTMLInputElement | null>(null);
const blueskyLanguages = ref("");
const blueskyLanguageError = ref("");
const blueskyLanguageInputRef = ref<HTMLInputElement | null>(null);
const postFontStyle = computed(() => ({
  ...(state.settings?.font.family ? { fontFamily: state.settings.font.family } : {}),
}));
const canUseEmojiPicker = computed(() => state.instance?.type === "misskey" && (props.data.emojis?.length ?? 0) > 0);
const canUseAttachments = computed(
  () => state.instance?.type === "misskey" || state.instance?.type === "mastodon" || state.instance?.type === "bluesky",
);
const canUseMisskeyOptions = computed(() => state.instance?.type === "misskey");
const attachmentAccept = computed(() => (state.instance?.type === "bluesky" ? "image/*" : undefined));
const hasUploadingAttachments = computed(() =>
  attachments.value.some((item) => item.status === "uploading" || item.status === "processing"),
);
const hasFailedAttachments = computed(() => attachments.value.some((item) => item.status === "failed"));
const uploadedMisskeyFileIds = computed(() =>
  attachments.value.filter((item) => item.status === "uploaded" && item.fileId).map((item) => item.fileId as string),
);
const uploadedMastodonMediaIds = computed(() =>
  attachments.value.filter((item) => item.status === "uploaded" && item.mediaId).map((item) => item.mediaId as string),
);
const uploadedBlueskyImages = computed(() =>
  attachments.value
    .filter((item) => item.status === "uploaded" && item.blob)
    .map((item) => ({
      blob: item.blob as BlobRef,
      alt: item.altText ?? "",
      ...(item.aspectRatio ? { aspectRatio: item.aspectRatio } : {}),
    })),
);
const hasAttachments = computed(() => attachments.value.length > 0);
const isBoostMode = computed(() => props.data.mode === "boost");
const isReplyMode = computed(() => props.data.mode === "reply");

const boostTargetId = computed(() => {
  if (!isBoostMode.value) return undefined;
  const target = props.data.post as MastodonTootType | undefined;
  return target?.id;
});

const misskeyReplyTarget = computed(() => {
  if (!isReplyMode.value) return null;
  if (state.instance?.type !== "misskey") return null;
  return props.data.post as MisskeyNoteType | null;
});

/** Direct replies are addressed only to the displayed author, including after draft restore. */
const isSpecifiedReply = computed(() => misskeyReplyTarget.value?.visibility === "specified");
const specifiedRecipient = computed(() => {
  const note = misskeyReplyTarget.value;
  if (!isSpecifiedReply.value || !note?.userId || note.user?.id !== note.userId || !note.user.username) return;
  return { id: note.userId, account: "@" + note.user.username + (note.user.host ? "@" + note.user.host : "") };
});

const mastodonReplyTarget = computed(() => {
  if (!isReplyMode.value) return null;
  if (state.instance?.type !== "mastodon") return null;
  return props.data.post as MastodonTootType | null;
});

const audienceNames: Record<MastodonVisibility, string> = {
  public: "公開",
  unlisted: "未収載",
  private: "フォロワーのみ",
  direct: "メンションした相手のみ",
};
const isMastodonReply = computed(() => isReplyMode.value && state.instance?.type === "mastodon");
const replyRecipient = computed(() => {
  const acct = mastodonReplyTarget.value?.account?.acct;
  return acct ? `@${acct}` : "返信相手";
});
const parentVisibility = computed(() =>
  mastodonVisibilities.find((value) => value === mastodonReplyTarget.value?.visibility),
);
const needsReplyAudience = computed(() => isMastodonReply.value && parentVisibility.value !== "public");

/** Only an unlisted parent needs a lookup: Mastodon account defaults stop at followers-only. */
const loadReplyPrivacy = async (operation: ComposerOperation) => {
  if (parentVisibility.value !== "unlisted" || !operation.user?.token || !operation.instance?.url) return;
  try {
    const result = await invokeComposerApi(operation, {
      method: "mastodon:getAccount",
      instanceUrl: operation.instance.url,
      token: operation.user.token,
    });
    if (result.ok && isCurrentOperation(operation)) {
      mastodonAccountPrivacy.value = mastodonVisibilities.find((value) => value === result.data?.source?.privacy);
    }
  } catch {
    // An explicit selection is required if the default is unavailable.
  }
};

/** Keep automatic choices out of saved user preferences and resolve old drafts with an empty selection. */
const replyAudience = computed(() => {
  const parent = parentVisibility.value;
  if (parent === "private" || parent === "direct") return parent;
  if (parent !== "unlisted" || !mastodonAccountPrivacy.value) return "";
  return mastodonAccountPrivacy.value === "public" ? parent : mastodonAccountPrivacy.value;
});
const selectedAudience = computed<MastodonVisibility | "">({
  get: () => (retryBlockedReason.value ? "" : mastodonVisibility.value || replyAudience.value),
  set: (value) => {
    mastodonVisibility.value = value;
  },
});

/** Require a deliberate decision when the reply would have a broader audience. */
const confirmReplyAudience = () => {
  const target = mastodonReplyTarget.value;
  const limit = replyAudience.value || parentVisibility.value;
  const choice = selectedAudience.value;
  if (!target || !limit || !choice || mastodonVisibilities.indexOf(choice) >= mastodonVisibilities.indexOf(limit))
    return true;
  return window.confirm(
    `${replyRecipient.value} への返信の公開範囲を「${audienceNames[limit]}」から「${audienceNames[choice]}」に広げて送信しますか？`,
  );
};

const blueskyReplyTarget = computed(() => {
  if (!isReplyMode.value) return null;
  if (state.instance?.type !== "bluesky") return null;
  const target = props.data.post as BlueskyPostType | null;
  if (!target) return null;
  return { post: target } as AppBskyFeedDefs.FeedViewPost;
});

const blueskyReplyTo = computed(() => {
  if (!isReplyMode.value || state.instance?.type !== "bluesky") return undefined;
  if (props.data.blueskyReplyTo) return props.data.blueskyReplyTo;
  const target = props.data.post as BlueskyPostType | undefined;
  if (!target) return undefined;
  return {
    root: { uri: target.uri, cid: target.cid },
    parent: { uri: target.uri, cid: target.cid },
  };
});

const replyToId = computed(() => {
  if (!isReplyMode.value) return undefined;
  if (state.instance?.type === "misskey") {
    return props.data.replyToId ?? (misskeyReplyTarget.value?.id || undefined);
  }
  if (state.instance?.type === "mastodon") {
    return props.data.replyToId ?? (mastodonReplyTarget.value?.id || undefined);
  }
  return props.data.replyToId;
});

const handleApiResult = <T,>(result: ApiInvokeResult<T>, message: string): T | undefined => {
  if (!result.ok) {
    state.post.error = message;
    console.error(message, result.error);
    return undefined;
  }
  return result.data;
};

/**
 * Infer a MIME type from a file extension when clipboard data omits file.type.
 */
const inferFileTypeFromName = (fileName: string): string | undefined => {
  const extension = fileName.split(".").pop()?.toLowerCase();
  if (!extension) return undefined;
  return imageExtensionMimeTypes[extension];
};

/**
 * Resolve the best MIME type available for upload and local validation.
 */
const resolveAttachmentFileType = (file: File): string => {
  return file.type || inferFileTypeFromName(file.name) || "application/octet-stream";
};

/**
 * Resolve a stable upload filename for clipboard images that do not carry a name.
 */
const resolveAttachmentFileName = (file: File, fileType: string): string => {
  if (file.name) return file.name;
  const extension = imageMimeTypeExtensions[fileType] ?? "bin";
  return `pasted-image.${extension}`;
};

/**
 * Check whether a File represents an image, including clipboard files with empty MIME type.
 */
const isImageFile = (file: File): boolean => {
  return resolveAttachmentFileType(file).startsWith("image/");
};

/**
 * Resolve the timeline that should own the current post-window payload.
 */
const resolvePostTimeline = (timelines: Timeline[]): Timeline | undefined => {
  if (props.data.timelineId) {
    return timelines.find((timeline) => timeline.id === props.data.timelineId);
  }

  if (props.data.userId) {
    return (
      timelines.find((timeline) => timeline.userId === props.data.userId && timeline.available) ??
      timelines.find((timeline) => timeline.userId === props.data.userId)
    );
  }

  return timelines.find((timeline) => timeline.available);
};

/**
 * Resolve the user that should be used as the posting account.
 */
const resolvePostUser = (users: User[], timeline?: Timeline): User | undefined => {
  const userId = props.data.userId ?? timeline?.userId;
  if (!userId) return undefined;
  return users.find((user) => user.id === userId);
};

/**
 * Refresh the post-window account, timeline, instance, and settings from persisted state.
 */
const loadPostContext = async () => {
  const requestId = ++postContextRequestId;
  const [users, timelines, instances, settings] = await Promise.all([
    ipcInvoke("db:get-users"),
    ipcInvoke("db:get-timeline-all"),
    ipcInvoke("db:get-instance-all"),
    ipcInvoke("settings:all"),
  ]);

  if (requestId !== postContextRequestId) return;

  const timeline = resolvePostTimeline(timelines);
  const user = resolvePostUser(users, timeline);
  state.settings = settings;
  state.accounts = users.map(({ id, name, instanceId }) => ({
    id,
    label:
      name + "@" + (instances.find((instance) => instance.id === instanceId)?.url.replace(/^https?:\/\//, "") ?? ""),
  }));
  state.timeline = timeline;
  state.user = user;
  state.instance = instances.find((instance) => instance.id === user?.instanceId);
};

const mastodonToot = computed(() => {
  if (state.instance?.type === "mastodon" && props.data.post) {
    const target = props.data.post as MastodonTootType;
    const original = target.reblog ?? target;
    const boosterAccount = {
      ...original.account,
      display_name: state.user?.name ?? original.account.display_name,
      avatar: state.user?.avatarUrl ?? original.account.avatar,
      url: original.account.url,
    } as MastodonTootType["account"];

    return {
      ...original,
      id: target.id ?? original.id,
      account: boosterAccount,
      reblog: original,
      media_attachments: original.media_attachments ?? [],
      sensitive: Boolean(original.sensitive),
      favourited: Boolean(original.favourited),
      favourites_count: original.favourites_count ?? 0,
    } as MastodonTootType;
  }
  return null;
});

const misskeyNote = computed(() => {
  if (state.instance?.type === "misskey" && !isReplyMode.value) {
    const renotePost = props.data.post as MisskeyNoteType;
    return {
      text: text.value,
      ...(hasMisskeyPoll.value
        ? {
            poll: {
              multiple: misskeyPollDraft.value.multiple,
              expiresAt: misskeyPollDraft.value.expiredAfter
                ? new Date(Date.now() + misskeyPollDraft.value.expiredAfter).toISOString()
                : null,
              choices: misskeyPollDraft.value.choices.map((choice) => ({ text: choice, votes: 0, isVoted: false })),
            },
          }
        : {}),
      user: {
        name: state.user?.name,
        host: state.instance?.url,
        avatarUrl: state.user?.avatarUrl,
      },
      renote: renotePost ? resolveMisskeyNote(renotePost) : null,
    } as MisskeyNoteType;
  }
  return null;
});

const blueskyPost = computed(() => {
  if (state.instance?.type === "bluesky" && state.user) {
    const quotePost = props.data.post as BlueskyPostType;
    const mockPost: AppBskyFeedDefs.FeedViewPost = {
      post: {
        uri: "",
        cid: "",
        author: {
          did: state.user.blueskySession?.did || "",
          handle: state.user.name || "",
          displayName: state.user.name || "",
          avatar: state.user.avatarUrl,
        },
        record: {
          text: text.value,
          createdAt: new Date().toISOString(),
          $type: "app.bsky.feed.post",
        },
        likeCount: 0,
        repostCount: 0,
        indexedAt: new Date().toISOString(),
        viewer: {},
      },
    };

    // Add embed if we're quoting a post.
    if (quotePost && !isReplyMode.value) {
      mockPost.post.embed = {
        $type: "app.bsky.embed.record#view",
        record: {
          $type: "app.bsky.embed.record#viewRecord",
          uri: quotePost.uri,
          cid: quotePost.cid,
          author: quotePost.author,
          value: quotePost.record,
          indexedAt: quotePost.indexedAt,
          labels: quotePost.labels,
        },
      };
    }

    return mockPost;
  }
  return null;
});

const submitType = computed(() => {
  if (state.instance?.type === "misskey") {
    if (isReplyMode.value) {
      return "reply";
    }
    if (misskeyNote.value?.renote) {
      return text.value || hasAttachments.value || hasMisskeyPoll.value ? "quote" : "renote";
    }
    return "note";
  }
  if (state.instance?.type === "mastodon") {
    if (isBoostMode.value) {
      return "boost";
    }
    if (isReplyMode.value) {
      return "reply";
    }
    if (mastodonToot.value) {
      return "boost";
    }
    return "toot";
  }
  if (state.instance?.type === "bluesky") {
    if (isReplyMode.value) {
      return "reply";
    }
    if (props.data.post) {
      if (props.data.mode === "quote") return "quote";
      return text.value || hasAttachments.value ? "quote" : "repost";
    }
    return "post";
  }
  return "post";
});

const draftContext = computed<PostDraftContext | undefined>(() => {
  if (!state.user || !state.instance || isBoostMode.value) return;
  const owner = { userId: state.user.id, instanceId: state.instance.id };
  if (isReplyMode.value) {
    const targetId = state.instance.type === "bluesky" ? blueskyReplyTo.value?.parent.uri : replyToId.value;
    return targetId ? { ...owner, mode: "reply", targetId } : undefined;
  }
  const target = props.data.post;
  if (!target) return { ...owner, mode: "post" };
  const targetId =
    state.instance.type === "bluesky"
      ? (target as BlueskyPostType).uri
      : state.instance.type === "misskey"
        ? resolveMisskeyNote(target as MisskeyNoteType).id
        : undefined;
  return targetId ? { ...owner, mode: "quote", targetId } : undefined;
});

const draft = usePostDraft({
  snapshot: () => {
    const context = draftContext.value;
    if (!context) return;
    return {
      context,
      source: {
        post: props.data.post,
        replyToId: props.data.replyToId,
        blueskyReplyTo: props.data.blueskyReplyTo,
        timelineId: props.data.timelineId ?? state.timeline?.id,
      },
      content: {
        text: text.value,
        cw: textCw.value,
        misskey: {
          visibility: misskeyVisibility.value,
          localOnly: misskeyLocalOnly.value,
          noExtractMentions: misskeyNoExtractMentions.value,
          noExtractHashtags: misskeyNoExtractHashtags.value,
          noExtractEmojis: misskeyNoExtractEmojis.value,
          noExtractLinks: misskeyNoExtractLinks.value,
          poll: hasMisskeyPoll.value
            ? { ...misskeyPollDraft.value, choices: [...misskeyPollDraft.value.choices] }
            : null,
        },
        mastodon: {
          visibility: mastodonVisibility.value,
          sensitive: mastodonSensitive.value,
          language: mastodonLanguage.value,
        },
        blueskyLanguages: blueskyLanguages.value,
        attachments: attachments.value.map(({ id, name, type, size, altText, aspectRatio, fileDataBase64 }) => ({
          id,
          name,
          type,
          size,
          altText,
          aspectRatio,
          fileDataBase64,
        })),
      },
    };
  },
  restore: ({ content, platform, retryBlockedReason: blockedReason }) => {
    retryBlockedReason.value = blockedReason;
    const { misskey, mastodon } = content;
    text.value = content.text;
    textCw.value = content.cw;
    misskeyVisibility.value = misskey.visibility;
    misskeyLocalOnly.value = misskey.localOnly;
    misskeyNoExtractMentions.value = misskey.noExtractMentions;
    misskeyNoExtractHashtags.value = misskey.noExtractHashtags;
    misskeyNoExtractEmojis.value = misskey.noExtractEmojis;
    misskeyNoExtractLinks.value = misskey.noExtractLinks;
    hasMisskeyPoll.value = misskey.poll !== null;
    misskeyPollDraft.value = misskey.poll ?? createMisskeyPollDraft();
    mastodonVisibility.value = mastodon.visibility;
    mastodonSensitive.value = mastodon.sensitive;
    mastodonLanguage.value = mastodon.language;
    blueskyLanguages.value = content.blueskyLanguages;
    showMisskeyOptions.value =
      platform === "misskey" &&
      Boolean(
        content.cw ||
        misskey.visibility ||
        misskey.localOnly ||
        misskey.noExtractMentions ||
        misskey.noExtractHashtags ||
        misskey.noExtractEmojis ||
        misskey.noExtractLinks,
      );
    showMastodonOptions.value =
      platform === "mastodon" && Boolean(content.cw || mastodon.sensitive || mastodon.language);
    clearAttachments();
    attachments.value = content.attachments.map((item) => {
      if (item.fileDataBase64 === undefined) {
        return { ...item, status: "failed", error: "添付ファイルを読み込めませんでした。追加し直してください" };
      }
      const previewUrl = item.type.startsWith("image/")
        ? URL.createObjectURL(
            new Blob([Uint8Array.from(atob(item.fileDataBase64), (character) => character.charCodeAt(0))], {
              type: item.type,
            }),
          )
        : undefined;
      return { ...item, status: "ready", previewUrl };
    });
  },
});
const { ready: draftReady, restored: draftRestored, status: draftStatus, storageError: draftStorageError } = draft;
const showDrafts = ref(false);
const savedDrafts = ref<PostDraftSummary[]>([]);
const draftListError = ref("");
const confirmRecovery = ref<"retry" | "discard" | null>(null);
const checkingResult = ref(false);
const isUnresolved = computed(() => isPostResultUnresolved(draftStatus.value));
const isFormLocked = computed(() => !draftReady.value || state.post.isSending || isUnresolved.value);
const isRetrying = computed(() => state.post.isSending && (draftStatus.value === "failed" || isUnresolved.value));
const loadingText = computed(() =>
  hasUploadingAttachments.value ? "添付をアップロード中…" : isRetrying.value ? "再送中…" : "投稿中…",
);
const submitLabel = computed(() =>
  draftStatus.value === "failed" || draftStatus.value === "unposted" ? "再送" : submitTextMap[submitType.value],
);
const missingAttachments = computed(() => attachments.value.some((item) => item.fileDataBase64 === undefined));

const failureMessage: Record<PostFailure, string> = {
  auth: "投稿先で再接続してから再送してください",
  validation: "投稿内容や設定を確認してから再送してください",
  media: "添付ファイルを確認してから再送してください",
  "rate-limit": "時間をおいてから再送してください",
  rejected: "投稿先で投稿が拒否されました",
  preparation: "投稿の準備に失敗しました。通信状態を確認してから再送してください",
};
const unknownStatusLabel = computed(() => {
  if (checkingResult.value) return "投稿結果を確認中…";
  if (draftStatus.value === "unposted") return "投稿先に記録が見つかりませんでした";
  if (draftStatus.value === "pending" || draftStatus.value === "retrying") return "投稿結果を待っています";
  return "投稿結果を確認できません";
});

const canSubmit = computed(() => {
  if (
    !state.user ||
    !state.instance ||
    !draftReady.value ||
    state.post.isSending ||
    checkingResult.value ||
    pendingAttachmentReads.value > 0
  ) {
    return false;
  }
  if (isSpecifiedReply.value && (!specifiedRecipient.value || replyToId.value !== misskeyReplyTarget.value?.id))
    return false;
  if (draftStatus.value === "unposted") return true;
  if (isUnresolved.value || (isReplyMode.value && !draftContext.value)) return false;
  if (needsReplyAudience.value && !selectedAudience.value) return false;
  if (hasUploadingAttachments.value || missingAttachments.value) return false;
  if (hasFailedAttachments.value && draftStatus.value !== "failed") return false;

  if (
    submitType.value === "note" ||
    submitType.value === "reply" ||
    submitType.value === "toot" ||
    submitType.value === "post"
  ) {
    if (state.instance?.type === "misskey") {
      return text.value.length > 0 || hasAttachments.value || hasMisskeyPoll.value;
    }
    if (state.instance?.type === "mastodon") {
      return text.value.length > 0 || hasAttachments.value;
    }
    if (state.instance?.type === "bluesky") {
      return text.value.length > 0 || hasAttachments.value;
    }
    return text.value.length > 0;
  }
  return true;
});

const formatFileSize = (size: number) => {
  if (size < 1024) return `${size}B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)}KB`;
  return `${(size / (1024 * 1024)).toFixed(1)}MB`;
};

const updateAttachment = (id: string, updater: (item: AttachmentItem) => AttachmentItem) => {
  attachments.value = attachments.value.map((item) => (item.id === id ? updater(item) : item));
};

const createAttachmentId = () => {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
};

/**
 * Load image dimensions for Bluesky aspectRatio metadata.
 */
const loadImageAspectRatio = (previewUrl?: string): Promise<BlueskyImageAspectRatio | undefined> => {
  if (!previewUrl) return Promise.resolve(undefined);

  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      const width = image.naturalWidth;
      const height = image.naturalHeight;
      resolve(width > 0 && height > 0 ? { width, height } : undefined);
    };
    image.onerror = () => resolve(undefined);
    image.src = previewUrl;
  });
};

/**
 * Read a renderer File as base64 so pasted clipboard images can be uploaded without a filesystem path.
 */
const readFileAsBase64 = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("ファイルデータを読み込めませんでした"));
        return;
      }
      const separatorIndex = reader.result.indexOf(",");
      resolve(separatorIndex >= 0 ? reader.result.slice(separatorIndex + 1) : reader.result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("ファイルデータを読み込めませんでした"));
    reader.readAsDataURL(file);
  });
};

const clearAttachments = () => {
  attachments.value.forEach((item) => {
    if (item.previewUrl) {
      URL.revokeObjectURL(item.previewUrl);
    }
  });
  attachments.value = [];
};

/**
 * Reset composer-local state when the post window is opened for a new payload.
 */
const resetComposerState = () => {
  retryBlockedReason.value = undefined;
  text.value = "";
  textCw.value = "";
  state.post.error = "";
  state.post.isSending = false;
  showEmojiPicker.value = false;
  showMisskeyOptions.value = false;
  showMastodonOptions.value = false;
  hasMisskeyPoll.value = false;
  misskeyPollDraft.value = createMisskeyPollDraft();
  misskeyPollError.value = "";
  misskeyVisibility.value = null;
  misskeyLocalOnly.value = false;
  misskeyNoExtractMentions.value = false;
  misskeyNoExtractHashtags.value = false;
  misskeyNoExtractEmojis.value = false;
  misskeyNoExtractLinks.value = false;
  mastodonVisibility.value = "";
  mastodonSensitive.value = false;
  mastodonLanguage.value = "";
  mastodonLanguageError.value = "";
  blueskyLanguages.value = "";
  blueskyLanguageError.value = "";
  clearAttachments();
};

/**
 * Validate Bluesky's image-only attachment limits before adding a file.
 */
const validateBlueskyAttachment = (file: File): boolean => {
  if (attachments.value.length >= BLUESKY_IMAGE_MAX_COUNT) {
    state.post.error = "Blueskyの画像添付は最大4枚までです";
    return false;
  }
  if (!isImageFile(file)) {
    state.post.error = "Blueskyに添付できるのは画像ファイルのみです";
    return false;
  }
  if (file.size > BLUESKY_IMAGE_MAX_BYTES) {
    state.post.error = "Blueskyの画像添付は1,000,000 bytes以下にしてください";
    return false;
  }
  return true;
};

const uploadMisskeyFile = async (item: AttachmentItem, operation: ComposerOperation): Promise<boolean> => {
  updateAttachment(item.id, (current) => ({
    ...current,
    status: "uploading",
    error: undefined,
  }));
  try {
    const result = await invokeComposerApi(operation, {
      method: "misskey:uploadFile",
      instanceUrl: operation.instance?.url,
      token: operation.user?.token,

      fileDataBase64: item.fileDataBase64,
      fileName: item.name,
      fileType: item.type,
    });
    assertCurrentOperation(operation);
    const res = handleApiResult(result, `${state.instance?.name ?? "Misskey"} へのアップロードに失敗しました`);
    if (!res || !(res as { id?: string }).id) {
      updateAttachment(item.id, (current) => ({
        ...current,
        status: "failed",
        error: "アップロードに失敗しました",
      }));
      return false;
    }
    updateAttachment(item.id, (current) => ({
      ...current,
      status: "uploaded",
      fileId: (res as { id: string }).id,
    }));
    return true;
  } catch (error) {
    if (!isCurrentOperation(operation)) return false;
    updateAttachment(item.id, (current) => ({
      ...current,
      status: "failed",
      error: "アップロードに失敗しました",
    }));
    if (error instanceof Error) {
      state.post.error = error.message;
    } else {
      state.post.error = "アップロードに失敗しました";
    }
    return false;
  }
};

const uploadMisskeyAttachments = async (operation: ComposerOperation): Promise<boolean> => {
  const targets = attachments.value.filter((item) => item.status === "ready" || item.status === "failed");
  for (const item of targets) {
    const ok = await uploadMisskeyFile(item, operation);
    assertCurrentOperation(operation);
    if (!ok) {
      return false;
    }
  }
  return true;
};

/**
 * Check whether the attachment is still present while a cancellable Mastodon processing wait is running.
 */
const hasAttachment = (id: string): boolean => {
  return attachments.value.some((item) => item.id === id);
};

/**
 * Mark an attachment as failed and expose the same message in the composer error area.
 */
const failAttachment = (id: string, message: string) => {
  updateAttachment(id, (current) => ({
    ...current,
    status: "failed",
    error: message,
  }));
  state.post.error = message;
};

/**
 * Resolve the delay for the next Mastodon media processing poll.
 */
const resolveMastodonMediaProcessingDelay = (attempt: number): number => {
  return MASTODON_MEDIA_PROCESSING_RETRY_DELAYS_MS[
    Math.min(attempt, MASTODON_MEDIA_PROCESSING_RETRY_DELAYS_MS.length - 1)
  ];
};

/**
 * Poll a Mastodon media attachment until the processed media URL is available.
 */
const waitForMastodonMediaProcessing = async (
  itemId: string,
  mediaId: string,
  operation: ComposerOperation,
): Promise<boolean> => {
  const startedAt = Date.now();
  let attempt = 0;

  updateAttachment(itemId, (current) => ({
    ...current,
    status: "processing",
    mediaId,
    error: undefined,
  }));

  while (hasAttachment(itemId)) {
    const elapsedMs = Date.now() - startedAt;
    const remainingMs = MASTODON_MEDIA_PROCESSING_TIMEOUT_MS - elapsedMs;
    if (remainingMs <= 0) {
      failAttachment(itemId, "メディアの処理がタイムアウトしました。しばらくしてから再試行してください");
      return false;
    }

    await wait(Math.min(resolveMastodonMediaProcessingDelay(attempt), remainingMs));
    if (!isCurrentOperation(operation) || !hasAttachment(itemId)) return false;

    let result: ApiInvokeResult<unknown>;
    try {
      result = await invokeComposerApi(operation, {
        method: "mastodon:getMedia",
        instanceUrl: operation.instance?.url,
        token: operation.user?.token,
        id: mediaId,
      });
    } catch (error) {
      if (!isCurrentOperation(operation)) return false;
      failAttachment(itemId, "メディアの処理確認に失敗しました。再試行してください");
      console.error("Mastodonメディア処理確認に失敗しました", error);
      return false;
    }

    if (!isCurrentOperation(operation) || !hasAttachment(itemId)) return false;

    if (!result.ok) {
      failAttachment(itemId, "メディアの処理確認に失敗しました。再試行してください");
      console.error("Mastodonメディア処理確認に失敗しました", result.error);
      return false;
    }

    const mediaResult = result.data as MastodonGetMediaResult | null;
    if (mediaResult?.state === "processed" && mediaResult.media?.id) {
      updateAttachment(itemId, (current) => ({
        ...current,
        status: "uploaded",
        mediaId: mediaResult.media.id,
        error: undefined,
      }));
      return true;
    }

    attempt += 1;
  }

  return false;
};

const uploadMastodonMedia = async (item: AttachmentItem, operation = captureComposerOperation()): Promise<boolean> => {
  if (item.mediaId) {
    return waitForMastodonMediaProcessing(item.id, item.mediaId, operation);
  }

  updateAttachment(item.id, (current) => ({
    ...current,
    status: "uploading",
    error: undefined,
  }));
  try {
    const result = await invokeComposerApi(operation, {
      method: "mastodon:uploadMedia",
      instanceUrl: operation.instance?.url,
      token: operation.user?.token,

      fileDataBase64: item.fileDataBase64,
      fileName: item.name,
      fileType: item.type,
      description: item.altText ?? "",
    });
    assertCurrentOperation(operation);
    const res = handleApiResult(result, `${state.instance?.name ?? "Mastodon"} へのアップロードに失敗しました`);
    if (!res || !(res as { id?: string }).id) {
      updateAttachment(item.id, (current) => ({
        ...current,
        status: "failed",
        error: "アップロードに失敗しました",
      }));
      return false;
    }

    const media = res as MastodonMediaAttachment;
    updateAttachment(item.id, (current) => ({
      ...current,
      savedMastodonDescription: item.altText ?? "",
    }));
    if (media.url === null) {
      return waitForMastodonMediaProcessing(item.id, media.id, operation);
    }

    updateAttachment(item.id, (current) => ({
      ...current,
      status: "uploaded",
      mediaId: media.id,
    }));
    return true;
  } catch (error) {
    if (!isCurrentOperation(operation)) return false;
    updateAttachment(item.id, (current) => ({
      ...current,
      status: "failed",
      error: "アップロードに失敗しました",
    }));
    if (error instanceof Error) {
      state.post.error = error.message;
    } else {
      state.post.error = "アップロードに失敗しました";
    }
    return false;
  }
};

const uploadMastodonAttachments = async (operation: ComposerOperation): Promise<boolean> => {
  const targets = attachments.value.filter((item) => item.status === "ready" || item.status === "failed");
  for (const item of targets) {
    const ok = await uploadMastodonMedia(item, operation);
    assertCurrentOperation(operation);
    if (!ok) {
      return false;
    }
  }
  return true;
};

/** Save edits made after an upload succeeded but the post failed. */
const syncMastodonMediaDescriptions = async (operation: ComposerOperation): Promise<boolean> => {
  for (const item of attachments.value) {
    if (item.status !== "uploaded" || !item.mediaId) continue;
    const description = item.altText ?? "";
    if (description === item.savedMastodonDescription) continue;

    const message = `${item.name} の説明を保存できませんでした。再度投稿して再試行してください`;
    try {
      const result = await invokeComposerApi(operation, {
        method: "mastodon:updateMedia",
        instanceUrl: operation.instance?.url,
        token: operation.user?.token,
        id: item.mediaId,
        description,
      });
      assertCurrentOperation(operation);
      const media = handleApiResult<MastodonMediaAttachment>(result, message);
      if (!media?.id) throw new Error(message);
      updateAttachment(item.id, (current) => ({ ...current, savedMastodonDescription: description, error: undefined }));
    } catch (error) {
      if (!isCurrentOperation(operation)) return false;
      state.post.error = message;
      updateAttachment(item.id, (current) => ({ ...current, error: message }));
      return false;
    }
  }
  return true;
};

/**
 * Upload one image file to Bluesky and keep the returned BlobRef on the attachment.
 */
const uploadBlueskyImage = async (
  item: AttachmentItem,
  did: string,
  operation: ComposerOperation,
): Promise<boolean> => {
  updateAttachment(item.id, (current) => ({
    ...current,
    status: "uploading",
    error: undefined,
  }));
  try {
    const result = await invokeComposerApi(operation, {
      method: "bluesky:uploadImage",
      did,

      fileDataBase64: item.fileDataBase64,
      fileName: item.name,
      fileType: item.type,
    });
    assertCurrentOperation(operation);
    const res = handleApiResult(result, `${state.instance?.name ?? "Bluesky"} へのアップロードに失敗しました`);
    const blob = (res as { blob?: BlobRef } | undefined)?.blob;
    if (!blob) {
      updateAttachment(item.id, (current) => ({
        ...current,
        status: "failed",
        error: "アップロードに失敗しました",
      }));
      return false;
    }
    updateAttachment(item.id, (current) => ({
      ...current,
      status: "uploaded",
      blob,
    }));
    return true;
  } catch (error) {
    if (!isCurrentOperation(operation)) return false;
    updateAttachment(item.id, (current) => ({
      ...current,
      status: "failed",
      error: "アップロードに失敗しました",
    }));
    if (error instanceof Error) {
      state.post.error = error.message;
    } else {
      state.post.error = "アップロードに失敗しました";
    }
    return false;
  }
};

/**
 * Upload pending Bluesky image attachments in selection order.
 */
const uploadBlueskyAttachments = async (did: string, operation: ComposerOperation): Promise<boolean> => {
  const targets = attachments.value.filter((item) => item.status === "ready" || item.status === "failed");
  for (const item of targets) {
    const ok = await uploadBlueskyImage(item, did, operation);
    assertCurrentOperation(operation);
    if (!ok) {
      return false;
    }
  }
  return true;
};

const addAttachment = async (file: File, operation = captureComposerOperation()) => {
  if (!isCurrentOperation(operation)) return;
  pendingAttachmentReads.value += 1;
  try {
    if (state.instance?.type === "bluesky" && !validateBlueskyAttachment(file)) {
      return;
    }

    state.post.error = "";

    let fileDataBase64: string | undefined;
    try {
      fileDataBase64 = await readFileAsBase64(file);
      if (!isCurrentOperation(operation)) return;
    } catch (error) {
      if (!isCurrentOperation(operation)) return;
      state.post.error = error instanceof Error ? error.message : "ファイルデータを読み込めませんでした";
      return;
    }
    const fileType = resolveAttachmentFileType(file);
    const previewUrl = isImageFile(file) ? URL.createObjectURL(file) : undefined;
    const aspectRatio = await loadImageAspectRatio(previewUrl);
    if (!isCurrentOperation(operation)) {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      return;
    }
    const item: AttachmentItem = {
      id: createAttachmentId(),
      name: resolveAttachmentFileName(file, fileType),

      fileDataBase64,
      size: file.size,
      type: fileType,
      previewUrl,
      altText: "",
      aspectRatio,
      status: "ready",
    };

    attachments.value = [...attachments.value, item];
  } finally {
    if (isCurrentOperation(operation)) pendingAttachmentReads.value -= 1;
  }
};

const attachFiles = async (files: File[], operation: ComposerOperation) => {
  const work = (async () => {
    for (const file of files) await addAttachment(file, operation);
  })();
  attachmentReads.add(work);
  try {
    await work;
  } finally {
    attachmentReads.delete(work);
  }
};

const onSelectFiles = async (event: Event) => {
  const operation = captureComposerOperation();
  if (isFormLocked.value) return;
  const target = event.target as HTMLInputElement;
  const files = Array.from(target.files ?? []);
  target.value = "";
  if (!files.length) return;
  if (!canUseAttachments.value) return;

  await attachFiles(files, operation);
};

/**
 * Extract image files from a paste event's clipboard data.
 */
const extractClipboardImageFiles = (clipboardData: DataTransfer | null): File[] => {
  if (!clipboardData) return [];

  const files = Array.from(clipboardData.files).filter(isImageFile);
  if (files.length) return files;

  return Array.from(clipboardData.items)
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file))
    .filter(isImageFile);
};

/**
 * Treat pasted clipboard images as post attachments while preserving normal text paste behavior.
 */
const onPaste = async (event: ClipboardEvent) => {
  const operation = captureComposerOperation();
  if (isFormLocked.value || isBoostMode.value || !canUseAttachments.value) return;

  const imageFiles = extractClipboardImageFiles(event.clipboardData);
  if (!imageFiles.length) return;

  event.preventDefault();
  await attachFiles(imageFiles, operation);
};

const openFilePicker = () => {
  fileInputRef.value?.click();
};

const removeAttachment = (id: string) => {
  if (isFormLocked.value) return;
  const target = attachments.value.find((item) => item.id === id);
  if (target?.previewUrl) {
    URL.revokeObjectURL(target.previewUrl);
  }
  attachments.value = attachments.value.filter((item) => item.id !== id);
};

/**
 * Retry a failed attachment upload or resume Mastodon media processing checks.
 */
const retryAttachment = async (id: string) => {
  if (isFormLocked.value) return;
  const item = attachments.value.find((attachment) => attachment.id === id);
  if (!item || item.status !== "failed") return;
  if (state.instance?.type !== "mastodon") return;

  state.post.error = "";
  await uploadMastodonMedia(item);
};

/** A user can add another attachment while a previous draft revision is being written. */
const flushDraft = async () => {
  do {
    while (attachmentReads.size) await Promise.allSettled(attachmentReads);
    if (!(await draft.flush())) return false;
  } while (attachmentReads.size);
  return true;
};

const applyPostResult = (result: PostDraftResult, operation: ComposerOperation) => {
  if (!isCurrentOperation(operation)) return;
  draft.applyResult(result);
  confirmRecovery.value = null;
  if (result.status === "succeeded") {
    resetComposerState();
    ipcSend("post:close");
  }
};

const sendSavedDraft = async (operation: ComposerOperation, request: PostRequest) => {
  assertCurrentOperation(operation);
  const context = draftContext.value;
  const revision = draft.version.value;
  if (!context || !revision) throw new Error("下書きを保存できませんでした");
  let result: PostDraftResult;
  try {
    result = await postDraftRequest<"publish">({ action: "publish", context, revision, request });
  } catch {
    if (isCurrentOperation(operation)) {
      draft.applyResult({ status: "unknown" });
      await draft.load(context);
    }
    return;
  }
  applyPostResult(result, operation);
};

const markPreparationFailure = async (operation: ComposerOperation, failure: PostFailure) => {
  if (!isCurrentOperation(operation)) return;
  const context = draftContext.value;
  const revision = draft.version.value;
  if (!context || !revision) return;
  draft.applyResult({ status: "failed", failure });
  await postDraftRequest<"fail">({ action: "fail", context, revision, failure });
};

const retryUnresolvedPost = async () => {
  if (retryBlockedReason.value || !confirmReplyAudience()) return;
  const context = draftContext.value;
  const revision = draft.version.value;
  if (!context || !revision || state.post.isSending || checkingResult.value) return;
  const operation = captureComposerOperation();
  state.post.isSending = true;
  state.post.error = "";
  try {
    applyPostResult(await postDraftRequest<"retry">({ action: "retry", context, revision }), operation);
  } catch {
    if (isCurrentOperation(operation)) {
      draft.applyResult({ status: "unknown" });
      state.post.error = "再送結果を確認できません。投稿先を確認してください";
    }
  } finally {
    if (isCurrentOperation(operation)) state.post.isSending = false;
  }
};

const checkPostResult = async () => {
  const context = draftContext.value;
  const revision = draft.version.value;
  if (!context || !revision || state.post.isSending || checkingResult.value) return;
  const operation = captureComposerOperation();
  checkingResult.value = true;
  state.post.error = "";
  try {
    applyPostResult(await postDraftRequest<"check">({ action: "check", context, revision }), operation);
  } catch {
    if (isCurrentOperation(operation)) state.post.error = "投稿先から結果を取得できませんでした";
  } finally {
    if (isCurrentOperation(operation)) checkingResult.value = false;
  }
};

const openAccountPage = () => {
  const { user, instance } = state;
  if (!user || !instance) return;
  const handle = encodeURIComponent((user.misskey?.username ?? user.name).replace(/^@/, ""));
  ipcSend("open-url", { url: new URL("/@" + handle, instance.url).href });
};

const toggleDrafts = async () => {
  showDrafts.value = !showDrafts.value;
  if (!showDrafts.value) return;
  draftListError.value = "";
  const operation = captureComposerOperation();
  if (!(await flushDraft()) || !isCurrentOperation(operation)) return;
  try {
    const result = await postDraftRequest<"list">({ action: "list" });
    if (isCurrentOperation(operation)) savedDrafts.value = result;
  } catch {
    if (isCurrentOperation(operation)) draftListError.value = "下書き一覧を読み込めませんでした";
  }
};

const openDraft = (entry: PostDraftSummary) => {
  emit("openDraft", {
    ...entry.source,
    mode: entry.context.mode === "post" ? undefined : entry.context.mode,
    userId: entry.context.userId,
    emojis: entry.context.userId === state.user?.id ? props.data.emojis : undefined,
  });
};

const discardDraft = async () => {
  if (!(await flushDraft())) return;
  const context = draftContext.value;
  const revision = draft.version.value;
  if (!context || !revision) return;
  const operation = captureComposerOperation();
  state.post.isSending = true;
  try {
    await postDraftRequest<"discard">({ action: "discard", context, revision, confirmUnknown: isUnresolved.value });
    if (!isCurrentOperation(operation)) return;
    draft.reset();
    confirmRecovery.value = null;
    resetComposerState();
    await draft.load(context);
  } catch {
    if (isCurrentOperation(operation)) state.post.error = "下書きを削除できませんでした";
  } finally {
    if (isCurrentOperation(operation)) state.post.isSending = false;
  }
};

const draftModeLabel = { post: "新規投稿", reply: "返信", quote: "引用" } as const;
const draftDate = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const postToMisskey = async (operation: ComposerOperation) => {
  const targetNote = props.data.post as MisskeyNoteType | null;
  const replyId = isReplyMode.value ? (replyToId.value ?? null) : null;
  const renoteId = !isReplyMode.value && targetNote ? resolveMisskeyNote(targetNote).id : null;
  const request = {
    text: text.value || null,
    cw: textCw.value || null,
    ...(specifiedRecipient.value
      ? { visibility: "specified", visibleUserIds: [specifiedRecipient.value.id] }
      : misskeyVisibility.value
        ? { visibility: misskeyVisibility.value }
        : {}),
    localOnly: misskeyLocalOnly.value,
    noExtractMentions: misskeyNoExtractMentions.value,
    noExtractHashtags: misskeyNoExtractHashtags.value,
    noExtractEmojis: misskeyNoExtractEmojis.value,
    noExtractLinks: misskeyNoExtractLinks.value,
    ...(hasMisskeyPoll.value ? { poll: normalizeMisskeyPoll(misskeyPollDraft.value) } : {}),
    replyId,
    renoteId,
  };
  if (submitType.value === "renote" && !draft.version.value) {
    const result = await invokeComposerApi(operation, {
      ...request,
      method: "misskey:createNote",
      instanceUrl: operation.instance?.url,
      token: operation.user?.token,
      i: operation.user?.token,
    });
    const res = handleApiResult(result, "Renoteに失敗しました");
    if (res?.createdNote) ipcSend("post:close");
    return;
  }
  if (!(await uploadMisskeyAttachments(operation))) return markPreparationFailure(operation, "media");
  await sendSavedDraft(operation, {
    platform: "misskey",
    ...request,
    ...(uploadedMisskeyFileIds.value.length ? { fileIds: uploadedMisskeyFileIds.value } : {}),
  });
};

const postToMastodon = async (operation: ComposerOperation) => {
  if (isBoostMode.value) {
    if (!boostTargetId.value) {
      state.post.error = "ブースト対象の投稿が見つかりませんでした";
      return;
    }
    const result = await invokeComposerApi(operation, {
      method: "mastodon:reblog",
      instanceUrl: operation.instance?.url,
      token: operation.user?.token,
      id: boostTargetId.value,
    });
    assertCurrentOperation(operation);
    const res = handleApiResult(result, `${state.instance?.name ?? "Mastodon"} のブーストに失敗しました`);
    if (res) {
      ipcSend("timeline:add-post", {
        post: res as MastodonTootType,
        timelineId: operation.timelineId,
        userId: operation.userId,
      });
      ipcSend("post:close");
    }
    return;
  }

  const request = {
    status: text.value,
    ...(replyToId.value ? { inReplyToId: replyToId.value } : {}),
    sensitive: mastodonSensitive.value,
    spoilerText: textCw.value,
    ...(selectedAudience.value ? { visibility: selectedAudience.value } : {}),
    ...(mastodonLanguage.value.trim() ? { language: mastodonLanguage.value.trim().toLowerCase() } : {}),
  };
  if (!(await uploadMastodonAttachments(operation))) return markPreparationFailure(operation, "media");
  if (!(await syncMastodonMediaDescriptions(operation))) return markPreparationFailure(operation, "media");
  await sendSavedDraft(operation, {
    platform: "mastodon",
    ...request,
    ...(uploadedMastodonMediaIds.value.length ? { mediaIds: uploadedMastodonMediaIds.value } : {}),
  });
};

const wait = (ms: number) => {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });
};

/**
 * Check whether this composer payload should create a native Bluesky repost.
 */
const shouldCreateNativeBlueskyRepost = (targetPost: BlueskyPostType | null) => {
  return Boolean(
    targetPost && props.data.mode !== "quote" && !isReplyMode.value && !text.value && !hasAttachments.value,
  );
};

/**
 * Build the current user's profile shape for a local Bluesky repost reason.
 */
const buildCurrentBlueskyReposter = (did: string): AppBskyFeedDefs.ReasonRepost["by"] => {
  const handle = state.user?.blueskySession?.handle || state.user?.name || did;
  return {
    $type: "app.bsky.actor.defs#profileViewBasic",
    did,
    handle,
    displayName: state.user?.name || handle,
    avatar: state.user?.avatarUrl || undefined,
  };
};

/**
 * Build a local feed item that looks like the native repost returned by Bluesky timelines.
 */
const buildLocalBlueskyRepost = ({
  did,
  targetPost,
  repost,
}: {
  did: string;
  targetPost: BlueskyPostType;
  repost: BlueskyCreateRecordResult;
}): AppBskyFeedDefs.FeedViewPost => {
  const indexedAt = new Date().toISOString();
  const wasReposted = Boolean(targetPost.viewer?.repost);
  return {
    post: {
      ...targetPost,
      viewer: {
        ...(targetPost.viewer ?? {}),
        repost: repost.uri,
      },
      repostCount: wasReposted ? targetPost.repostCount : (targetPost.repostCount ?? 0) + 1,
    },
    reason: {
      $type: "app.bsky.feed.defs#reasonRepost",
      by: buildCurrentBlueskyReposter(did),
      uri: repost.uri,
      cid: repost.cid,
      indexedAt,
    },
  };
};

/**
 * Create a native Bluesky repost and insert a local repost feed item.
 */
const repostToBluesky = async (
  { did, targetPost }: { did: string; targetPost: BlueskyPostType },
  operation: ComposerOperation,
) => {
  const result = await invokeComposerApi(operation, {
    method: "bluesky:createRepost",
    did,
    uri: targetPost.uri,
    cid: targetPost.cid,
  });
  assertCurrentOperation(operation);

  const repost = handleApiResult(result, `${state.instance?.name ?? "Bluesky"} へのリポストに失敗しました`) as
    BlueskyCreateRecordResult | undefined;
  if (!repost?.uri) return;

  ipcSend("timeline:add-post", {
    post: buildLocalBlueskyRepost({ did, targetPost, repost }),
    timelineId: operation.timelineId,
    userId: operation.userId,
  });
  text.value = "";
  clearAttachments();
  ipcSend("post:close");
};

const postToBluesky = async (operation: ComposerOperation) => {
  const targetPost = props.data.post as BlueskyPostType | null;
  const did = operation.user?.blueskySession?.did;
  if (!did) {
    throw new Error("Blueskyアカウントの認証情報が見つかりませんでした");
  }

  if (targetPost && shouldCreateNativeBlueskyRepost(targetPost)) {
    await repostToBluesky({ did, targetPost }, operation);
    return;
  }

  const quoteRef = !isReplyMode.value && targetPost ? { uri: targetPost.uri, cid: targetPost.cid } : undefined;
  const langs = normalizeBlueskyPostLanguages(blueskyLanguages.value.split(","));
  const reply = blueskyReplyTo.value;
  const request = {
    text: text.value,
    ...(reply ? { replyTo: { root: { ...reply.root }, parent: { ...reply.parent } } } : {}),
    ...(quoteRef ? { quote: quoteRef } : {}),
    ...(langs.length ? { langs } : {}),
  };
  if (!(await uploadBlueskyAttachments(did, operation))) return markPreparationFailure(operation, "media");
  await sendSavedDraft(operation, {
    platform: "bluesky",
    ...request,
    ...(uploadedBlueskyImages.value.length ? { images: uploadedBlueskyImages.value } : {}),
  });
};

const validateMastodonLanguage = (): boolean => {
  const language = mastodonLanguage.value.trim();
  mastodonLanguageError.value =
    language && !/^[a-z]{2}$/i.test(language) ? "言語は2文字のコードで指定してください（例: ja、en）" : "";
  return !mastodonLanguageError.value;
};

const validateBlueskyLanguages = (): boolean => {
  try {
    normalizeBlueskyPostLanguages(blueskyLanguages.value.split(","));
    blueskyLanguageError.value = "";
    return true;
  } catch (error) {
    blueskyLanguageError.value = (error as Error).message;
    return false;
  }
};

const submit = async () => {
  if (!canSubmit.value) return;
  if (draftStatus.value === "unposted") return retryUnresolvedPost();
  if (!confirmReplyAudience()) return;
  if (state.instance?.type === "mastodon" && !isBoostMode.value && !validateMastodonLanguage()) {
    showMastodonOptions.value = true;
    await nextTick();
    mastodonLanguageInputRef.value?.focus();
    return;
  }
  if (state.instance?.type === "bluesky" && !isBoostMode.value && !validateBlueskyLanguages()) {
    blueskyLanguageInputRef.value?.focus();
    return;
  }
  if (state.instance?.type === "misskey" && hasMisskeyPoll.value && !isBoostMode.value) {
    try {
      normalizeMisskeyPoll(misskeyPollDraft.value);
      misskeyPollError.value = "";
    } catch (error) {
      misskeyPollError.value = (error as Error).message;
      misskeyPollEditorRef.value?.$el.querySelector<HTMLInputElement>('input[type="text"]')?.focus();
      return;
    }
  }
  state.post.error = "";
  state.post.isSending = true;
  const operation = captureComposerOperation();
  try {
    const direct = submitType.value === "boost" || submitType.value === "repost";
    const pureRenote = submitType.value === "renote" && !draft.version.value;
    if (!direct && !(await draft.flush(!pureRenote))) return;
    assertCurrentOperation(operation);
    switch (state.instance?.type) {
      case "misskey":
        await postToMisskey(operation);
        break;
      case "mastodon":
        await postToMastodon(operation);
        break;
      case "bluesky":
        await postToBluesky(operation);
        break;
    }
  } catch (error) {
    if (!isCurrentOperation(operation)) return;
    if (error instanceof Error) {
      state.post.error = error.message;
    } else {
      state.post.error = "投稿中にエラーが発生しました";
    }
  } finally {
    if (isCurrentOperation(operation)) state.post.isSending = false;
  }
};

const insertEmojiAtCursor = async (emojiName: string) => {
  const insertion = `:${emojiName}:`;
  const current = text.value;
  const textarea = textInputRef.value?.textarea;
  if (!textarea) {
    text.value = `${current}${insertion}`;
    return;
  }

  const start = textarea.selectionStart ?? current.length;
  const end = textarea.selectionEnd ?? current.length;
  text.value = `${current.slice(0, start)}${insertion}${current.slice(end)}`;

  await nextTick();
  textarea.focus();
  const nextPosition = start + insertion.length;
  textarea.setSelectionRange(nextPosition, nextPosition);
};

const toggleEmojiPicker = async () => {
  showEmojiPicker.value = !showEmojiPicker.value;
  if (showEmojiPicker.value) {
    await nextTick();
    emojiPickerRef.value?.focusSearch();
  }
};

const toggleMisskeyOptions = () => {
  showMisskeyOptions.value = !showMisskeyOptions.value;
};
const onSelectEmoji = async (emoji: MisskeyEntities.EmojiSimple) => {
  if (isFormLocked.value) return;
  await insertEmojiAtCursor(emoji.name);
};

/**
 * Focus the writable post textarea after the page has rendered.
 */
const focusPostTextInput = async () => {
  if (isBoostMode.value) return;

  await nextTick();
  textInputRef.value?.focus?.();
  const textarea = textInputRef.value?.textarea;
  if (!textarea) return;

  textarea.focus();
  const cursorPosition = text.value.length;
  textarea.setSelectionRange(cursorPosition, cursorPosition);
};

onBeforeUnmount(() => {
  disposed = true;
  draft.reset();
  composerGeneration += 1;
  postContextRequestId += 1;
  clearAttachments();
});

/**
 * Prepare the post window for the current payload.
 */
const preparePostPayload = async () => {
  const generation = ++composerGeneration;
  draft.reset();
  showDrafts.value = false;
  savedDrafts.value = [];
  draftListError.value = "";
  confirmRecovery.value = null;
  checkingResult.value = false;
  resetComposerState();
  pendingAttachmentReads.value = 0;
  mastodonAccountPrivacy.value = undefined;
  state.user = undefined;
  state.instance = undefined;
  state.timeline = undefined;
  await loadPostContext();
  if (disposed || generation !== composerGeneration) return;
  if (isMastodonReply.value) void loadReplyPrivacy(captureComposerOperation());
  await draft.load(draftContext.value);
  if (disposed || generation !== composerGeneration || isFormLocked.value) return;
  await focusPostTextInput();
};

onMounted(() => {
  void preparePostPayload();
});

watch(
  () => props.data,
  () => {
    void preparePostPayload();
  },
  { flush: "sync" },
);

defineExpose({ flushDraft, isBusy: () => state.post.isSending || checkingResult.value });

usePostSubmitShortcut({
  target: document,
  canSubmit: () => canSubmit.value,
  submit,
});
</script>

<template>
  <div class="post" :style="postFontStyle" @paste="onPaste">
    <div class="header">
      <ElAvatar :size="32" :src="state.user?.avatarUrl" class="dote-avatar" />
      <span class="username">{{ state.user?.name }}@{{ state.instance?.url.replace("https://", "") }}</span>
      <DoteButton
        class="post-action size-small"
        type="button"
        :class="{ 'is-sending': state.post.isSending }"
        :disabled="!canSubmit"
        :loading="state.post.isSending"
        :loading-text="loadingText"
        @click="submit"
      >
        <span>{{ submitLabel }}</span>
        <Icon
          :icon="
            draftStatus === 'failed' || draftStatus === 'unposted' ? 'mingcute:refresh-2-line' : 'mingcute:send-line'
          "
          class="nn-icon size-xsmall"
          aria-hidden="true"
        />
      </DoteButton>
      <span class="submit-announcement" role="status">{{ state.post.isSending ? loadingText : "" }}</span>
    </div>
    <div class="post-layout">
      <div class="post-field-container">
        <ElInput
          class="post-field"
          :autosize="{ minRows: 2 }"
          type="textarea"
          aria-label="投稿本文"
          v-model="text"
          ref="textInputRef"
          :disabled="isBoostMode || isFormLocked"
        />
        <div v-if="isSpecifiedReply" role="status">
          <span v-if="specifiedRecipient && replyToId === misskeyReplyTarget?.id"
            >宛先指定　{{ specifiedRecipient.account }} のみに返信します</span
          >
          <span v-else>返信先を確認できません。元の投稿を開き直してください。</span>
        </div>
        <label class="mastodon-visibility" v-if="!isBoostMode && state.instance?.type === 'mastodon'">
          <span>公開範囲</span>
          <select class="nn-select" v-model="selectedAudience" name="visibility" :disabled="isFormLocked">
            <option v-if="retryBlockedReason" value="" disabled>送信時は未指定</option>
            <option v-else-if="!needsReplyAudience" value="">サーバー設定に従う</option>
            <option v-else-if="!selectedAudience" value="" disabled>公開範囲を選択してください</option>
            <option v-for="value in mastodonVisibilities" :key="value" :value="value">
              {{ audienceNames[value] }}
            </option>
          </select>
          <span v-if="isMastodonReply && selectedAudience === 'direct'">
            本文で {{ replyRecipient }} をメンションしてください。ほかにメンションした相手にも届きます。
          </span>
        </label>
        <div class="post-tools" v-if="!isBoostMode && (canUseEmojiPicker || canUseMisskeyOptions || canUseAttachments)">
          <button
            v-if="canUseEmojiPicker"
            class="nn-button size-small tool-button"
            :disabled="isFormLocked"
            @click="toggleEmojiPicker"
          >
            <Icon icon="mingcute:emoji-line" class="nn-icon size-xsmall" />
            <span>絵文字</span>
          </button>
          <button
            v-if="canUseMisskeyOptions"
            class="nn-button size-small tool-button"
            :class="{ active: showMisskeyOptions }"
            :disabled="isFormLocked"
            @click="toggleMisskeyOptions"
          >
            <Icon icon="mingcute:settings-4-line" class="nn-icon size-xsmall" />
            <span>投稿設定</span>
          </button>
          <button
            v-if="state.instance?.type === 'mastodon'"
            class="nn-button size-small tool-button"
            :class="{ active: showMastodonOptions }"
            :disabled="isFormLocked"
            :aria-expanded="showMastodonOptions"
            aria-controls="mastodon-post-options"
            @click="showMastodonOptions = !showMastodonOptions"
          >
            <Icon icon="mingcute:settings-4-line" class="nn-icon size-xsmall" :aria-hidden="true" />
            <span>投稿設定</span>
          </button>
          <button
            v-if="canUseAttachments"
            class="nn-button size-small tool-button"
            :disabled="isFormLocked"
            @click="openFilePicker"
          >
            <Icon icon="mingcute:attachment-line" class="nn-icon size-xsmall" />
            <span>添付</span>
          </button>
          <button
            v-if="canUseMisskeyOptions"
            class="nn-button size-small tool-button"
            type="button"
            :aria-expanded="hasMisskeyPoll"
            :disabled="isFormLocked"
            @click="hasMisskeyPoll = !hasMisskeyPoll"
          >
            <Icon icon="mingcute:chart-horizontal-line" class="nn-icon size-xsmall" /><span>{{
              hasMisskeyPoll ? "投票を外す" : "投票"
            }}</span>
          </button>
          <button
            class="nn-button size-small tool-button draft-toggle"
            type="button"
            :aria-expanded="showDrafts"
            aria-controls="saved-post-drafts"
            :disabled="state.post.isSending || checkingResult"
            @click="toggleDrafts"
          >
            <Icon icon="mingcute:document-line" class="nn-icon size-xsmall" aria-hidden="true" />
            <span>下書き</span>
          </button>
          <input
            class="file-input"
            type="file"
            multiple
            ref="fileInputRef"
            :accept="attachmentAccept"
            :disabled="isFormLocked"
            @change="onSelectFiles"
          />
        </div>
        <div
          class="draft-restored"
          v-if="draftRestored && draftStatus === 'editing' && !state.post.isSending"
          role="status"
        >
          <Icon icon="mingcute:check-circle-line" class="nn-icon size-xsmall" aria-hidden="true" />
          <span>下書きを復元しました</span>
        </div>
        <div class="draft-list" v-if="showDrafts" id="saved-post-drafts" aria-label="下書き一覧">
          <p v-if="draftListError" role="alert">{{ draftListError }}</p>
          <p v-else-if="!savedDrafts.length">保存済みの下書きはありません</p>
          <ul v-else>
            <li v-for="entry in savedDrafts" :key="postDraftContextKey(entry.context)">
              <button class="draft-entry" type="button" :disabled="state.post.isSending" @click="openDraft(entry)">
                <strong>{{ entry.excerpt || draftModeLabel[entry.context.mode] }}</strong>
                <span>
                  {{ state.accounts.find((account) => account.id === entry.context.userId)?.label }}
                  · {{ draftModeLabel[entry.context.mode] }} · {{ draftDate.format(entry.updatedAt) }}
                  {{
                    isPostResultUnresolved(entry.status)
                      ? " · 結果未確認"
                      : entry.status === "failed"
                        ? " · 投稿失敗"
                        : ""
                  }}
                </span>
              </button>
            </li>
          </ul>
          <button
            v-if="draft.version.value && !isUnresolved"
            class="nn-button size-small tool-button"
            type="button"
            :disabled="state.post.isSending"
            @click="confirmRecovery = 'discard'"
          >
            この下書きを削除
          </button>
        </div>
        <DoteAlert class="post-feedback" v-if="draftStorageError" type="warning">
          <div role="alert">{{ draftStorageError }}</div>
          <button
            class="nn-button size-small tool-button"
            type="button"
            @click="draftReady ? flushDraft() : draft.load(draftContext)"
          >
            {{ draftReady ? "保存を再試行" : "読み込みを再試行" }}
          </button>
        </DoteAlert>
        <DoteAlert class="post-feedback" v-if="draftStatus === 'failed' && !state.post.isSending" type="error">
          <div role="alert">
            <strong>投稿できませんでした</strong>
            <div>
              {{
                state.post.error || (draft.failure.value ? failureMessage[draft.failure.value] : "下書きを保持しました")
              }}
            </div>
          </div>
        </DoteAlert>
        <DoteAlert v-if="isUnresolved && !state.post.isSending" class="post-feedback" type="warning">
          <div class="recovery-panel">
            <strong role="status">{{ unknownStatusLabel }}</strong>
            <div v-if="retryBlockedReason" role="alert">{{ retryBlockedReason }}</div>
            <div v-if="state.post.error" role="alert">{{ state.post.error }}</div>
            <div class="recovery-actions">
              <button
                v-if="state.instance?.type === 'bluesky'"
                class="nn-button size-small tool-button"
                type="button"
                :disabled="checkingResult"
                @click="checkPostResult"
              >
                結果を確認
              </button>
              <template v-else>
                <button class="nn-button size-small tool-button" type="button" @click="openAccountPage">
                  投稿先で確認
                </button>
                <button
                  v-if="!retryBlockedReason"
                  class="nn-button size-small tool-button"
                  type="button"
                  @click="confirmRecovery = 'retry'"
                >
                  未投稿を確認して再送
                </button>
              </template>
              <button
                class="nn-button size-small tool-button"
                type="button"
                :disabled="checkingResult"
                @click="confirmRecovery = 'discard'"
              >
                下書きを削除
              </button>
            </div>
          </div>
        </DoteAlert>
        <div class="recovery-panel draft-confirmation" v-if="confirmRecovery && !state.post.isSending">
          <strong>{{
            confirmRecovery === "retry" ? "投稿先で未投稿を確認しましたか？" : "下書きを削除しますか？"
          }}</strong>
          <div class="recovery-actions">
            <button class="nn-button size-small tool-button" type="button" @click="confirmRecovery = null">
              キャンセル
            </button>
            <button
              class="nn-button size-small tool-button"
              type="button"
              :disabled="checkingResult"
              @click="confirmRecovery === 'retry' ? retryUnresolvedPost() : discardDraft()"
            >
              {{ confirmRecovery === "retry" ? "確認済み・再送" : "削除" }}
            </button>
          </div>
        </div>
        <MisskeyPollEditor
          v-if="!isBoostMode && canUseMisskeyOptions && hasMisskeyPoll"
          ref="misskeyPollEditorRef"
          v-model="misskeyPollDraft"
          :disabled="isFormLocked"
          :error="misskeyPollError"
          @edit="misskeyPollError = ''"
        />
        <div
          class="emoji-picker-panel"
          v-if="!isBoostMode && canUseEmojiPicker && showEmojiPicker"
          :inert="isFormLocked"
        >
          <EmojiPicker ref="emojiPickerRef" :emojis="props.data.emojis || []" @select="onSelectEmoji" />
        </div>
        <div class="bluesky-language" v-if="!isBoostMode && state.instance?.type === 'bluesky'">
          <label for="bluesky-post-languages">投稿の言語（任意）</label>
          <input
            class="nn-text-field"
            id="bluesky-post-languages"
            name="blueskyLanguages"
            type="text"
            ref="blueskyLanguageInputRef"
            v-model="blueskyLanguages"
            placeholder="ja, en-US"
            autocapitalize="none"
            :spellcheck="false"
            :disabled="isFormLocked"
            :aria-invalid="Boolean(blueskyLanguageError)"
            aria-describedby="bluesky-language-hint bluesky-language-error"
            @input="blueskyLanguageError = ''"
            @blur="validateBlueskyLanguages"
          />
          <span class="hint" id="bluesky-language-hint"
            >最大3件を半角カンマで区切ります。空欄は言語を指定しません。</span
          >
          <span class="error" id="bluesky-language-error" role="alert">{{ blueskyLanguageError }}</span>
        </div>
        <div class="misskey-options" v-if="!isBoostMode && canUseMisskeyOptions && showMisskeyOptions">
          <div v-if="!isSpecifiedReply" class="misskey-options-row">
            <label class="nn-label">公開範囲</label>
            <select class="nn-select" v-model="misskeyVisibility" :disabled="isFormLocked">
              <option :value="null">default</option>
              <option value="public">public</option>
              <option value="home">home</option>
              <option value="followers">followers</option>
            </select>
          </div>
          <div class="misskey-options-row">
            <label class="nn-label">CW</label>
            <input
              class="nn-text-field cw-input"
              type="text"
              v-model="textCw"
              placeholder="内容に注意が必要な場合"
              :disabled="isFormLocked"
            />
          </div>
          <div class="misskey-options-group">
            <label class="nn-checkbox">
              <input type="checkbox" v-model="misskeyLocalOnly" :disabled="isFormLocked" />
              <span>ローカルのみに投稿</span>
            </label>
            <label class="nn-checkbox">
              <input type="checkbox" v-model="misskeyNoExtractMentions" :disabled="isFormLocked" />
              <span>メンションの自動抽出を無効化</span>
            </label>
            <label class="nn-checkbox">
              <input type="checkbox" v-model="misskeyNoExtractHashtags" :disabled="isFormLocked" />
              <span>ハッシュタグの自動抽出を無効化</span>
            </label>
            <label class="nn-checkbox">
              <input type="checkbox" v-model="misskeyNoExtractEmojis" :disabled="isFormLocked" />
              <span>絵文字の自動抽出を無効化</span>
            </label>
            <label class="nn-checkbox">
              <input type="checkbox" v-model="misskeyNoExtractLinks" :disabled="isFormLocked" />
              <span>リンクの自動抽出を無効化</span>
            </label>
          </div>
        </div>
        <fieldset
          class="mastodon-options"
          id="mastodon-post-options"
          v-if="!isBoostMode && state.instance?.type === 'mastodon' && showMastodonOptions"
          :disabled="isFormLocked"
        >
          <legend class="nn-label">Mastodon 投稿設定</legend>
          <label class="option-field">
            <span class="nn-label">CW（内容の警告）</span>
            <input
              class="nn-text-field option-input"
              type="text"
              name="spoilerText"
              v-model="textCw"
              placeholder="内容に注意が必要な場合"
            />
          </label>
          <label class="nn-checkbox">
            <input type="checkbox" name="sensitive" v-model="mastodonSensitive" />
            <span>添付メディアを閲覧注意にする</span>
          </label>
          <label class="option-field">
            <span class="nn-label">言語</span>
            <input
              class="nn-text-field option-input"
              type="text"
              name="language"
              ref="mastodonLanguageInputRef"
              v-model="mastodonLanguage"
              placeholder="ja、en など"
              maxlength="2"
              pattern="[A-Za-z]{2}"
              autocapitalize="none"
              :spellcheck="false"
              :aria-invalid="Boolean(mastodonLanguageError)"
              aria-describedby="mastodon-language-hint mastodon-language-error"
              @input="mastodonLanguageError = ''"
              @blur="validateMastodonLanguage"
            />
          </label>
          <span class="option-hint" id="mastodon-language-hint"
            >2文字の言語コード（日本語: ja、英語: en）。空欄はサーバー設定に従います。</span
          >
          <span class="option-error" id="mastodon-language-error" role="alert">{{ mastodonLanguageError }}</span>
        </fieldset>
        <div class="attachments-panel" v-if="!isBoostMode && attachments.length">
          <div class="attachment-item" v-for="item in attachments" :key="item.id" :class="[item.status]">
            <div class="attachment-preview" v-if="item.previewUrl">
              <img :src="item.previewUrl" :alt="item.name" />
            </div>
            <div class="attachment-info">
              <div class="attachment-name">{{ item.name }}</div>
              <div class="attachment-meta">
                <span>{{ formatFileSize(item.size) }}</span>
                <span class="status" v-if="item.status === 'ready'">未送信</span>
                <span class="status" v-if="item.status === 'uploading'">アップロード中</span>
                <span class="status" v-if="item.status === 'processing'">処理中</span>
                <span class="status" v-if="item.status === 'uploaded'">完了</span>
                <span class="status error" v-if="item.status === 'failed'">失敗</span>
              </div>
              <label
                class="attachment-alt"
                v-if="state.instance?.type === 'bluesky' || state.instance?.type === 'mastodon'"
              >
                <span>Alt</span>
                <input
                  class="nn-text-field attachment-alt-input"
                  type="text"
                  :aria-label="`${item.name} の画像の説明（Alt）`"
                  v-model="item.altText"
                  placeholder="画像の説明"
                  :disabled="isFormLocked || item.status === 'uploading'"
                />
              </label>
              <div class="attachment-error" v-if="item.error">{{ item.error }}</div>
            </div>
            <div class="attachment-actions">
              <button
                v-if="
                  state.instance?.type === 'mastodon' && item.status === 'failed' && item.fileDataBase64 !== undefined
                "
                class="nn-button size-small tool-button retry"
                @click="retryAttachment(item.id)"
                :disabled="isFormLocked"
              >
                <Icon icon="mingcute:refresh-2-line" class="nn-icon size-xsmall" />
                <span>再試行</span>
              </button>
              <button
                class="nn-button size-small tool-button remove"
                :disabled="isFormLocked || item.status === 'uploading'"
                :aria-label="item.name + ' を削除'"
                @click="removeAttachment(item.id)"
              >
                <Icon icon="mingcute:close-line" class="nn-icon size-xsmall" />
              </button>
            </div>
          </div>
        </div>
        <DoteAlert class="post-feedback" type="error" v-if="state.post.error && draftStatus === 'editing'" role="alert">
          {{ state.post.error }}
        </DoteAlert>
      </div>
    </div>
    <div class="post-container">
      <MastodonToot
        v-if="isBoostMode && mastodonToot"
        class="post-item"
        :post="mastodonToot"
        :instanceUrl="state.instance?.url"
        :showReactions="false"
        :showActions="false"
        lineStyle="all"
      />
      <MastodonToot
        v-else-if="mastodonReplyTarget"
        class="post-item"
        :post="mastodonReplyTarget"
        :instanceUrl="state.instance?.url"
        :showReactions="false"
        :showActions="false"
        lineStyle="all"
      />
      <MisskeyNote
        v-if="misskeyReplyTarget"
        class="post-item"
        :post="misskeyReplyTarget"
        :emojis="props.data.emojis || []"
        :currentUserId="state.user?.id"
        :currentInstanceUrl="state.instance?.url"
        :hideCw="false"
        :showReactions="false"
        :showActions="false"
        lineStyle="all"
        theme="default"
      />
      <MisskeyNote
        v-if="misskeyNote"
        class="post-item"
        :post="misskeyNote"
        :subscribe-to-updates="false"
        :emojis="props.data.emojis || []"
        :currentInstanceUrl="state.instance?.url"
        :hideCw="false"
        :showReactions="false"
        :showActions="false"
        lineStyle="all"
        theme="default"
      />
      <BlueskyPost
        v-if="blueskyReplyTarget"
        class="post-item"
        :post="blueskyReplyTarget"
        :currentInstanceUrl="state.instance?.url"
        :showReactions="false"
        :showActions="false"
        lineStyle="all"
        theme="default"
      />
      <BlueskyPost
        v-else-if="blueskyPost"
        class="post-item"
        :post="blueskyPost"
        :currentInstanceUrl="state.instance?.url"
        :showReactions="false"
        :showActions="false"
        lineStyle="all"
        theme="default"
      />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.post {
  width: 100%;
  height: 100%;
  padding: 16px;
  background-color: var(--dote-background-color);
}
.header {
  display: flex;
  gap: 8px;
  align-items: center;
  .dote-avatar {
    border-radius: 50%;
  }
  .username {
    min-width: 0;
    overflow: hidden;
    color: var(--color-text-body);
    font-size: 0.8rem;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .post-action {
    flex: 0 0 auto;
    min-width: 120px;
    margin: 0 0 0 auto;
    &.is-sending {
      color: var(--color-text-body);
    }
    &:not(:disabled) {
      background-image: linear-gradient(90deg, #86b300, #4ab300, #4ab300);
      &:hover {
        background-position-x: 100%;
      }
    }
  }
}
.submit-announcement {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
.post-feedback {
  margin-top: 8px;

  &.error {
    background: color-mix(in srgb, var(--dote-color-error) 20%, var(--dote-background-color));
    border-color: color-mix(in srgb, var(--dote-color-error) 55%, var(--dote-border-color));
  }

  &.warning {
    background: color-mix(in srgb, var(--dote-color-warning) 16%, var(--dote-background-color));
    border-color: color-mix(in srgb, var(--dote-color-warning) 45%, var(--dote-border-color));
  }
}

.draft-toggle {
  margin-inline-start: auto;
}
.draft-restored,
.draft-list,
.draft-confirmation {
  margin-top: 8px;
  padding: 8px;
  color: var(--color-text-body);
  font-size: 0.75rem;
  background: var(--dote-color-white-t1);
  border: 1px solid var(--dote-border-color);
  border-radius: 6px;
}
.draft-restored,
.recovery-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.draft-list ul {
  max-height: 160px;
  margin: 0 0 6px;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}
.draft-entry {
  display: grid;
  gap: 4px;
  width: 100%;
  padding: 6px;
  color: inherit;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: 4px;
  cursor: pointer;

  &:hover,
  &:focus-visible {
    background: var(--dote-color-white-t2);
  }

  strong,
  span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
}
.recovery-panel {
  display: grid;
  gap: 6px;
}
.post-layout {
  display: grid;
  grid-template-columns: 1fr;
  gap: 8px;
  align-items: start;
}
.tools {
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: center;
  margin-top: 8px;
  .tool-item {
    margin: 0;
  }
}
.post-field-container {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
}
.post-field {
  width: 100%;
  margin: 8px 0 0;
}
.post-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-top: 8px;
}
.tool-button {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  padding: 4px 8px;
  color: var(--dote-color-white);
  font-size: 0.7rem;
  background: var(--dote-color-white-t1);
  border-radius: 6px;
  &:hover {
    background: var(--dote-color-white-t2);
  }
  &.active {
    background: var(--dote-color-white-t2);
  }
}
.tool-button.remove {
  padding: 4px;
}
.file-input {
  display: none;
}
.emoji-picker-panel {
  height: 240px;
  margin-top: 8px;
  overflow: hidden;
  background-color: var(--dote-background-color);
  border: 1px solid var(--dote-color-white-t1);
  border-radius: 8px;
}
.misskey-options {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 8px;
  padding: 10px;
  background-color: var(--dote-background-color);
  border: 1px solid var(--dote-color-white-t1);
  border-radius: 8px;
}
.misskey-options-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.misskey-options-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  .nn-checkbox span {
    color: var(--dote-color-white-t5);
    font-size: 0.65rem;
  }
}
.cw-input {
  width: 100%;
  height: 28px;
  font-size: 0.7rem;
}
.mastodon-options {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  margin: 8px 0 0;
  padding: 10px;
  border: 1px solid var(--dote-color-white-t1);
  border-radius: 8px;
}
.mastodon-visibility {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 8px;
  align-items: center;
  margin-top: 8px;
  font-size: 0.7rem;

  select {
    max-width: 100%;
  }
}
.option-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.option-input {
  width: 100%;
  min-height: 32px;
  font-size: 0.75rem;
}
.option-hint {
  color: var(--dote-color-white-t5);
  font-size: 0.7rem;
}
.option-error {
  color: var(--color-text-body);
  font-weight: bold;
  font-size: 0.7rem;

  &:empty {
    display: none;
  }
}
.bluesky-language {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
  font-size: 0.7rem;

  input {
    width: 100%;
    min-height: 32px;
    font-size: 0.75rem;
  }
  .hint {
    color: var(--dote-color-white-t5);
  }
  .error {
    color: var(--color-text-body);
    font-weight: bold;

    &:empty {
      display: none;
    }
  }
}
.attachments-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
  padding: 8px;
  background-color: var(--dote-background-color);
  border: 1px solid var(--dote-color-white-t1);
  border-radius: 8px;
}
.attachment-item {
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 8px;
  align-items: center;
  padding: 6px;
  background: var(--dote-color-white-t1);
  border: 1px solid var(--dote-color-white-t1);
  border-radius: 8px;
  &.failed {
    border-color: rgba(255, 120, 120, 0.5);
  }
}
.attachment-preview {
  width: 48px;
  height: 48px;
  overflow: hidden;
  border-radius: 6px;
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
}
.attachment-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow: hidden;
}
.attachment-name {
  overflow: hidden;
  color: var(--dote-color-white);
  font-size: 0.7rem;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.attachment-meta {
  display: flex;
  gap: 8px;
  color: var(--dote-color-white-t5);
  font-size: 0.6rem;
}
.attachment-meta .status {
  &.error {
    color: #ff9b9b;
  }
}
.attachment-alt {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px;
  align-items: center;
  color: var(--dote-color-white-t5);
  font-size: 0.6rem;
}
.attachment-alt-input {
  min-width: 0;
  height: 24px;
  font-size: 0.65rem;
}
.attachment-error {
  color: #ff9b9b;
  font-size: 0.6rem;
}
.attachment-actions {
  display: flex;
  gap: 4px;
  align-items: center;
  margin-left: auto;
}
.post-settings {
  display: flex;
  flex-direction: column;
  width: 50%;
  margin: auto 0 0 auto;
  .field-row {
    display: flex;
    align-items: center;
    width: 100%;
    span {
      color: #fff;
      font-size: 0.6rem;
    }
    .input {
      margin: 0 0 0 auto;
    }
    .select {
      width: 120px;
    }
  }
}
.post-container {
  margin-top: 16px;
  padding-top: 16px;
  /* dashed boarder */
  background-image: linear-gradient(
    to right,
    var(--dote-color-white-t2),
    var(--dote-color-white-t2) 4px,
    transparent 4px,
    transparent 6px
  );
  background-repeat: repeat-x;
  background-size: 8px 1px;

  .post-item {
    padding: 0;
  }
}
</style>
