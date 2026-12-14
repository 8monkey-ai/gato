import { extname } from "node:path";

import decodeHeic from "heic-decode";

import type { Config } from "../config.ts";
import type { Attachment } from "../record/chat-file.ts";
import { isPasswordProtected } from "./protected-pdf.ts";

type PreparedKind = keyof Config["models"]["preparation"];

export const isPreparedKind = (kind: string): kind is PreparedKind =>
  ["image", "document", "audio"].includes(kind);

/** The file goes to no model. A statement with the reason replaces it. */
export class ReplacedFileError extends Error {}

const defaultMediaTypes = { document: "application/pdf", audio: "audio/ogg" };

const modelImageTypes: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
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
  if (kind === "image")
    return { ...file, ...(await modelImage(attachment, data)) };
  const mediaType = baseType(attachment.mime) || defaultMediaTypes[kind];
  if (mediaType === "application/pdf" && (await isPasswordProtected(data)))
    throw new ReplacedFileError("the PDF is password-protected");
  return { ...file, data, mediaType };
}

// Customer images are untrusted. The largest phone photos have 48 megapixels.
const maxPixels = 50_000_000;

async function modelImage(attachment: Attachment, data: Uint8Array) {
  const type = baseType(attachment.mime);
  const format =
    type && type !== "application/octet-stream"
      ? type
      : modelImageTypes[
          extname(attachment.name ?? attachment.file ?? "").toLowerCase()
        ];
  if (format && Object.values(modelImageTypes).includes(format))
    return { data, mediaType: format };
  try {
    const decodable = await heicAsBmp(data).catch(() => data);
    return {
      data: await new Bun.Image(decodable, { maxPixels }).webp().bytes(),
      mediaType: "image/webp",
    };
  } catch {
    throw new ReplacedFileError("the image could not be read");
  }
}

// Bun.Image cannot decode HEIC on Linux, and it takes no raw pixels, so the decoded pixels go to it as a BMP.
async function heicAsBmp(heic: Uint8Array) {
  const images = await decodeHeic.all({ buffer: heic });
  try {
    const [image] = images;
    if (!image || image.width * image.height > maxPixels)
      throw new Error("The HEIC image is empty or too large");
    return bmpOf(await image.decode());
  } finally {
    images.dispose();
  }
}

function bmpOf({
  width,
  height,
  data,
}: Awaited<ReturnType<typeof decodeHeic>>) {
  const header = 54;
  const bmp = new Uint8Array(header + data.length);
  const view = new DataView(bmp.buffer);
  bmp.set([0x42, 0x4d]);
  view.setUint32(2, bmp.length, true);
  view.setUint32(10, header, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, -height, true); // A negative height stores the rows from the top.
  view.setUint16(26, 1, true);
  view.setUint16(28, 32, true);
  for (let i = 0; i < data.length; i += 4) {
    bmp[header + i] = data[i + 2]!;
    bmp[header + i + 1] = data[i + 1]!;
    bmp[header + i + 2] = data[i]!;
    bmp[header + i + 3] = data[i + 3]!;
  }
  return bmp;
}

export type ModelFile = Awaited<ReturnType<typeof modelFile>>;
