import { join } from "node:path";

import { z } from "zod";

import { log } from "../log.ts";
import { writeAtomic } from "./write-atomic.ts";

const listFile = z.record(z.string(), z.iso.datetime());

// The ids of the chats that the store saved within `keepMs`, so that a nudge check reads no chat folder to find them.
export async function openRecentChats(root: string, keepMs: number) {
  const file = join(root, "recent-chats.json");
  const saved = await read(file);
  const dropOld = () => {
    const oldest = Date.now() - keepMs;
    for (const [id, at] of saved) if (at < oldest) saved.delete(id);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Each write is an upload on a bucket mount, so saves within 10 seconds share one write.
  const writeLater = () => {
    timer ??= setTimeout(() => void flush(), 10_000).unref();
  };
  let writing = Promise.resolve();
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    dropOld();
    const content = JSON.stringify(
      Object.fromEntries(
        [...saved].map(([id, at]) => [id, new Date(at).toISOString()]),
      ),
    );
    writing = writing
      .then(() => writeAtomic(file, content))
      .catch((error: unknown) => {
        log.error("record.recent_chats_write_failed", { error });
        writeLater();
      });
    return writing;
  };
  return {
    record(id: string) {
      saved.set(id, Date.now());
      writeLater();
    },
    ids() {
      dropOld();
      return [...saved.keys()];
    },
    flush,
  };
}

// A missing file is the normal first start, and an I/O error stops the start, so that no write replaces a good file.
async function read(file: string) {
  const text = await Bun.file(file)
    .text()
    .catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
  if (text === undefined) return new Map<string, number>();
  const json = parseJson(text);
  const parsed = listFile.safeParse(json);
  if (!parsed.success) {
    log.warn("record.recent_chats_unreadable", {
      problem:
        json === undefined
          ? "The file is not JSON"
          : z.prettifyError(parsed.error),
    });
    return new Map<string, number>();
  }
  return new Map(
    Object.entries(parsed.data).map(([id, at]) => [id, Date.parse(at)]),
  );
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
