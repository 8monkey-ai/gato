import decodeHeic from "heic-decode";

import { rgbaToBmp } from "./bmp.ts";

declare const self: Worker;

// libheif writes its errors as plain text to stdout. The harness logs a failed conversion in its own format.
console.log = () => {};

self.onmessage = async ({
  data,
}: MessageEvent<{ heic: Uint8Array; maxPixels: number }>) => {
  try {
    const bmp = await heicAsBmp(data.heic, data.maxPixels);
    postMessage({ bmp }, [bmp.buffer]);
  } catch (error) {
    postMessage({ error: (error as Error).message });
  }
};

async function heicAsBmp(heic: Uint8Array, maxPixels: number) {
  const images = await decodeHeic.all({ buffer: heic });
  try {
    const [image] = images;
    if (!image || image.width * image.height > maxPixels)
      throw new Error("The HEIC image is empty or too large");
    return rgbaToBmp(await image.decode());
  } finally {
    images.dispose();
  }
}
