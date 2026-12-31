import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const HOOKS = new Set(["usePaseo", "useRpc", "useHosts", "getPaseoClient"]);
const ENTRY = resolve(import.meta.dirname, "../client/publicUi.ts");
const HOST = { fileExists: ts.sys.fileExists, readFile: ts.sys.readFile };

/** What a file still imports once its types are gone: names by module, "" for all of them. */
function runtimeImports(file: string) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  return source.statements.flatMap((statement) => {
    const isImport = ts.isImportDeclaration(statement);
    if (!isImport && !ts.isExportDeclaration(statement)) return [];
    const { moduleSpecifier: from } = statement;
    const clause = isImport ? statement.importClause : statement;
    if (!from || !ts.isStringLiteral(from) || clause?.isTypeOnly) return [];
    const bindings = isImport ? statement.importClause?.namedBindings : statement.exportClause;
    const named =
      bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
        ? [...bindings.elements].filter(({ isTypeOnly }) => !isTypeOnly)
        : [];
    return {
      from: from.text,
      names: named.map(({ propertyName, name }) => (propertyName ?? name).text),
    };
  });
}

it("lets nothing that Hub loads through ./ui reach a hook of Paseo", () => {
  const files = new Set([ENTRY]);
  const violations: string[] = [];
  for (const file of files) {
    for (const { from, names } of runtimeImports(file)) {
      if (from.startsWith("@getpaseo/plugin")) {
        const hooks = names.filter((name) => HOOKS.has(name));
        violations.push(...hooks.map((hook) => `${basename(file)}: ${hook}`));
      } else if (from.startsWith(".")) {
        const { resolvedModule } = ts.resolveModuleName(from, file, {}, HOST);
        files.add(resolve(resolvedModule!.resolvedFileName));
      }
    }
  }
  expect(files.size).toBeGreaterThan(10);
  expect(violations).toEqual([]);
});
