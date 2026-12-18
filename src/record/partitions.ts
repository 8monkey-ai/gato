import { readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  type Entry,
  parseChat,
  serializeChat,
  serializeEntry,
} from "./chat-file.ts";
import { readText, writeAtomic } from "./text-file.ts";

const live = "chat.txt";
const monthOf = (at: string) => at.slice(0, 7);
const historyFile = (month: string) => `history/${month}.txt`;

// One calendar month in any timezone is shorter than 32 days, so the recent history of a turn is in chat.txt.
function liveStart() {
  const start = new Date(Date.now() - 32 * 24 * 60 * 60 * 1000);
  return new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth()),
  ).toISOString();
}

function parse(file: string, content = "") {
  const month = /^history\/(.+)\.txt$/.exec(file)?.[1];
  return parseChat(content, month ? `${month}-01T00:00:00.000Z` : "").entries;
}

const byTime = (a: Entry, b: Entry) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

// Skipping copies keeps an entry once when a save stopped between the history write and the chat.txt write.
function merge(first: readonly Entry[], second: readonly Entry[]) {
  const known = new Set(first.map(serializeEntry));
  return [
    ...first,
    ...second.filter((entry) => !known.has(serializeEntry(entry))),
  ].sort(byTime);
}

// A save moves only entries from before `start`, so later entries are all in chat.txt.
async function historyFiles(dir: string, since: string, start: string) {
  if (since >= start) return [];
  const names = await readdir(join(dir, "history")).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  return names
    .map((name) => /^(\d{4}-\d{2})\.txt$/.exec(name)?.[1] ?? "")
    .filter((month) => month >= monthOf(since) && month < monthOf(start))
    .sort()
    .map(historyFile);
}

type Opened = Map<string, string | undefined>;

// A file that was not opened keeps its own entries, and gets the new ones.
async function changedFiles(
  dir: string,
  opened: Opened,
  groups: Map<string, Entry[]>,
) {
  const files = [...new Set([...opened.keys(), ...groups.keys()])];
  const plans = await Promise.all(
    files.map(async (file) => {
      const group = groups.get(file) ?? [];
      const before = opened.has(file)
        ? opened.get(file)
        : await readText(join(dir, file));
      const after = opened.has(file)
        ? group
        : merge(parse(file, before), group);
      const content = serializeChat(after);
      const unchanged =
        content === before || (before === undefined && !after.length);
      return unchanged ? [] : [{ file, content }];
    }),
  );
  return plans.flat();
}

// Opens chat.txt, and the history files that can hold entries from `since` on.
export async function openPartitions(dir: string, since: Date) {
  const start = liveStart();
  const files = [
    ...(await historyFiles(dir, since.toISOString(), start)),
    live,
  ];
  const opened: Opened = new Map(
    await Promise.all(
      files.map(
        async (file) => [file, await readText(join(dir, file))] as const,
      ),
    ),
  );
  const parsed = files.map((file) => parse(file, opened.get(file)));

  return {
    entries: merge(parsed.slice(0, -1).flat(), parsed.at(-1) ?? []),
    async save(entries: readonly Entry[]) {
      const groups = Map.groupBy(entries, (entry) =>
        entry.at && entry.at < start ? historyFile(monthOf(entry.at)) : live,
      );
      const changed = await changedFiles(dir, opened, groups);
      // History files first, so that a stop between the writes leaves a copy and loses nothing.
      for (const history of [true, false])
        await Promise.all(
          changed
            .filter(({ file }) => (file !== live) === history)
            .map(async ({ file, content }) => {
              await writeAtomic(join(dir, file), content);
              if (opened.has(file)) opened.set(file, content);
            }),
        );
    },
  };
}
