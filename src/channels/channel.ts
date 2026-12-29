import type { Env } from "../env.ts";
import type { AttachmentKind, Role } from "../record/chat-file.ts";

export type IncomingMessage = {
  contact: string;
  ref: string;
  role: Role;
  sender?: string;
  at: Date;
  text?: string;
  attachments: {
    kind: AttachmentKind;
    source: string;
    name?: string;
    mime?: string;
  }[];
};

// A platform time in whole seconds: the message was sent in that second, and not after it arrived.
export function fromSeconds(seconds: number, receivedAt = Date.now()): Date {
  return new Date(Math.min(receivedAt, seconds * 1000 + 999));
}

export type Receiver = (
  connection: Connection,
  message: IncomingMessage,
) => Promise<void>;

export type MediaKind = Exclude<AttachmentKind, "other">;

export type Outgoing = { text: string } | { media: MediaKind; url: string };

export class SendError extends Error {
  constructor(
    message: string,
    readonly outcome: "temporary" | "refused" | "uncertain",
    readonly retryAfterMs = 1000,
  ) {
    super(message);
  }
}

// Without a status, the platform did not answer, so the message can have arrived.
export function sendErrorFor(
  status: number | undefined,
  message: string,
  retryAfterSeconds = 1,
) {
  if (status === 429)
    return new SendError(message, "temporary", retryAfterSeconds * 1000);
  const uncertain = status === undefined || status >= 500;
  return new SendError(message, uncertain ? "uncertain" : "refused");
}

// fetch in Bun also reads file: URLs, and these could name the files of other chats.
export async function downloadFile(url: string) {
  const protocol = URL.parse(url)?.protocol;
  if (protocol !== "https:" && protocol !== "http:")
    throw new Error("The address is not an HTTP or HTTPS URL");
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok)
    throw new Error(`Download failed with HTTP ${response.status}`);
  return {
    content: response.body ?? new ReadableStream<Uint8Array>(),
    mime: response.headers.get("content-type") ?? undefined,
  };
}

export type HandoffCause = "out-of-scope" | "error";

export interface Connection {
  readonly id: string;
  readonly label: string;
  readonly maxTextLength: number;
  readonly media: ReadonlySet<MediaKind>;
  readonly routes: Record<string, (request: Request) => Promise<Response>>;
  readonly reconciled: Promise<void>;
  start(receive: Receiver): Promise<void>;
  stop(): Promise<void>;
  isAgentOwned(contact: string): Promise<boolean>;
  send(contact: string, message: Outgoing): Promise<string>;
  download(
    source: string,
  ): Promise<{ content: ReadableStream<Uint8Array>; mime?: string }>;
  typing?(contact: string): Promise<void>;
  note?(contact: string, text: string): Promise<void>;
  handoff?(contact: string, reason: string, cause: HandoffCause): Promise<void>;
}

export type ChannelFactory = (env: Env) => Promise<Connection[]>;
