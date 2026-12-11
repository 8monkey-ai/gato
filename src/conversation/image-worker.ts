import {
  ImageMagick,
  initializeImageMagick,
  MagickFormat,
} from "@imagemagick/magick-wasm";
import wasmPath from "@imagemagick/magick-wasm/magick.wasm" with { type: "file" };

import {
  type ImageReply,
  type ImageRequest,
  modelImageTypes,
} from "./images.ts";

declare var self: Worker;

const initialized = Bun.file(wasmPath).bytes().then(initializeImageMagick);

function convert(bytes: Uint8Array) {
  try {
    return ImageMagick.read(bytes, (image) => {
      const mime = modelImageTypes[image.format];
      if (mime) return { mime };
      const jpeg = image.write(MagickFormat.Jpeg, (data) => data.slice());
      return { mime: "image/jpeg", bytes: jpeg };
    });
  } catch {
    // SPECS.md §3: the original stays stored, with a type that no model gets.
    return { mime: "application/octet-stream" };
  }
}

self.onmessage = async ({ data }: MessageEvent<ImageRequest>) => {
  await initialized;
  const reply: ImageReply = { id: data.id, ...convert(data.bytes) };
  postMessage(reply, reply.bytes ? [reply.bytes.buffer] : []);
};
