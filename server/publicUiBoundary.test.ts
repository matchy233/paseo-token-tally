import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

/** What a page that shows `./ui` outside Paseo brings in place of each module of Paseo. */
const BROUGHT: Readonly<Record<string, readonly string[]>> = {
  "@getpaseo/plugin": ["PLUGIN_SVG_ICON_MAX_BYTES", "defineSettings", "settingsRpc"],
  "@getpaseo/plugin/client": ["useSettings"],
  "@getpaseo/plugin/client/ui": [
    "Icon",
    "Modal",
    "ScrollView",
    "SettingsCard",
    "SettingsRow",
    "TextInput",
    "useToast",
  ],
};
const ENTRY = resolve(import.meta.dirname, "../client/publicUi.ts");
const HOST = { fileExists: ts.sys.fileExists, readFile: ts.sys.readFile };

/** What a file still imports once its types are gone: names by module, `*` for all of them. */
function runtimeImports(file: string) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  return source.statements.flatMap((statement) => {
    const isImport = ts.isImportDeclaration(statement);
    if (!isImport && !ts.isExportDeclaration(statement)) return [];
    const { moduleSpecifier: from } = statement;
    const clause = isImport ? statement.importClause : statement;
    if (!from || !ts.isStringLiteral(from) || clause?.isTypeOnly) return [];
    const bindings = isImport ? statement.importClause?.namedBindings : statement.exportClause;
    const byDefault = isImport && statement.importClause?.name ? ["default"] : [];
    const names =
      bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
        ? [...bindings.elements]
            .filter(({ isTypeOnly }) => !isTypeOnly)
            .map(({ propertyName, name }) => (propertyName ?? name).text)
        : bindings || byDefault.length === 0
          ? ["*"]
          : [];
    return { from: from.text, names: [...byDefault, ...names] };
  });
}

it("needs no more of Paseo in ./ui than a page like Hub brings", () => {
  const files = new Set([ENTRY]);
  const violations: string[] = [];
  for (const file of files) {
    for (const { from, names } of runtimeImports(file)) {
      if (from.startsWith("@getpaseo/plugin")) {
        const missing = names.filter((name) => !BROUGHT[from]?.includes(name));
        violations.push(...missing.map((name) => `${basename(file)}: ${name} of ${from}`));
      } else if (from.startsWith(".")) {
        const { resolvedModule } = ts.resolveModuleName(from, file, {}, HOST);
        files.add(resolve(resolvedModule!.resolvedFileName));
      }
    }
  }
  expect(files.size).toBeGreaterThan(10);
  expect(violations).toEqual([]);
});
