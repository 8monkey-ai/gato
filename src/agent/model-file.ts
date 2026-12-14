import { extname } from "node:path";

import type { Config } from "../config.ts";
import type { Attachment } from "../record/chat-file.ts";
import { isPasswordProtected } from "./protected-pdf.ts";

type PreparedKind = keyof Config["models"]["preparation"];

export const isPreparedKind = (kind: string): kind is PreparedKind =>
  ["image", "document", "audio"].includes(kind);

/** The file goes to no model. A statement with the reason replaces it. */
export class ReplacedFileError extends Error {}

const defaultMediaTypes = { document: "application/pdf", audio: "audio/ogg" };

const modelImageTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

const imageExtensions: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
};

// The model provider finds the format from the type without parameters such as "; codecs=opus".
const baseType = (mime: string | undefined) =>
  mime?.split(";")[0]?.trim().toLowerCase();

function imageFormat(attachment: Attachment) {
  const type = baseType(attachment.mime);
  if (type && type !== "application/octet-stream") return type;
  const name = attachment.name ?? attachment.file ?? "";
  return imageExtensions[extname(name).toLowerCase()];
}

export async function modelFile(
  kind: PreparedKind,
  attachment: Attachment,
  data: Uint8Array,
) {
  const file = { type: "file", filename: attachment.name } as const;
  const format = imageFormat(attachment);
  // The AI SDK sends every file with image bytes as an image, so an image that a channel calls a document is converted too.
  if (kind === "image" || format?.startsWith("image/"))
    return { ...file, ...(await modelImage(format, data)) };
  const mediaType = baseType(attachment.mime) || defaultMediaTypes[kind];
  if (mediaType === "application/pdf" && (await isPasswordProtected(data)))
    throw new ReplacedFileError("the PDF is password-protected");
  return { ...file, data, mediaType };
}

// Customer images are untrusted. The largest phone photos have 48 megapixels.
const maxPixels = 50_000_000;

async function modelImage(format: string | undefined, data: Uint8Array) {
  if (format && modelImageTypes.has(format)) return { data, mediaType: format };
  try {
    const decodable = isHeif(data) ? await heicAsBmp(data) : data;
    const webp = await new Bun.Image(decodable, { maxPixels })
      // A WEBP image has at most 16383 pixels on each side.
      .resize(16383, 16383, { fit: "inside", withoutEnlargement: true })
      .webp()
      .bytes();
    return { data: webp, mediaType: "image/webp" };
  } catch (error) {
    throw new ReplacedFileError("the image could not be read", {
      cause: error,
    });
  }
}

const heifBrands = new Set([
  "heic",
  "heix",
  "heim",
  "heis",
  "hevc",
  "hevx",
  "mif1",
  "msf1",
]);

const isHeif = (data: Uint8Array) => {
  const box = new TextDecoder().decode(data.subarray(4, 12));
  return box.startsWith("ftyp") && heifBrands.has(box.slice(4));
};

// Bun.Image cannot read HEIC on Linux. A worker decodes it, so that the decode does not stop the event loop, and so that the memory of libheif is freed after each image.
function heicAsBmp(heic: Uint8Array) {
  const worker = new Worker(new URL("./heic-worker.ts", import.meta.url));
  return new Promise<Uint8Array>((resolve, reject) => {
    worker.onmessage = ({
      data,
    }: MessageEvent<{ bmp: Uint8Array } | { error: string }>) =>
      "bmp" in data ? resolve(data.bmp) : reject(new Error(data.error));
    worker.onerror = (event) => reject(new Error(event.message));
    worker.postMessage({ heic, maxPixels });
  }).finally(() => worker.terminate());
}

export type ModelFile = Awaited<ReturnType<typeof modelFile>>;
