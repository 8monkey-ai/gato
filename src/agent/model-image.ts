import type { ToWebp } from "./webp.ts";

const acceptedFormats = new Set(["jpeg", "png", "gif", "webp"]);

// Most models accept only these image formats, so other images go to a model as WebP.
// An image that the harness cannot decode goes unchanged, and the model decides about it.
export async function modelImage(
  data: Uint8Array,
  mediaType: string,
  toWebp: ToWebp,
) {
  const format = await acceptedFormat(data);
  if (format) return { data, mediaType: `image/${format}` };
  try {
    return { data: await toWebp(data), mediaType: "image/webp" };
  } catch {
    return { data, mediaType };
  }
}

async function acceptedFormat(data: Uint8Array) {
  try {
    const { format } = await new Bun.Image(data).metadata();
    return acceptedFormats.has(format) ? format : undefined;
  } catch {
    return undefined;
  }
}
