import { rename } from "node:fs/promises";

export async function writeAtomic(path: string, content: string) {
  const temporary = `${path}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  await Bun.write(temporary, content);
  await rename(temporary, path);
}
