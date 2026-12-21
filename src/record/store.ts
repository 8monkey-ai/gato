import { open, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import pLimit from "p-limit";

import { log } from "../log.ts";
import {
  type Attachment,
  byTime,
  type Entry,
  fromLatestHeader,
  type MessageEntry,
  parseChat,
} from "./chat-file.ts";
import { openPartitions } from "./partitions.ts";
import { readText, writeAtomic } from "./text-file.ts";

type Summary = { at: string; text: string };

export type Chat = { entries: readonly Entry[]; damaged: boolean };

type Edit = Chat & {
  add(entry: Entry): void;
  remove(entry: Entry): void;
  save(): Promise<void>;
};

type Shared = { locks: Map<string, Promise<unknown>>; damaged: Set<string> };

const safeId = /^[A-Za-z0-9_-]{1,128}$/;

const maxAttachmentBytes = 20 * 1024 * 1024;

export class Conversation {
  constructor(
    readonly connection: string,
    readonly contact: string,
    private readonly dir: string,
    private readonly shared: Shared,
  ) {}

  get id() {
    return `${this.connection}/${this.contact}`;
  }

  get logFields() {
    return { connection: this.connection, contact: this.contact };
  }

  // `since` is the earliest time of the entries that the work uses. Earlier entries can be missing.
  lock<T>(
    work: (edit: Edit) => T | Promise<T>,
    since = new Date(),
  ): Promise<T> {
    const { locks } = this.shared;
    const result = (locks.get(this.id) ?? Promise.resolve()).then(async () =>
      work(await this.#open(since)),
    );
    const tail = result.catch(() => undefined);
    locks.set(this.id, tail);
    void tail.then(() => {
      if (locks.get(this.id) === tail) locks.delete(this.id);
    });
    return result;
  }

  append(entry: Entry) {
    return this.lock(async (edit) => {
      edit.add(entry);
      await edit.save();
    }, new Date(entry.at));
  }

  read(since?: Date): Promise<Chat> {
    return this.lock(({ entries, damaged }) => ({ entries, damaged }), since);
  }

  // Activity before the latest customer message cannot make a chat due, so a nudge check reads only the rest.
  // This read takes no lock and writes nothing, because the locked read checks the whole chat again before a nudge.
  async readFromLatestCustomerMessage(): Promise<Chat> {
    const tail = await readFromLatestHeader(
      join(this.dir, "chat.txt"),
      "customer",
    );
    const parsed = parseChat(tail);
    return parsed.damaged
      ? this.read()
      : { entries: parsed.entries.sort(byTime), damaged: false };
  }

  updateAttachment(
    message: MessageEntry,
    attachment: Attachment,
    fields: Partial<Attachment>,
  ) {
    const index = message.attachments?.indexOf(attachment) ?? -1;
    return this.lock(async (edit) => {
      const stored = edit.entries.find(
        (e) =>
          e.kind === "message" &&
          e.at === message.at &&
          e.role === message.role &&
          e.ref === message.ref,
      );
      const target =
        stored?.kind === "message" ? stored.attachments?.[index] : undefined;
      if (!target) return;
      Object.assign(target, fields);
      await edit.save();
    }, new Date(message.at));
  }

  async #open(since: Date): Promise<Edit> {
    const record = await openPartitions(this.dir, since);
    const { entries } = record;
    const damaged = entries.filter((e) => e.kind === "damaged").length;
    this.#report(damaged);
    const save = () => record.save(entries);
    if (markInterruptedSends(entries, this.logFields)) await save();
    return {
      entries,
      damaged: damaged > 0,
      add: (entry) => {
        let index = entries.length;
        while (index > 0 && (entries[index - 1]?.at ?? "") > entry.at) index--;
        entries.splice(index, 0, entry);
      },
      remove: (entry) => {
        entries.splice(entries.indexOf(entry), 1);
      },
      save,
    };
  }

  #report(damaged: number) {
    const known = this.shared.damaged;
    if (!damaged) {
      known.delete(this.id);
    } else if (!known.has(this.id)) {
      known.add(this.id);
      log.error("record.damaged", { ...this.logFields, entries: damaged });
    }
  }

  async writeAttachment(
    content: ReadableStream<Uint8Array>,
    name: string,
  ): Promise<string> {
    const file = `attachments/${crypto.randomUUID().slice(0, 8)}-${safeFileName(name)}`;
    const path = join(this.dir, file);
    try {
      await Bun.write(path, content.pipeThrough(sizeLimit()));
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    }
    return file;
  }

  // Gives no content for a file over the attachment limit, for example from an import.
  readAttachment(file: string): Promise<Uint8Array | undefined> {
    if (!/^attachments\/(?!\.\.?$)[^/\\]+$/.test(file)) {
      throw new Error(`Attachment path is outside the chat folder: ${file}`);
    }
    const attachment = Bun.file(join(this.dir, file));
    return attachment.size > maxAttachmentBytes
      ? Promise.resolve(undefined)
      : attachment.bytes();
  }

  async readSummary(): Promise<Summary | undefined> {
    const content = await readText(join(this.dir, "summary.txt"));
    return content === undefined ? undefined : parseSummary(content);
  }

  async saveSummary(summary: Summary) {
    await writeAtomic(
      join(this.dir, "summary.txt"),
      `Summarized at: ${summary.at}\n\n${summary.text}\n`,
    );
  }
}

