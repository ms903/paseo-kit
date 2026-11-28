import { constants } from "node:fs";
import { open, mkdir, lstat, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";

export function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

/** This data directory can hold login files. Never follow a link when opening a state file. */
export async function readObject(file: string): Promise<unknown> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error("Antigravity state file is invalid.");
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== stat.size) throw new Error("Antigravity state file changed while reading.");
    return JSON.parse(buffer.toString("utf8", 0, bytesRead));
  } finally {
    await handle.close();
  }
}

export async function privateDirectory(directory: string) {
  await mkdir(directory, { mode: 0o700 }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
  });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0) {
    throw new Error("The Antigravity profile must be a real directory owned by the daemon user.");
  }
}

export async function writeObject(file: string, data: unknown) {
  const temp = file + "." + randomUUID() + ".tmp";
  let handle;
  try {
    handle = await open(temp, "wx", 0o600);
    await handle.writeFile(JSON.stringify(data, null, 2) + "\n");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temp, file);
    const directory = await open(dirname(file), constants.O_RDONLY);
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    await handle?.close();
    await rm(temp, { force: true });
  }
}
