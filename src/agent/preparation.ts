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

export class PreparationError extends Error {}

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

export function createPreparer(deps: {
  models: Config["models"]["preparation"];
  prompts: Prompts;
  model: (modelId: string) => LanguageModel;
  transcriptionModel: (modelId: string) => TranscriptionModel;
  signal: AbortSignal;
  conversation: Conversation;
}) {
  return async (
    entry: MessageEntry,
    attachment: Attachment,
    file: string,
  ): Promise<string | undefined> => {
    const kind = attachment.kind;
    const modelId = isPreparedKind(kind) ? deps.models[kind] : undefined;
    if (!modelId || !isPreparedKind(kind)) return undefined;
    if (attachment.prepared) return attachment.prepared.text;
    const data = await deps.conversation.readAttachment(file);
    const text = (
      kind === "audio"
        ? await transcribeAudio(
            deps.transcriptionModel(modelId),
            data,
            deps.signal,
          )
        : await prepareWithChatModel(
            deps.model(modelId),
            deps.prompts[`prepare-${kind}`],
            {
              type: "file",
              data,
              mediaType: modelMediaType(kind, attachment.mime),
              filename: attachment.name,
            },
            deps.signal,
          )
    ).trim();
    if (!text)
      throw new PreparationError(
        `The ${kind} preparation model returned no text`,
      );
    await deps.conversation.updateAttachment(entry, attachment, {
      prepared: { model: modelId, text },
    });
    return text;
  };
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
