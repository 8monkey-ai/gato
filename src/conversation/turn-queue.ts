import type { Connection } from "../channels/channel.ts";
import { log } from "../log.ts";
import type { Trigger } from "../record/chat-file.ts";
import type { Conversation } from "../record/store.ts";

export type RunTurn = (
  conversation: Conversation,
  connection: Connection,
  trigger: Trigger,
  pacingFrom: number,
  interruption: AbortSignal,
) => Promise<void>;

type State = {
  wanted?: { trigger: Trigger; pacingFrom: number };
  controller?: AbortController;
  running?: Promise<void>;
};

export function createTurnQueue(runTurn: RunTurn) {
  const states = new Map<string, State>();
  let stopping = false;

  const drain = async (
    conversation: Conversation,
    connection: Connection,
    state: State,
  ) => {
    while (state.wanted && !stopping) {
      const { trigger, pacingFrom } = state.wanted;
      state.wanted = undefined;
      state.controller = new AbortController();
      const { signal } = state.controller;
      try {
        await runTurn(conversation, connection, trigger, pacingFrom, signal);
      } catch (error) {
        log.error("turn.crashed", { ...conversation.logFields, error });
      }
    }
    states.delete(conversation.id);
  };

  return {
    request: (
      conversation: Conversation,
      connection: Connection,
      trigger: Trigger,
      pacingFrom: number,
    ) => {
      const state = states.get(conversation.id) ?? {};
      const busy = state.running || state.wanted;
      if (stopping || (trigger === "nudge" && busy)) return;
      if (trigger === "customer" || !state.wanted)
        state.wanted = { trigger, pacingFrom };
      states.set(conversation.id, state);
      state.running ??= drain(conversation, connection, state);
    },
    stop: async (graceMs: number) => {
      stopping = true;
      const timer = setTimeout(() => {
        for (const s of states.values()) s.controller?.abort("shutdown");
      }, graceMs);
      await Promise.all([...states.values()].flatMap((s) => s.running ?? []));
      clearTimeout(timer);
    },
    interrupt: (conversation: Conversation) =>
      states.get(conversation.id)?.controller?.abort("interrupted"),
    isBusy: (conversation: Conversation) =>
      !!states.get(conversation.id)?.running,
  };
}
