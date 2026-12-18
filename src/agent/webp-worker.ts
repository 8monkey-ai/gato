import {
  ImageMagick,
  initializeImageMagick,
  MagickFormat,
  ResourceLimits,
} from "@imagemagick/magick-wasm";
import wasmPath from "@imagemagick/magick-wasm/magick.wasm" with { type: "file" };

declare const self: Worker;

const ready = Bun.file(wasmPath)
  .bytes()
  .then(async (wasm) => {
    await initializeImageMagick(wasm);
    // A customer image must not take all memory of the harness.
    ResourceLimits.memory = 1n << 30n;
    ResourceLimits.disk = 0n;
  });

self.onmessage = async ({ data }: MessageEvent<Uint8Array>) => {
  await ready;
  const webp = ImageMagick.read(data, (image) =>
    image.write(MagickFormat.WebP, (bytes) => bytes.slice()),
  );
  self.postMessage(webp, [webp.buffer]);
};
