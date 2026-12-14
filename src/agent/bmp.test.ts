import { expect, test } from "bun:test";

import { rgbaToBmp } from "./bmp.ts";

test("writes top-down BGR pixels blended onto white after a 54-byte header", () => {
  const bmp = rgbaToBmp({
    width: 3,
    height: 1,
    data: new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 0, 0, 0, 255, 51]),
  });

  const view = new DataView(bmp.buffer);
  expect([
    view.getUint32(2, true),
    view.getInt32(18, true),
    view.getInt32(22, true),
  ]).toEqual([66, 3, -1]);
  expect([...bmp.subarray(54)]).toEqual([
    0, 0, 255, 255, 255, 255, 255, 255, 255, 204, 204, 255,
  ]);
});
