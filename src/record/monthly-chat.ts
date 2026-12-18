import { mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { type Entry, parseChat, serializeChat } from "./chat-file.ts";
import { writeAtomic } from "./write-atomic.ts";

type MonthFile = { saved: string; entries: Entry[] };

const monthOf = (time: Date) => time.toISOString().slice(0, 7);

// Opens the monthly chat files from the month of `since` on, or all of them without `since`.
export async function openMonthlyChat(
  chatDir: string,
  since: Date | undefined,
) {
  const first = since && monthOf(since);
  const files = new Map<string, MonthFile>();
  let damaged = 0;
  for (const [month, saved] of await readMonths(chatDir, first)) {
    const parsed = parseChat(saved);
    damaged += parsed.damaged;
    files.set(month, { saved, entries: sorted(parsed.entries) });
  }
  const entries = sorted([...files.values()].flatMap((file) => file.entries));
  return {
    entries,
    damaged,
    add(entry: Entry) {
      const month = monthOf(new Date(entry.at));
      if (first && month < first)
        throw new Error(`The entry at ${entry.at} is before the opened months`);
      const file = files.get(month) ?? { saved: "", entries: [] };
      files.set(month, file);
      insertSorted(file.entries, entry);
      insertSorted(entries, entry);
    },
    remove(entry: Entry) {
      for (const list of [
        entries,
        ...[...files.values()].map((f) => f.entries),
      ])
        if (list.includes(entry)) list.splice(list.indexOf(entry), 1);
    },
    async save() {
      await mkdir(chatDir, { recursive: true });
      await Promise.all(
        [...files].map(async ([month, file]) => {
          const content = serializeChat(file.entries);
          if (content === file.saved) return;
          await writeAtomic(join(chatDir, `${month}.txt`), content);
          file.saved = content;
        }),
      );
    },
  };
}

// Each save writes only the months that it changes, so a chat with an entry at or after `time` has a file of that month or later that changed at or after `time`.
export async function hasChangedSince(chatDir: string, time: number) {
  const months = await monthsFrom(chatDir, monthOf(new Date(time)));
  const modified = await Promise.all(
    months.map((month) =>
      stat(join(chatDir, `${month}.txt`)).then((s) => s.mtimeMs),
    ),
  );
  return modified.some((at) => at >= time);
}

async function readMonths(chatDir: string, first: string | undefined) {
  const months = await monthsFrom(chatDir, first);
  return Promise.all(
    months.map(
      async (month) =>
        [month, await Bun.file(join(chatDir, `${month}.txt`)).text()] as const,
    ),
  );
}

async function monthsFrom(chatDir: string, first: string | undefined) {
  const names = await readdir(chatDir).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  return names
    .map((name) => /^(\d{4}-\d{2})\.txt$/.exec(name)?.[1])
    .filter((month): month is string => !!month && (!first || month >= first))
    .sort();
}

const sorted = (entries: Entry[]) =>
  entries.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

function insertSorted(entries: Entry[], entry: Entry) {
  let index = entries.length;
  while (index > 0 && (entries[index - 1]?.at ?? "") > entry.at) index--;
  entries.splice(index, 0, entry);
}
