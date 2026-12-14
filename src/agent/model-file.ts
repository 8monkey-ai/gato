import type { Config } from "../config.ts";
import type { Attachment } from "../record/chat-file.ts";
import { isPasswordProtected } from "./protected-pdf.ts";

type PreparedKind = keyof Config["models"]["preparation"];

export const isPreparedKind = (kind: string): kind is PreparedKind =>
  ["image", "document", "audio"].includes(kind);

/** The file goes to no model. A statement with the reason replaces it. */
export class ReplacedFileError extends Error {}

const defaultMediaTypes: Record<PreparedKind, string> = {
  image: "image/jpeg",
  document: "application/pdf",
  audio: "audio/ogg",
};

// The model provider finds the format from the type without parameters such as "; codecs=opus".
const baseType = (mime: string | undefined) =>
  mime?.split(";")[0]?.trim().toLowerCase();

export async function modelFile(
  kind: PreparedKind,
  attachment: Attachment,
  data: Uint8Array,
) {
  const file = { type: "file", filename: attachment.name } as const;
  const mediaType = baseType(attachment.mime) || defaultMediaTypes[kind];
  if (mediaType === "application/pdf" && (await isPasswordProtected(data)))
    throw new ReplacedFileError("the PDF is password-protected");
  return { ...file, data, mediaType };
}

export type ModelFile = Awaited<ReturnType<typeof modelFile>>;
