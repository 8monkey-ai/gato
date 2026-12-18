import { rename } from "node:fs/promises";

// Bun.write creates missing folders, so a new chat needs no separate mkdir.
export async function writeAtomic(path: string, content: string) {
  const temporary = `${path}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  await Bun.write(temporary, content);
  await rename(temporary, path);
}

// One read without an exists check, because on a bucket mount each check is a request.
export async function readText(path: string) {
  try {
    return await Bun.file(path).text();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
