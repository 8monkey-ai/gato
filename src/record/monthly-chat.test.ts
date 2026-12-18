import { expect, test } from "bun:test";
import { mkdtemp, readdir, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Entry } from "./chat-file.ts";
import { hasChangedSince, openMonthlyChat } from "./monthly-chat.ts";

const note = (at: string, text = "Nudge"): Entry => ({
  kind: "note",
  author: "agent",
  at,
  text,
});

async function chatDir(files: Record<string, string> = {}) {
  const dir = join(await mkdtemp(join(tmpdir(), "gato-months-")), "chat");
  for (const [name, content] of Object.entries(files))
    await Bun.write(join(dir, name), content);
  return dir;
}

const january = '[2026-01-31T23:00:00.000Z] note {"author":"agent"}\n  Old\n';

test("saves each entry in the file of its UTC month", async () => {
  const dir = await chatDir();
  const chat = await openMonthlyChat(dir, undefined);
  chat.add(note("2026-02-01T00:00:00.000Z", "February"));
  chat.add(note("2026-01-31T23:59:59.999Z", "January"));
  await chat.save();

  expect((await readdir(dir)).sort()).toEqual(["2026-01.txt", "2026-02.txt"]);
  expect(await Bun.file(join(dir, "2026-01.txt")).text()).toBe(
    '[2026-01-31T23:59:59.999Z] note {"author":"agent"}\n  January\n',
  );
  expect(chat.entries.map((e) => "text" in e && e.text)).toEqual([
    "January",
    "February",
  ]);
});

test("reads only the files from the month of the start time on", async () => {
  const dir = await chatDir({
    "2025-12.txt": "[not a header\n",
    "2026-01.txt": january,
    "2026-02.txt":
      '[2026-02-02T10:00:00.000Z] note {"author":"agent"}\n  New\n',
    "notes.md": "not a month",
  });
  const chat = await openMonthlyChat(dir, new Date("2026-01-15T00:00:00Z"));
  expect(chat.damaged).toBe(0);
  expect(chat.entries.map((e) => e.at)).toEqual([
    "2026-01-31T23:00:00.000Z",
    "2026-02-02T10:00:00.000Z",
  ]);
  expect(() => chat.add(note("2025-12-31T23:59:59.999Z"))).toThrow();
  expect((await openMonthlyChat(dir, undefined)).damaged).toBe(1);
});

test("writes only the months that changed", async () => {
  const dir = await chatDir({ "2026-01.txt": january });
  const old = new Date("2026-01-31T23:00:00Z");
  await utimes(join(dir, "2026-01.txt"), old, old);
  const chat = await openMonthlyChat(dir, undefined);
  chat.add(note("2026-02-01T00:00:00.000Z"));
  await chat.save();

  expect(await hasChangedSince(dir, Date.parse("2026-01-01T00:00:00Z"))).toBe(
    true,
  );
  expect(Bun.file(join(dir, "2026-01.txt")).lastModified).toBe(old.getTime());
});

test("a chat changed since a time only through a file of that month or later", async () => {
  const dir = await chatDir({ "2026-01.txt": january });
  expect(await hasChangedSince(dir, Date.parse("2026-01-01T00:00:00Z"))).toBe(
    true,
  );
  expect(await hasChangedSince(dir, Date.parse("2026-02-01T00:00:00Z"))).toBe(
    false,
  );
  expect(await hasChangedSince(join(dir, "missing"), 0)).toBe(false);
});
