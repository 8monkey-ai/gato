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
import { isPreparedKind, type ModelFile } from "./model-file.ts";
import type { Prompts } from "./prompts.ts";

export class PreparationError extends Error {}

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
    file: () => Promise<ModelFile>,
  ): Promise<string | undefined> => {
    const kind = attachment.kind;
    const modelId = isPreparedKind(kind) ? deps.models[kind] : undefined;
    if (!modelId || !isPreparedKind(kind)) return undefined;
    if (attachment.prepared) return attachment.prepared.text;
    const text = (
      kind === "audio"
        ? await transcribeAudio(
            deps.transcriptionModel(modelId),
            (await file()).data,
            deps.signal,
          )
        : await prepareWithChatModel(
            deps.model(modelId),
            deps.prompts[`prepare-${kind}`],
            await file(),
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
