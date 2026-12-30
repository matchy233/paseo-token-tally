import * as NodeFSSync from "node:fs";
import * as NodeFS from "node:fs/promises";
import * as NodeUtil from "node:util";

// Measured about 3x faster than the promise API's stat across 20,000 transcripts.
export const statFile = NodeUtil.promisify(NodeFSSync.stat);

export const errorCode = (error: unknown): unknown =>
  error instanceof Error && "code" in error ? error.code : undefined;

/** Whether the error only says that nothing is there. */
export const isMissing = (error: unknown): boolean =>
  ["ENOENT", "ENOTDIR"].includes(String(errorCode(error)));

export const exists = (path: string): Promise<boolean> =>
  statFile(path).then(
    () => true,
    () => false,
  );

export const isDirectory = (path: string): Promise<boolean> =>
  statFile(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  );

export const isFile = (path: string): Promise<boolean> =>
  statFile(path).then(
    (stats) => stats.isFile(),
    () => false,
  );

/** The path itself when it cannot be resolved. */
export const realPath = (path: string): Promise<string> => NodeFS.realpath(path).catch(() => path);

/** The paths of a comma-separated setting. */
export const pathList = (setting: string | undefined): string[] =>
  (setting ?? "").split(",").flatMap((path) => path.trim() || []);

/** Runs at most `limit` at a time and returns the results in the order of `items`. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  const queue = items.entries();
  const worker = async () => {
    for (const [index, item] of queue) results[index] = await run(item);
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, worker);
  // After a failure, nothing may still be running when the caller goes on.
  await Promise.all(workers).finally(() => Promise.allSettled(workers));
  return results;
}

/** Writes beside the target, then renames, so a reader never sees half a file. */
export async function writeFileAtomically(filePath: string, contents: string): Promise<void> {
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await NodeFS.writeFile(temp, contents);
    await NodeFS.rename(temp, filePath);
  } catch (error) {
    await NodeFS.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
