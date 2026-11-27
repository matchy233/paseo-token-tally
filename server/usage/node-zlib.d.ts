import type { Transform } from "node:stream";

// @types/node 20 predates zstd in node:zlib (Node 22.15+); the plugin guards its use at runtime.
declare module "node:zlib" {
  function createZstdDecompress(): Transform;
}
