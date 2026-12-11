import { join } from "node:path";

import {
  initializeImageMagick,
  MagickColors,
  type MagickFormat,
  MagickImage,
} from "@imagemagick/magick-wasm";
import wasmPath from "@imagemagick/magick-wasm/magick.wasm" with { type: "file" };

await initializeImageMagick(await Bun.file(wasmPath).bytes());

// magick-wasm cannot write HEIC, so the HEIC test image is a stored file.
export const heic = await Bun.file(join(import.meta.dir, "red.heic")).bytes();

export function image(format: MagickFormat) {
  const picture = MagickImage.create(MagickColors.Red, 4, 4);
  try {
    return picture.write(format, (data) => new Uint8Array(data));
  } finally {
    picture.dispose();
  }
}

export const hex = (bytes: Uint8Array, length = bytes.length) =>
  Buffer.from(bytes.subarray(0, length)).toString("hex");
