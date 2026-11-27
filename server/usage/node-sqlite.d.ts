// The workspace pins @types/node 20, which predates node:sqlite (Node 22.5+). The plugin loads it
// with a dynamic import and reads Antigravity's databases only when it exists, so only the part
// it uses is declared.
declare module "node:sqlite" {
  interface StatementSync {
    all(...parameters: unknown[]): unknown[];
    iterate(...parameters: unknown[]): IterableIterator<unknown>;
    run(...parameters: unknown[]): unknown;
  }
  class DatabaseSync {
    constructor(path: string, options?: { readOnly?: boolean });
    prepare(sql: string): StatementSync;
    exec(sql: string): void;
    close(): void;
  }
}
