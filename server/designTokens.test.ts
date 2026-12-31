import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const CLIENT = new URL("../client/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, CLIENT), "utf8");
const TOKEN_FILES = ["scale.ts", "surfaces.ts", "glass.ts"];
const STYLE =
  /^(fontSize|lineHeight|fontWeight|letterSpacing|radius|border\w*Radius|boxShadow|backdropFilter)$/;
const SIZE = /^(size|height|minHeight)$/;

/** The literals a value is made of, without those that only pick a token or go into a call. */
function literals(value: ts.Node): (ts.LiteralExpression | ts.TemplateExpression)[] {
  if (ts.isConditionalExpression(value)) {
    return [value.whenTrue, value.whenFalse].flatMap(literals);
  }
  if (ts.isBinaryExpression(value)) return [value.left, value.right].flatMap(literals);
  if (ts.isPrefixUnaryExpression(value)) return literals(value.operand);
  if (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isJsxExpression(value)
  ) {
    return value.expression ? literals(value.expression) : [];
  }
  return ts.isLiteralExpression(value) || ts.isTemplateExpression(value) ? [value] : [];
}

/** Values with no name. Lines, marks and bars thinner than 16px may have a size of their own. */
function rawStyles(name: string): string[] {
  const file = ts.createSourceFile(name, read(name), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.hasOnlyExpressionInitializer(node) || ts.isJsxAttribute(node)) && node.initializer) {
      const property = node.name.getText();
      const raw = literals(node.initializer).some((literal) =>
        STYLE.test(property)
          ? literal.getText() !== "0"
          : SIZE.test(property) && Number(literal.getText()) >= 16,
      );
      const { line } = file.getLineAndCharacterOfPosition(node.getStart());
      if (raw) found.push(`${name}:${line + 1} ${node.getText()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("design tokens", () => {
  it("stand in the design doc with the values the code uses", async () => {
    // A static import would bring React Native's global types into the types of the server.
    const scale = new URL("scale.ts", CLIENT).href;
    const { CONTROL, GAP, ICON, ICON_BUTTON, RADIUS, TYPE } = await import(scale);
    const corner = (radius: unknown) => Object.keys(RADIUS).find((key) => RADIUS[key] === radius);
    const rows = [
      ...Object.entries<Record<string, unknown>>(TYPE).map(
        ([name, style]) =>
          `| \`${name}\` | ${style.fontSize} / ${style.lineHeight} | ${style.fontWeight} |`,
      ),
      ...Object.entries<Record<string, unknown>>(CONTROL).map(([name, control]) => {
        const { height, paddingHorizontal, gap, borderRadius, text } = control;
        return `| \`${name}\` | ${height} | ${paddingHorizontal} | ${gap} | \`${corner(borderRadius)}\` | \`${text}\` |`;
      }),
      ...Object.entries<Record<string, unknown>>(ICON_BUTTON).map(
        ([name, { size, icon, borderRadius }]) =>
          `| \`${name}\` | ${size} | ${icon} | \`${corner(borderRadius)}\` |`,
      ),
      ...Object.entries({ GAP, RADIUS, ICON }).flatMap(([group, tokens]) =>
        Object.entries(tokens).map(([name, value]) => `| \`${group}.${name}\` | ${value} |`),
      ),
    ];
    const doc = read("../docs/design.md");
    expect(rows.length).toBeGreaterThan(30);
    expect(rows.filter((row) => !doc.includes(row))).toEqual([]);
  });

  it("are the only source of text styles, corners, shadows, blur and sizes", () => {
    const components = readdirSync(CLIENT).filter(
      (name) => /^[^.]+\.tsx?$/.test(name) && !TOKEN_FILES.includes(name),
    );
    expect(rawStyles("scale.ts")).not.toEqual([]);
    expect(components.flatMap(rawStyles)).toEqual([]);
  });
});