export class ConversationStore {
  readonly #shared: Shared = { locks: new Map(), damaged: new Set() };

  private constructor(private readonly root: string) {}

  static async open(root: string): Promise<ConversationStore> {
    if (!(await stat(root)).isDirectory())
      throw new Error(`${root} is not a folder`);
    const probe = join(root, ".write-check");
    await Bun.write(probe, "ok");
    // An instance that starts at the same time can remove the file first.
    await rm(probe, { force: true });
    return new ConversationStore(root);
  }

  get(connection: string, contact: string): Conversation {
    if (!safeId.test(connection) || !safeId.test(contact)) {
      throw new Error(
        `Unsafe conversation identifier: ${connection}/${contact}`,
      );
    }
    return new Conversation(
      connection,
      contact,
      join(this.root, connection, contact),
      this.#shared,
    );
  }

  get damagedCount() {
    return this.#shared.damaged.size;
  }

  // chat.txt holds the latest entries, and a save that changes it renews it, so its modification time is never earlier than the latest entry.
  async changedSince(connection: string, time: number) {
    const dir = join(this.root, connection);
    const contacts = (
      await readdir(dir, { withFileTypes: true }).catch(() => [])
    )
      .filter((item) => item.isDirectory() && safeId.test(item.name))
      .map((item) => item.name);
    const changed = await pLimit(32).map(contacts, async (contact) => {
      const modified = await stat(join(dir, contact, "chat.txt")).then(
        (s) => s.mtimeMs,
        () => 0,
      );
      return modified >= time ? [this.get(connection, contact)] : [];
    });
    return changed.flat();
  }
}

// A send holds the lock, so "sending" on disk is from a stopped process, a failed write, or the other instance during a deployment.
function markInterruptedSends(
  entries: Entry[],
  logFields: Conversation["logFields"],
) {
  const interrupted = entries.filter(
    (e): e is MessageEntry => e.kind === "message" && e.delivery === "sending",
  );
  for (const entry of interrupted) {
    entry.delivery = "uncertain";
    log.warn("delivery.uncertain_after_restart", {
      ...logFields,
      at: entry.at,
    });
  }
  return interrupted.length > 0;
}

// Reads back from the end in growing steps, so the cost follows the length of the tail and not of the file.
// The open handle keeps the file that it opened, so an atomic save during the read cannot mix two versions.
async function readFromLatestHeader(path: string, tag: string) {
  const handle = await open(path);
  try {
    const { size } = await handle.stat();
    for (let length = 65_536; ; length *= 2) {
      const start = Math.max(0, size - length);
      const { buffer, bytesRead } = await handle.read(
        Buffer.alloc(size - start),
        0,
        size - start,
        start,
      );
      const text = (start ? "" : "\n") + buffer.toString("utf8", 0, bytesRead);
      const tail = fromLatestHeader(text, tag);
      if (tail !== undefined || !start) return tail ?? text;
    }
  } finally {
    await handle.close();
  }
}

function parseSummary(content: string): Summary | undefined {
  const match = /^Summarized at: (\S+)\n\n([\s\S]*?)\n?$/.exec(content);
  const at = match?.[1] && new Date(match[1]);
  return at && !Number.isNaN(at.getTime())
    ? { at: at.toISOString(), text: match[2] ?? "" }
    : undefined;
}

function sizeLimit() {
  let size = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > maxAttachmentBytes)
        throw new Error(
          `The file is larger than ${maxAttachmentBytes / 1024 / 1024} MB`,
        );
      controller.enqueue(chunk);
    },
  });
}

function safeFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "";
  return (
    base
      .replace(/[^\w.-]+/g, "_")
      .replace(/^\.+/, "")
      .slice(-80) || "file"
  );
}
