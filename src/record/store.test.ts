import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConversationStore } from "./store.ts";

const temporaryRoot = () => mkdtemp(join(tmpdir(), "gato-store-"));

describe("ConversationStore.open", () => {
  test("lets instances that start at the same time on one folder all open it", async () => {
    const root = await temporaryRoot();
    const opens = Array.from({ length: 20 }, () =>
      ConversationStore.open(root),
    );
    expect(
      (await Promise.allSettled(opens)).map((result) => result.status),
    ).toEqual(Array.from({ length: 20 }, () => "fulfilled"));
    expect(await readdir(root)).toEqual([]);
  });
});

describe("ConversationStore reads", () => {
  test("forgets a damaged chat when a later read finds it repaired", async () => {
    const root = await temporaryRoot();
    const file = join(root, "c/1/chat.txt");
    await Bun.write(file, "[not a header\n");
    const store = await ConversationStore.open(root);
    expect((await store.get("c", "1").read()).damaged).toBe(true);
    expect(store.damagedCount).toBe(1);

    await Bun.write(file, "");
    await store.get("c", "1").read();
    expect(store.damagedCount).toBe(0);
  });

  test("gives no changed chats for a connection that has no folder yet", async () => {
    const store = await ConversationStore.open(await temporaryRoot());
    expect(await store.changedSince("missing", 0)).toEqual([]);
  });

  test("gives each chat that changed since the time, and no other chat", async () => {
    const root = await temporaryRoot();
    const old = new Date("2026-01-01T00:00:00.000Z");
    for (let i = 0; i < 100; i++) {
      const file = join(root, `c/${i}/chat.txt`);
      await Bun.write(file, "");
      if (i % 2 === 1) await utimes(file, old, old);
    }
    await mkdir(join(root, "c/no-chat"));
    const store = await ConversationStore.open(root);

    const changed = await store.changedSince("c", Date.parse("2026-01-02"));

    expect(changed.map((c) => Number(c.contact)).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 50 }, (_, i) => i * 2),
    );
  });
});

const customer = (at: string) => `[${at}] customer {"ref":"${at}"}\n  Hi\n`;
const agent = (at: string, text: string, delivery = "sent") =>
  `[${at}] agent {"delivery":"${delivery}"}\n  ${text}\n`;

async function chatWith(content: string) {
  const root = await temporaryRoot();
  await Bun.write(join(root, "c/1/chat.txt"), content);
  const store = await ConversationStore.open(root);
  return {
    store,
    chat: store.get("c", "1"),
    file: join(root, "c/1/chat.txt"),
  };
}

describe("Conversation.readFromLatestCustomerMessage", () => {
  test("gives the entries from the latest customer message to the end", async () => {
    const { chat } = await chatWith(
      [
        customer("2026-01-05T10:00:00.000Z"),
        agent("2026-01-05T10:01:00.000Z", "One"),
        customer("2026-01-05T10:02:00.000Z"),
        agent("2026-01-05T10:03:00.000Z", "Two"),
      ].join("\n"),
    );
    const { entries, damaged } = await chat.readFromLatestCustomerMessage();
    expect(damaged).toBe(false);
    expect(entries.map((e) => e.at)).toEqual([
      "2026-01-05T10:02:00.000Z",
      "2026-01-05T10:03:00.000Z",
    ]);
  });

  test("reads back past a long tail and keeps text in other scripts whole", async () => {
    const long = "ข้อความ ".repeat(40_000);
    const { chat } = await chatWith(
      [
        customer("2026-01-05T10:00:00.000Z"),
        agent("2026-01-05T10:01:00.000Z", "Earlier"),
        customer("2026-01-05T10:02:00.000Z"),
        agent("2026-01-05T10:03:00.000Z", long),
      ].join("\n"),
    );
    const { entries } = await chat.readFromLatestCustomerMessage();
    expect(entries.map((e) => e.at)).toEqual([
      "2026-01-05T10:02:00.000Z",
      "2026-01-05T10:03:00.000Z",
    ]);
    expect(entries[1]).toMatchObject({ text: long });
  });

  test("gives the whole chat when it has no customer message", async () => {
    const { chat } = await chatWith(
      `[2026-01-05T10:00:00.000Z] operator {"sender":"user:3"}\n  Hello?\n`,
    );
    const { entries } = await chat.readFromLatestCustomerMessage();
    expect(entries.map((e) => e.kind)).toEqual(["message"]);
  });
});

