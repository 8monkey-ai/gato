import { expect, spyOn, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Connection } from "../channels/channel.ts";
import type { Attachment, MessageEntry } from "../record/chat-file.ts";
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
    undefined,
  );

  expect(reads).toHaveBeenCalledTimes(0);
  expect(JSON.stringify(messages)).toContain("Net salary 1234");
});

const imageEntry = (at: string, names: string[]): MessageEntry => ({
  kind: "message",
  role: "customer",
  at,
  attachments: names.map((name) => ({
    kind: "image",
    source: "s",
    name,
    file: `attachments/${name}`,
  })),
});

async function slowPreparations(entries: MessageEntry[]) {
  const root = await mkdtemp(join(tmpdir(), "gato-context-"));
  const conversation = (await ConversationStore.open(root)).get("c", "1");
  spyOn(conversation, "readAttachment").mockResolvedValue(new Uint8Array());
  let running = 0;
  let mostRunning = 0;
  const prepare = async (_: MessageEntry, attachment: Attachment) => {
    mostRunning = Math.max(mostRunning, ++running);
    await Bun.sleep(attachment.name === "first.jpg" ? 30 : 5);
    running--;
    return `photo ${attachment.name}`;
  };
  const messages = await buildContext(
    conversation,
    entries,
    {} as Connection,
    { saved: () => undefined, prepare },
    undefined,
  );
  return { mostRunning, text: JSON.stringify(messages) };
}

test("prepares the attachments of different messages at the same time", async () => {
  const { mostRunning, text } = await slowPreparations([
    imageEntry("2026-01-05T10:00:00.000Z", ["first.jpg"]),
    imageEntry("2026-01-05T10:00:01.000Z", ["second.jpg"]),
    imageEntry("2026-01-05T10:00:02.000Z", ["third.jpg"]),
  ]);

  expect(mostRunning).toBe(3);
  expect(text.indexOf("photo first.jpg")).toBeLessThan(
    text.indexOf("photo second.jpg"),
  );
  expect(text.indexOf("photo second.jpg")).toBeLessThan(
    text.indexOf("photo third.jpg"),
  );
});

test("prepares the attachments of one message at the same time", async () => {
  const { mostRunning, text } = await slowPreparations([
    imageEntry("2026-01-05T10:00:00.000Z", ["first.jpg", "second.jpg"]),
  ]);

  expect(mostRunning).toBe(2);
  expect(text.indexOf("photo first.jpg")).toBeLessThan(
    text.indexOf("photo second.jpg"),
  );
});

test("prepares at most 8 messages at the same time", async () => {
  const { mostRunning } = await slowPreparations(
    Array.from({ length: 10 }, (_, index) =>
      imageEntry(`2026-01-05T10:00:0${index}.000Z`, [`${index}.jpg`]),
    ),
  );

  expect(mostRunning).toBe(8);
});

test("starts no more preparations after one fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "gato-context-"));
  const conversation = (await ConversationStore.open(root)).get("c", "1");
  spyOn(conversation, "readAttachment").mockResolvedValue(new Uint8Array());
  const prepared: string[] = [];
  const prepare = async (_: MessageEntry, attachment: Attachment) => {
    prepared.push(attachment.name ?? "");
    if (attachment.name === "0.jpg") throw new Error("Preparation failed");
    await Bun.sleep(20);
    return "photo";
  };

  const context = buildContext(
    conversation,
    Array.from({ length: 12 }, (_, index) =>
      imageEntry(`2026-01-05T10:00:${10 + index}.000Z`, [`${index}.jpg`]),
    ),
    {} as Connection,
    { saved: () => undefined, prepare },
    undefined,
  );

  await expect(context).rejects.toThrow("Preparation failed");
  await Bun.sleep(50);
  expect(prepared).not.toContain("11.jpg");
});
