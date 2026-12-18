import pLimit from "p-limit";

export type ToWebp = (image: Uint8Array) => Promise<Uint8Array>;

// Decoding a photo takes seconds, so each conversion runs in its own worker, outside the event loop.
// A conversion can use several hundred MiB, so only one runs at a time.
export function createWebpConverter(worker: URL): ToWebp {
  const limit = pLimit(1);
  return (image) =>
    image.byteLength > 20 * 2 ** 20
      ? Promise.reject(new Error("The image is larger than 20 MiB"))
      : limit(() => convert(worker, image));
}

function convert(url: URL, image: Uint8Array) {
  const worker = new Worker(url);
  return new Promise<Uint8Array>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Uint8Array>) => resolve(data);
    worker.onerror = reject;
    worker.postMessage(image);
  }).finally(() => worker.terminate());
}
