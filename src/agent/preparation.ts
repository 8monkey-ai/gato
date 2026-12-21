import {
  type FilePart,
  generateText,
  type LanguageModel,
  transcribe,
  type TranscriptionModel,
} from "ai";

import type { Config } from "../config.ts";
import type { Attachment, MessageEntry } from "../record/chat-file.ts";
import type { Conversation } from "../record/store.ts";
import type { Prompts } from "./prompts.ts";

type PreparedKind = keyof Config["models"]["preparation"];

const defaultMediaTypes: Record<PreparedKind, string> = {
  image: "image/jpeg",
  document: "application/pdf",
  audio: "audio/ogg",
};

export const isPreparedKind = (kind: string): kind is PreparedKind =>
  kind in defaultMediaTypes;

// The model provider finds the format from the type without parameters such as "; codecs=opus".
export const modelMediaType = (kind: PreparedKind, mime: string | undefined) =>
  mime?.split(";")[0]?.trim().toLowerCase() || defaultMediaTypes[kind];

type Deps = {
  models: Config["models"]["preparation"];
  prompts: Prompts;
  model: (modelId: string) => LanguageModel;
  transcriptionModel: (modelId: string) => TranscriptionModel;
  signal: AbortSignal;
  conversation: Conversation;
};

export function createPreparer(deps: Deps) {
  const preparationFor = (kind: string) => {
    if (!isPreparedKind(kind)) return undefined;
    const modelId = deps.models[kind];
    return modelId ? { kind, modelId } : undefined;
  };
  const prepare = async (
    entry: MessageEntry,
    attachment: Attachment,
    data: Uint8Array,
  ): Promise<string | undefined> => {
    const preparation = preparationFor(attachment.kind);
    if (!preparation) return undefined;
    const { kind, modelId } = preparation;
    const text = (
      await modelText(deps, modelId, kind, attachment, data)
    ).trim();
    if (!text)
      throw new Error(`The ${kind} preparation model returned no text`);
    await deps.conversation.updateAttachment(entry, attachment, {
      prepared: { model: modelId, text },
    });
    return text;
  };
  return {
    saved: (attachment: Attachment) =>
      preparationFor(attachment.kind) ? attachment.prepared?.text : undefined,
    prepare,
  };
}

function modelText(
  deps: Deps,
  modelId: string,
  kind: PreparedKind,
  attachment: Attachment,
  data: Uint8Array,
) {
  return kind === "audio"
    ? transcribeAudio(deps.transcriptionModel(modelId), data, deps.signal)
    : prepareWithChatModel(
        deps.model(modelId),
        deps.prompts[`prepare-${kind}`],
        {
          type: "file",
          data,
          mediaType: modelMediaType(kind, attachment.mime),
          filename: attachment.name,
        },
        deps.signal,
      );
}

// `transcribe()` takes no media type; the AI SDK finds the format from the bytes.
async function transcribeAudio(
  model: TranscriptionModel,
  audio: Uint8Array,
  abortSignal: AbortSignal,
) {
  const { text } = await transcribe({ model, audio, abortSignal });
  return text;
}

async function prepareWithChatModel(
  model: LanguageModel,
  instructions: string,
  file: FilePart,
  abortSignal: AbortSignal,
) {
  const { text } = await generateText({
    model,
    instructions,
    messages: [{ role: "user", content: [file] }],
    abortSignal,
  });
  return text;
}

export type Preparer = ReturnType<typeof createPreparer>;
