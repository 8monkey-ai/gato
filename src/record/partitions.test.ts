import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Entry } from "./chat-file.ts";
import { openPartitions } from "./partitions.ts";

const day = 24 * 60 * 60 * 1000;
const now = Date.now();
const daysAgo = (days: number) => new Date(now - days * day);
const at = (days: number) => daysAgo(days).toISOString();
const month = (days: number) => at(days).slice(0, 7);
const customer = (days: number, text: string) =>
  `[${at(days)}] customer\n  ${text}\n`;

async function chatFolder(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "gato-partitions-"));
  for (const [file, content] of Object.entries(files))
    await Bun.write(join(dir, file), content);
  return dir;
}

const text = (dir: string, file: string) => Bun.file(join(dir, file)).text();
const texts = (entries: readonly Entry[]) =>
  entries.map((e) => ("text" in e ? e.text : e.kind));

describe("record partitions: reads", () => {
  test("reads no history file for entries from the latest 32 days", async () => {
    const dir = await chatFolder({
      [`history/${month(70)}.txt`]: customer(70, "Old"),
      "chat.txt": customer(2, "New"),
    });
    expect(texts((await openPartitions(dir, daysAgo(31))).entries)).toEqual([
      "New",
    ]);
  });

  test("reads the history files from the month of the start time", async () => {
    const dir = await chatFolder({
      [`history/${month(120)}.txt`]: customer(120, "Oldest"),
      [`history/${month(70)}.txt`]: customer(70, "Old"),
      "chat.txt": customer(2, "New"),
    });
    expect(texts((await openPartitions(dir, daysAgo(70))).entries)).toEqual([
      "Old",
      "New",
    ]);
  });
});

describe("record partitions: moves", () => {
  test("a save moves entries of old months from chat.txt into their history files", async () => {
    const dir = await chatFolder({
      "chat.txt": [
        customer(120, "Oldest"),
        customer(70, "Old"),
        customer(2, "New"),
      ].join("\n"),
    });
    const record = await openPartitions(dir, new Date(0));
    expect(texts(record.entries)).toEqual(["Oldest", "Old", "New"]);
    await record.save(record.entries);

    expect(await text(dir, "chat.txt")).toBe(customer(2, "New"));
    expect(await text(dir, `history/${month(120)}.txt`)).toBe(
      customer(120, "Oldest"),
    );
    expect(await text(dir, `history/${month(70)}.txt`)).toBe(
      customer(70, "Old"),
    );
    expect(texts((await openPartitions(dir, new Date(0))).entries)).toEqual([
      "Oldest",
      "Old",
      "New",
    ]);
  });

  test("keeps the latest 32 days in chat.txt", async () => {
    const dir = await chatFolder({ "chat.txt": customer(32, "Recent") });
    const record = await openPartitions(dir, new Date(0));
    await record.save(record.entries);
    expect(await text(dir, "chat.txt")).toBe(customer(32, "Recent"));
    expect(await readdir(dir)).toEqual(["chat.txt"]);
  });

  test("adds a late entry to its history file and keeps the entries there", async () => {
    const dir = await chatFolder({
      [`history/${month(70)}.txt`]: customer(70, "Old"),
      "chat.txt": customer(2, "New"),
    });
    const record = await openPartitions(dir, daysAgo(1));
    const late = { kind: "message", role: "customer", at: at(69.9) } as const;
    await record.save([{ ...late, text: "Late" }, ...record.entries]);

    expect(await text(dir, `history/${month(70)}.txt`)).toBe(
      [customer(70, "Old"), customer(69.9, "Late")].join("\n"),
    );
    expect(await text(dir, "chat.txt")).toBe(customer(2, "New"));
  });
});

describe("record partitions: writes", () => {
  test("a second save keeps the entries of a history file that it did not open", async () => {
    const dir = await chatFolder({
      [`history/${month(70)}.txt`]: customer(70, "Old"),
      "chat.txt": [customer(69.9, "Moved"), customer(2, "New")].join("\n"),
    });
    const record = await openPartitions(dir, daysAgo(1));
    await record.save(record.entries);
    await record.save([
      ...record.entries,
      { kind: "note", author: "agent", at: at(0), text: "Nudge" },
    ]);
    expect(await text(dir, `history/${month(70)}.txt`)).toBe(
      [customer(70, "Old"), customer(69.9, "Moved")].join("\n"),
    );
  });
});

describe("record partitions: copies and unchanged files", () => {
  test("keeps one copy of an entry that is in a history file and in chat.txt", async () => {
    const dir = await chatFolder({
      [`history/${month(70)}.txt`]: customer(70, "Old"),
      "chat.txt": [customer(70, "Old"), customer(2, "New")].join("\n"),
    });
    expect(texts((await openPartitions(dir, new Date(0))).entries)).toEqual([
      "Old",
      "New",
    ]);
    const record = await openPartitions(dir, daysAgo(1));
    await record.save(record.entries);
    expect(await text(dir, `history/${month(70)}.txt`)).toBe(
      customer(70, "Old"),
    );
    expect(await text(dir, "chat.txt")).toBe(customer(2, "New"));
  });

  test("does not write a file that did not change", async () => {
    const dir = await chatFolder({
      [`history/${month(70)}.txt`]: customer(70, "Old"),
      "chat.txt": customer(2, "New"),
    });
    const old = new Date(now - 60 * day);
    await utimes(join(dir, `history/${month(70)}.txt`), old, old);
    const record = await openPartitions(dir, new Date(0));
    await record.save([
      ...record.entries,
      { kind: "note", author: "agent", at: at(0), text: "Nudge" },
    ]);
    const history = await stat(join(dir, `history/${month(70)}.txt`));
    expect(history.mtimeMs).toBe(old.getTime());
    expect(await text(dir, "chat.txt")).toContain("Nudge");
  });

  test("keeps a damaged block at the start of a history file in that file", async () => {
    const dir = await chatFolder({
      [`history/${month(70)}.txt`]: `[bad\n\n${customer(70, "Old")}`,
      "chat.txt": customer(2, "New"),
    });
    const record = await openPartitions(dir, new Date(0));
    const late = { kind: "message", role: "customer", at: at(69.9) } as const;
    await record.save([...record.entries, { ...late, text: "Late" }]);
    expect(await text(dir, `history/${month(70)}.txt`)).toBe(
      `[bad\n\n${customer(70, "Old")}\n${customer(69.9, "Late")}`,
    );
    expect(await text(dir, "chat.txt")).not.toContain("[bad");
  });
});