describe("Conversation.readFromLatestCustomerMessage side effects", () => {
  test("does not change the file", async () => {
    const content = [
      customer("2026-01-05T10:00:00.000Z"),
      agent("2026-01-05T10:01:00.000Z", "Hi", "sending"),
    ].join("\n");
    const { chat, file } = await chatWith(content);
    const { entries } = await chat.readFromLatestCustomerMessage();
    expect(entries[1]).toMatchObject({ delivery: "sending" });
    expect(await Bun.file(file).text()).toBe(content);
  });

  test("reports damage after the latest customer message", async () => {
    const { chat, store } = await chatWith(
      `${customer("2026-01-05T10:00:00.000Z")}\n[not a header\n`,
    );
    expect((await chat.readFromLatestCustomerMessage()).damaged).toBe(true);
    expect(store.damagedCount).toBe(1);
  });
});

describe("ConversationStore files", () => {
  test("stores attachments inside the chat folder", async () => {
    const chat = (await ConversationStore.open(await temporaryRoot())).get(
      "c",
      "1",
    );
    const file = await chat.writeAttachment(
      new Blob([new Uint8Array([1, 2])]).stream(),
      "../../etc/passwd",
    );
    expect(file).toMatch(/^attachments\/[0-9a-f]{8}-passwd$/);
    expect([...((await chat.readAttachment(file)) ?? [])]).toEqual([1, 2]);
    expect(() => chat.readAttachment("../chat.txt")).toThrow();
  });

  test("keeps no partial file when the content fails", async () => {
    const root = await temporaryRoot();
    const chat = (await ConversationStore.open(root)).get("c", "1");
    const content = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.error(new Error("connection reset"));
      },
    });
    await expect(chat.writeAttachment(content, "photo.jpg")).rejects.toThrow(
      "connection reset",
    );
    expect(await readdir(join(root, "c/1/attachments"))).toEqual([]);
  });

  test("creates the chat folder at the first save, without an attachments folder", async () => {
    const root = await temporaryRoot();
    await (await ConversationStore.open(root)).get("c", "1").lock((edit) => {
      edit.add({
        kind: "note",
        author: "agent",
        at: new Date().toISOString(),
        text: "Nudge",
      });
      return edit.save();
    });

    expect(await readdir(join(root, "c/1"))).toEqual(["chat.txt"]);
  });

  test("rejects unsafe identifiers", async () => {
    const store = await ConversationStore.open(await temporaryRoot());
    expect(() => store.get("c", "../x")).toThrow();
  });
});

describe("ConversationStore attachment limit", () => {
  test("refuses an attachment larger than 20 MB and keeps no partial file", async () => {
    const root = await temporaryRoot();
    const chat = (await ConversationStore.open(root)).get("c", "1");
    const content = new Blob([new Uint8Array(20 * 1024 * 1024 + 1)]).stream();
    await expect(chat.writeAttachment(content, "big.pdf")).rejects.toThrow(
      "The file is larger than 20 MB",
    );
    expect(await readdir(join(root, "c/1/attachments"))).toEqual([]);
  });

  test("stores an attachment of exactly 20 MB", async () => {
    const chat = (await ConversationStore.open(await temporaryRoot())).get(
      "c",
      "1",
    );
    const file = await chat.writeAttachment(
      new Blob([new Uint8Array(20 * 1024 * 1024)]).stream(),
      "big.pdf",
    );
    expect((await chat.readAttachment(file))?.byteLength).toBe(
      20 * 1024 * 1024,
    );
  });

  test("gives no content for a stored attachment larger than 20 MB", async () => {
    const root = await temporaryRoot();
    await Bun.write(
      join(root, "c/1/attachments/big.pdf"),
      new Uint8Array(20 * 1024 * 1024 + 1),
    );
    const chat = (await ConversationStore.open(root)).get("c", "1");
    expect(await chat.readAttachment("attachments/big.pdf")).toBeUndefined();
  });
});
