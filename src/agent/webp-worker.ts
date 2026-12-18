import {
  ImageMagick,
  initializeImageMagick,
  MagickFormat,
  MagickReadSettings,
  ResourceLimits,
} from "@imagemagick/magick-wasm";
import wasmPath from "@imagemagick/magick-wasm/magick.wasm" with { type: "file" };

declare const self: Worker;

const ready = Bun.file(wasmPath)
  .bytes()
  .then(async (wasm) => {
    await initializeImageMagick(wasm);
    // ResourceLimits.memory does not stop a large image in WebAssembly, so the pixel count limits the memory.
    // With no disk, a larger image fails before ImageMagick decodes it.
    ResourceLimits.area = 25_000_000n;
    ResourceLimits.disk = 0n;
  });

self.onmessage = async ({ data }: MessageEvent<Uint8Array>) => {
  await ready;
  // A file with many pages must not decode each page.
  const firstFrame = new MagickReadSettings({ frameIndex: 0, frameCount: 1 });
  const webp = ImageMagick.read(data, firstFrame, (image) =>
    image.write(MagickFormat.WebP, (bytes) => bytes.slice()),
  );
  self.postMessage(webp, [webp.buffer]);
};
