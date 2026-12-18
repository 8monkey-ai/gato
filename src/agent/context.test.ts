import { expect, spyOn, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Connection } from "../channels/channel.ts";
import type { MessageEntry } from "../record/chat-file.ts";
import { type Conversation, ConversationStore } from "../record/store.ts";
import { buildContext } from "./context.ts";
import { createPreparer } from "./preparation.ts";
import type { Prompts } from "./prompts.ts";

async function pdfChat(prepared?: { model: string; text: string }) {
  const root = await mkdtemp(join(tmpdir(), "gato-context-"));
  const conversation = (await ConversationStore.open(root)).get("c", "1");
  const file = await conversation.writeAttachment(
    new Blob([new Uint8Array([1, 2, 3])]).stream(),
    "payslip.pdf",
  );
  const entry: MessageEntry = {
    kind: "message",
    role: "customer",
    at: "2026-01-05T10:00:00.000Z",
    attachments: [
      {
        kind: "document",
        source: "s",
        mime: "application/pdf",
        file,
        ...(prepared ? { prepared } : {}),
      },
    ],
  };
  return { conversation, entry, reads: spyOn(conversation, "readAttachment") };
}

const noWebp = () => Promise.reject(new Error("No image is expected"));

const preparer = (conversation: Conversation, document?: string) =>
  createPreparer({
    models: { image: undefined, document, audio: undefined },
    prompts: {} as Prompts,
    model: () => {
      throw new Error("No model call is expected");
    },
    transcriptionModel: () => {
      throw new Error("No model call is expected");
    },
    signal: new AbortController().signal,
    conversation,
  });

test("a PDF that goes to the main call is read once", async () => {
  const { conversation, entry, reads } = await pdfChat();

  const messages = await buildContext(
    conversation,
    [entry],
    {} as Connection,
    preparer(conversation),
    noWebp,
    undefined,
  );

  expect(reads).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(messages)).toContain('"type":"file"');
});

test("a saved preparation is reused without reading the file", async () => {
  const { conversation, entry, reads } = await pdfChat({
    model: "test/doc",
    text: "Net salary 1234",
  });

  const messages = await buildContext(
    conversation,
    [entry],
    {} as Connection,
    preparer(conversation, "test/doc"),
    noWebp,
    undefined,
  );

  expect(reads).toHaveBeenCalledTimes(0);
  expect(JSON.stringify(messages)).toContain("Net salary 1234");
});
