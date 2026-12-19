import type { Connection, IncomingMessage } from "../channels/channel.ts";
import { log } from "../log.ts";
import type { Entry, MessageEntry } from "../record/chat-file.ts";
import type { Conversation, ConversationStore } from "../record/store.ts";
import { ensureFiles } from "./files.ts";
import { isMessage } from "./history.ts";
import { createTurnQueue, type RunTurn } from "./turn-queue.ts";

export function createConversationService(
  store: ConversationStore,
  runTurn: RunTurn,
) {
  const turns = createTurnQueue(runTurn);
  const pending = createPending();

  const accept = async (connection: Connection, message: IncomingMessage) => {
    const arrivedAt = Date.now();
    const conversation = store.get(connection.id, message.contact);
    const entry = await record(conversation, message, () => {
      if (message.role === "customer") turns.interrupt(conversation);
    });
    if (!entry) return;
    const where = { connection: connection.id, contact: message.contact };
    log.info("message.recorded", {
      ...where,
      ref: message.ref,
      role: message.role,
    });
    pending.track(
      ensureFiles(conversation, connection, entry)
        .catch((error: unknown) => {
          log.error("attachment.save_failed", { ...where, error });
        })
        .then(() => {
          if (message.role === "customer")
            turns.request(conversation, connection, "customer", arrivedAt);
        }),
    );
  };

  return {
    receive: (connection: Connection, message: IncomingMessage) => {
      const task = accept(connection, message);
      pending.track(task);
      return task;
    },
    requestTurn: turns.request,
    isBusy: turns.isBusy,
    stop: (graceMs: number) => stop(turns, pending, graceMs),
  };
}

// Messages that are still being recorded, and the downloads that come before their turns.
function createPending() {
  const work = new Set<Promise<unknown>>();
  return {
    track(task: Promise<unknown>) {
      work.add(task);
      const done = () => work.delete(task);
      task.then(done, done);
    },
    async settled() {
      while (work.size) await Promise.allSettled(work);
    },
  };
}

// Work that was accepted before the stop still gets its turn within the bound.
async function stop(
  turns: ReturnType<typeof createTurnQueue>,
  pending: ReturnType<typeof createPending>,
  graceMs: number,
) {
  const bound = Promise.withResolvers<void>();
  const timer = setTimeout(bound.resolve, graceMs);
  await Promise.race([pending.settled().then(turns.idle), bound.promise]);
  clearTimeout(timer);
  turns.close();
  await turns.idle();
}

export type ConversationService = ReturnType<typeof createConversationService>;

function record(
  conversation: Conversation,
  message: IncomingMessage,
  onNew: () => void,
) {
  // A repeated notification or an echo is near the time of the message that it repeats.
  const since = new Date(message.at.getTime() - 24 * 60 * 60 * 1000);
  return conversation.lock(async (edit) => {
    const echo =
      edit.entries.find((e) => isMessage(e) && e.ref === message.ref) ??
      (message.role === "agent"
        ? findUnconfirmed(edit.entries, message)
        : undefined);
    if (echo) {
      if (
        isMessage(echo) &&
        echo.role === "agent" &&
        echo.delivery !== "confirmed"
      ) {
        echo.delivery = "confirmed";
        echo.ref = message.ref;
        await edit.save();
      }
      return undefined;
    }
    onNew();
    const entry = toEntry(message);
    edit.add(entry);
    await edit.save().catch((error: unknown) => {
      edit.remove(entry);
      throw error;
    });
    return entry;
  }, since);
}

function toEntry(message: IncomingMessage): MessageEntry {
  return {
    kind: "message",
    role: message.role,
    at: message.at.toISOString(),
    ref: message.ref,
    ...(message.sender ? { sender: message.sender } : {}),
    ...(message.text ? { text: message.text } : {}),
    ...(message.attachments.length
      ? { attachments: message.attachments.map((a) => ({ ...a })) }
      : {}),
    ...(message.role === "agent" ? { delivery: "confirmed" as const } : {}),
  };
}

function findUnconfirmed(entries: readonly Entry[], message: IncomingMessage) {
  return entries.find(
    (e) =>
      isMessage(e) &&
      e.role === "agent" &&
      !e.ref &&
      e.delivery === "uncertain" &&
      (e.text ?? "") === (message.text ?? ""),
  );
}
