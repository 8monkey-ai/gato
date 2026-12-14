/** Writes RGBA pixels as a 32-bit BMP, which Bun.Image can read. Transparent pixels are blended onto white, because Bun.Image ignores the alpha of a BMP. */
export function rgbaToBmp({
  width,
  height,
  data,
}: {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}) {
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
    const alpha = data[i + 3]!;
    const onWhite = (value: number) => (value * alpha) / 255 + 255 - alpha;
    bmp[header + i] = onWhite(data[i + 2]!);
    bmp[header + i + 1] = onWhite(data[i + 1]!);
    bmp[header + i + 2] = onWhite(data[i]!);
    bmp[header + i + 3] = 255;
  }
  return bmp;
}
