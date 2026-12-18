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
const day = 24 * 60 * 60 * 1000;

// One calendar month in any timezone is shorter than 32 days, so the recent history of a turn is in chat.txt.
function liveStart(now: number) {
  const start = new Date(now - 32 * day);
  return new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth()),
  ).toISOString();
}

const monthOf = (at: string) => at.slice(0, 7);
const historyFile = (month: string) => `history/${month}.txt`;

function parse(file: string, content = "") {
  const month = /^history\/(\d{4}-\d{2})\.txt$/.exec(file)?.[1];
  return parseChat(content, month ? `${month}-01T00:00:00.000Z` : "").entries;
}

const byTime = (a: Entry, b: Entry) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

// Skipping copies keeps an entry once when a save stopped between the history write and the chat.txt write.
function merge(first: readonly Entry[], second: readonly Entry[]) {
  if (!first.length) return [...second].sort(byTime);
  const known = new Set(first.map(serializeEntry));
  return [
    ...first,
    ...second.filter((entry) => !known.has(serializeEntry(entry))),
  ].sort(byTime);
}

// A save moves only entries from before liveStart, so later entries are all in chat.txt.
async function historyMonths(
  dir: string,
  since: Date | undefined,
  start: string,
) {
  if (since && since.toISOString() >= start) return [];
  const names = await readdir(join(dir, "history")).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const from = since ? monthOf(since.toISOString()) : "";
  return names
    .map((name) => /^(\d{4}-\d{2})\.txt$/.exec(name)?.[1])
    .filter(
      (month): month is string =>
        !!month && month >= from && month < monthOf(start),
    )
    .sort();
}

type Loaded = Map<string, string | undefined>;

// A file that the record did not open keeps its own entries, and gets the new ones.
async function changedFiles(
  dir: string,
  loaded: Loaded,
  entries: readonly Entry[],
) {
  const start = liveStart(Date.now());
  const groups = Map.groupBy(entries, (entry) =>
    entry.at && entry.at < start ? historyFile(monthOf(entry.at)) : live,
  );
  const files = [...new Set([...loaded.keys(), ...groups.keys()])];
  const plans = await Promise.all(
    files.map(async (file) => {
      const group = groups.get(file) ?? [];
      if (loaded.has(file))
        return { file, before: loaded.get(file), after: group };
      const before = await readText(join(dir, file));
      return { file, before, after: merge(parse(file, before), group) };
    }),
  );
  return plans
    .filter((plan) => plan.before !== undefined || plan.after.length > 0)
    .map(({ file, before, after }) => ({
      file,
      before,
      content: serializeChat(after),
    }))
    .filter((plan) => plan.content !== plan.before);
}

// Opens chat.txt, and the history files when entries from `since` can be in them. `undefined` opens all.
export async function openPartitions(dir: string, since: Date | undefined) {
  const months = await historyMonths(dir, since, liveStart(Date.now()));
  const files = [...months.map(historyFile), live];
  const contents = await Promise.all(files.map((f) => readText(join(dir, f))));
  const loaded: Loaded = new Map(files.map((file, i) => [file, contents[i]]));
  const parsed = files.map((file, i) => parse(file, contents[i]));
  const write = async (file: string, content: string) => {
    await writeAtomic(join(dir, file), content);
    if (loaded.has(file)) loaded.set(file, content);
  };
  return {
    entries: merge(parsed.slice(0, -1).flat(), parsed.at(-1) ?? []),
    async save(entries: readonly Entry[]) {
      const changed = await changedFiles(dir, loaded, entries);
      const writes = (history: boolean) =>
        Promise.all(
          changed
            .filter(({ file }) => (file !== live) === history)
            .map(({ file, content }) => write(file, content)),
        );
      // History files first, so that a stop between the writes leaves a copy and loses nothing.
      await writes(true);
      await writes(false);
    },
  };
}
