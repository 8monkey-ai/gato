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

type Queue = { closed: boolean; states: Map<string, State> };

export function createTurnQueue(runTurn: RunTurn) {
  const states = new Map<string, State>();
  const control: Queue = { closed: false, states };

  const request = (
    conversation: Conversation,
    connection: Connection,
    trigger: Trigger,
    pacingFrom: number,
  ) => {
    const state = states.get(conversation.id) ?? {};
    const busy = state.running || state.wanted;
    if (control.closed || (trigger === "nudge" && busy)) return;
    if (trigger === "customer" || !state.wanted)
      state.wanted = { trigger, pacingFrom };
    states.set(conversation.id, state);
    state.running ??= drain(runTurn, conversation, connection, state, control);
  };

  return {
    request,
    close: () => {
      control.closed = true;
      for (const state of states.values()) state.controller?.abort("shutdown");
    },
    idle: () =>
      Promise.all([...states.values()].flatMap((s) => s.running ?? [])),
    interrupt: (conversation: Conversation) =>
      states.get(conversation.id)?.controller?.abort("interrupted"),
    isBusy: (conversation: Conversation) =>
      !!states.get(conversation.id)?.running,
  };
}

async function drain(
  runTurn: RunTurn,
  conversation: Conversation,
  connection: Connection,
  state: State,
  control: Queue,
) {
  while (state.wanted && !control.closed) {
    const { trigger, pacingFrom } = state.wanted;
    state.wanted = undefined;
    state.controller = new AbortController();
    await runTurn(
      conversation,
      connection,
      trigger,
      pacingFrom,
      state.controller.signal,
    ).catch((error: unknown) => {
      const where = {
        connection: connection.id,
        contact: conversation.contact,
      };
      log.error("turn.crashed", { ...where, error });
    });
  }
  control.states.delete(conversation.id);
}
