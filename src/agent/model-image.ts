const acceptedFormats = new Set(["jpeg", "png", "gif", "webp"]);

// Most models accept only these image formats, so other images go to a model as WebP.
// An image that the harness cannot decode goes unchanged, and the model decides about it.
export async function modelImage(data: Uint8Array, mediaType: string) {
  try {
    const image = new Bun.Image(data);
    const { format } = await image.metadata();
    if (acceptedFormats.has(format))
      return { data, mediaType: `image/${format}` };
    return { data: await image.webp().bytes(), mediaType: "image/webp" };
  } catch {
    return { data, mediaType };
  }
}
