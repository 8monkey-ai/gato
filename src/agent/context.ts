import type { FilePart, ModelMessage, TextPart } from "ai";
import pLimit from "p-limit";

import type { Connection } from "../channels/channel.ts";
import { ensureFiles } from "../conversation/files.ts";
import { isVisible } from "../conversation/history.ts";
import type { Attachment, Entry, MessageEntry } from "../record/chat-file.ts";
import type { Conversation } from "../record/store.ts";
import {
  isPreparedKind,
  modelMediaType,
  type Preparer,
} from "./preparation.ts";
import { isPasswordProtected } from "./protected-pdf.ts";

type Part = TextPart | FilePart;

const preparedAs = {
  image: "Description of the image by a model",
  document: "Content of the document as read by a model",
  audio: "Transcript of the audio by a model",
};

const attribution: Record<MessageEntry["role"], string> = {
  customer: "",
  agent: "",
  operator: "[Human colleague] ",
  workflow: "[Workflow] ",
};

export const summaryMessage = (summary: string): ModelMessage => ({
  role: "assistant",
  content: `[Private notes about this contact]\n${summary}`,
});

export async function buildContext(
  conversation: Conversation,
  entries: readonly Entry[],
  connection: Connection,
  prepare: Preparer,
): Promise<ModelMessage[]> {
  // The limit bounds channel downloads when the history has many files that were never retrieved.
  const limit = pLimit(8);
  const history = await limit
    .map(entries.filter(isVisible), async (entry) => {
      if (entry.role !== "agent")
        await ensureFiles(conversation, connection, entry);
      return toMessages(
        entry,
        await messageParts(conversation, entry, prepare),
      );
    })
    .catch((error: unknown) => {
      limit.clearQueue();
      throw error;
    });
  return history.flat();
}

async function messageParts(
  conversation: Conversation,
  entry: MessageEntry,
  prepare: Preparer,
) {
  const text = attribution[entry.role] + (entry.text ?? "");
  const attachments = entry.attachments ?? [];
  const attachmentParts =
    entry.role === "agent"
      ? attachments.map((attachment): Part => ({
          type: "text",
          text: `[${attachment.kind} sent: ${attachment.source}]`,
        }))
      : await Promise.all(
          attachments.map((attachment) =>
            attachmentPart(conversation, entry, attachment, prepare),
          ),
        );
  const parts: Part[] = text.trim() ? [{ type: "text", text }] : [];
  return [...parts, ...attachmentParts];
}

async function attachmentPart(
  conversation: Conversation,
  entry: MessageEntry,
  attachment: Attachment,
  prepare: Preparer,
): Promise<Part> {
  const label = `${attachment.kind}${attachment.name ? ` "${attachment.name}"` : ""}`;
  const kind = attachment.kind;
  if (!isPreparedKind(kind)) {
    return {
      type: "text",
      text: `[${label}: this attachment type is not supported and cannot be viewed]`,
    };
  }
  if (!attachment.file)
    return {
      type: "text",
      text: `[${label}: the file could not be retrieved]`,
    };
  const preparedPart = (text: string): Part => ({
    type: "text",
    text: text
      ? `[${label} attached. ${preparedAs[kind]}: ${text}]`
      : `[${label}: the preparation model found no content in this attachment]`,
  });
  const saved = prepare.saved(attachment);
  if (saved !== undefined) return preparedPart(saved);
  const data = await conversation.readAttachment(attachment.file);
  if (!data)
    return {
      type: "text",
      text: `[${label}: the file is too large to view]`,
    };
  const mediaType = modelMediaType(kind, attachment.mime);
  if (mediaType === "application/pdf" && isPasswordProtected(data))
    return {
      type: "text",
      text: `[${label}: the original content was replaced because the PDF is password-protected]`,
    };
  const prepared = await prepare.prepare(entry, attachment, data);
  if (prepared !== undefined) return preparedPart(prepared);
  return { type: "file", data, mediaType, filename: attachment.name };
}

function toMessages(entry: MessageEntry, parts: Part[]): ModelMessage[] {
  if (!parts.length) return [];
  if (entry.role === "customer") return [{ role: "user", content: parts }];
  const texts = parts.filter((part) => part.type === "text");
  const files = parts.filter((part) => part.type === "file");
  if (files.length)
    texts.push({
      type: "text",
      text: `[${files.length} file(s), shown in the next message]`,
    });
  const text = texts.map((part) => part.text).join(" ");
  const messages: ModelMessage[] = [{ role: "assistant", content: text }];
  if (files.length) {
    const note = `[Files that the ${entry.role} in the message above sent to the customer. They are not from the customer.]`;
    messages.push({
      role: "user",
      content: [{ type: "text", text: note }, ...files],
    });
  }
  return messages;
}
