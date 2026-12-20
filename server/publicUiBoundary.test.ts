import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const FORBIDDEN_IMPORTS = new Set(["usePaseo", "useRpc", "useHosts", "getPaseoClient"]);
const ENTRY_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../client/publicUi.ts",
);

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base.replace(/\.js$/, ".ts"),
    base.replace(/\.js$/, ".tsx"),
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
    base,
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function collectRuntimeImports(file: string, source: string): {
  specifiers: string[];
  paseoHooks: string[];
} {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const specifiers: string[] = [];
  const paseoHooks: string[] = [];

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && !stmt.importClause?.isTypeOnly) {
      if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      const specifier = stmt.moduleSpecifier.text;
      specifiers.push(specifier);
      if (
        specifier.startsWith("@getpaseo/plugin") &&
        stmt.importClause?.namedBindings &&
        ts.isNamedImports(stmt.importClause.namedBindings)
      ) {
        for (const el of stmt.importClause.namedBindings.elements) {
          if (el.isTypeOnly) continue;
          const imported = (el.propertyName ?? el.name).text;
          if (FORBIDDEN_IMPORTS.has(imported)) paseoHooks.push(imported);
        }
      }
    } else if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly && stmt.moduleSpecifier) {
      if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      specifiers.push(stmt.moduleSpecifier.text);
    }
  }

  return { specifiers, paseoHooks };
}

describe("publicUi Hub boundary", () => {
  it("never reaches runtime Paseo hooks from client/publicUi.ts", () => {
    const visited = new Set<string>();
    const queue = [ENTRY_FILE];
    const violations: string[] = [];

    while (queue.length > 0) {
      const file = queue.shift()!;
      if (visited.has(file)) continue;
      visited.add(file);

      const source = readFileSync(file, "utf8");
      const { specifiers, paseoHooks } = collectRuntimeImports(file, source);
      if (paseoHooks.length > 0) {
        violations.push(`${path.basename(file)}: ${paseoHooks.join(", ")}`);
      }
      for (const specifier of specifiers) {
        const resolved = resolveLocalModule(file, specifier);
        if (resolved && !visited.has(resolved)) queue.push(resolved);
      }
    }

    expect(visited.size).toBeGreaterThan(10);
    expect(violations).toEqual([]);
  });
});
