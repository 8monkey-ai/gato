import { MagickFormat } from "@imagemagick/magick-wasm";

// The image formats that the model gateways accept.
export const modelImageTypes: Partial<Record<MagickFormat, string>> = {
  [MagickFormat.Jpeg]: "image/jpeg",
  [MagickFormat.Png]: "image/png",
  [MagickFormat.Gif]: "image/gif",
  [MagickFormat.WebP]: "image/webp",
};

export const isModelImageType = (mime: string) =>
  Object.values(modelImageTypes).includes(mime);

export type ImageRequest = { id: number; bytes: Uint8Array };
// The worker sends bytes only when it converted the image.
export type ImageReply = {
  id: number;
  mime: string;
  bytes?: Uint8Array<ArrayBuffer>;
};

// shortcut: `bun build --compile --bytecode` puts the build machine's source path in import.meta.url (oven-sh/bun#50218), so the executable names the worker by its path inside the executable. Use the module-relative URL alone when Bun fixes this.
const workerPath = Bun.main.startsWith("/$bunfs/")
  ? "/$bunfs/root/conversation/image-worker.ts"
  : new URL("./image-worker.ts", import.meta.url).href;

let worker: ReturnType<typeof startWorker> | undefined;

// The worker reads images off the main thread, so a large image does not stop the process.
function startWorker() {
  const thread = new Worker(workerPath, { ref: false });
  const pending = new Map<number, (reply?: ImageReply) => void>();
  let lastId = 0;
  thread.onmessage = ({ data }: MessageEvent<ImageReply>) => {
    pending.get(data.id)?.(data);
    pending.delete(data.id);
  };
  const handle = {
    // The bytes are copied, not transferred, because the caller keeps them when the worker fails.
    convert: (bytes: Uint8Array) =>
      new Promise<ImageReply | undefined>((resolve) => {
        pending.set(++lastId, resolve);
        thread.postMessage({ id: lastId, bytes } satisfies ImageRequest);
      }),
    stop: () => thread.terminate(),
  };
  thread.addEventListener("close", () => {
    if (worker === handle) worker = undefined;
    for (const settle of pending.values()) settle();
  });
  return handle;
}

export async function toModelImage(bytes: Uint8Array) {
  const reply = await (worker ??= startWorker()).convert(bytes);
  return {
    bytes: reply?.bytes ?? bytes,
    mime: reply?.mime ?? "application/octet-stream",
  };
}

export function stopImageWorker() {
  worker?.stop();
  worker = undefined;
}
