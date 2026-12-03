#!/usr/bin/env node
// Generates src/runner.source.ts: the pure runner (src/runner.ts and its pure
// dependencies) transpiled to plain JavaScript and concatenated into one
// RUNNER_SOURCE string. compileStandaloneMcpServer embeds that string verbatim
// in every exported <pipe-id>-mcp.mjs, so the browser and the exported server
// run the same code.
//
// Usage: node scripts/bundle-runner.mjs            (writes the file if it changed)
//        node scripts/bundle-runner.mjs --check    (exit 1 if the file is stale)
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ENGINE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Runner modules in dependency order, relative to src/. */
export const RUNNER_MODULES = [
  "types.ts",
  "json.ts",
  "paths.ts",
  "predicate.ts",
  "interpolate.ts",
  "topo.ts",
  "config.ts",
  "operators/filter.ts",
  "operators/transform.ts",
  "operators/dedupe.ts",
  "operators/sort.ts",
  "operators/group.ts",
  "operators/union.ts",
  "operators/output.ts",
  "runner.ts",
];

export const RUNNER_SOURCE_PATH = "src/runner.source.ts";

function fail(message) {
  throw new Error("bundle-runner: " + message);
}

function hasExportModifier(node) {
  return (ts.canHaveModifiers(node) ? ts.getModifiers(node) ?? [] : []).some(
    (m) => m.kind === ts.SyntaxKind.ExportKeyword,
  );
}

function declaredNames(statement) {
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    return statement.name ? [statement.name.text] : [];
  }
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.map((d) => {
      if (!ts.isIdentifier(d.name)) fail("destructuring at module top level is not supported");
      return d.name.text;
    });
  }
  return [];
}

/** Transpiles one module and returns its statements without import/export syntax. */
function bundleModule(relativePath, available) {
  const fullPath = join(ENGINE_ROOT, "src", relativePath);
  const source = readFileSync(fullPath, "utf8").replace(/\r\n?/g, "\n");
  const { outputText } = ts.transpileModule(source, {
    fileName: relativePath,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      removeComments: true,
      newLine: ts.NewLineKind.LineFeed,
      useDefineForClassFields: true,
    },
  });
  const file = ts.createSourceFile(relativePath + ".js", outputText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const chunks = [];
  const names = [];
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      const specifier = statement.moduleSpecifier.text;
      if (!specifier.startsWith(".")) fail(relativePath + " imports non-relative module " + specifier);
      const target = posix.normalize(posix.join(posix.dirname(relativePath), specifier)).replace(/\.js$/, ".ts");
      if (!available.has(target)) fail(relativePath + " imports " + target + ", which is not an earlier runner module");
      const bindings = statement.importClause?.namedBindings;
      if (statement.importClause?.name || (bindings && !ts.isNamedImports(bindings))) {
        fail(relativePath + " must use named imports only");
      }
      for (const element of bindings?.elements ?? []) {
        if (element.propertyName) fail(relativePath + " must not rename imports (" + element.propertyName.text + ")");
      }
      continue;
    }
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause && ts.isNamedExports(statement.exportClause) && statement.exportClause.elements.length === 0 && !statement.moduleSpecifier) {
        continue; // `export {};`
      }
      fail(relativePath + " uses an export declaration; export declarations inline instead");
    }
    if (ts.isExportAssignment(statement)) fail(relativePath + " uses export default");
    let text = statement.getText(file);
    if (hasExportModifier(statement)) {
      if (!text.startsWith("export ")) fail(relativePath + " has an unexpected export form");
      text = text.slice("export ".length);
    }
    names.push(...declaredNames(statement));
    chunks.push(text);
  }
  return { code: chunks.join("\n"), names };
}

/** Builds the RUNNER_SOURCE JavaScript text. Pure function of the source files. */
export function buildRunnerJavaScript() {
  const available = new Set();
  const owners = new Map();
  const parts = [];
  for (const relativePath of RUNNER_MODULES) {
    const { code, names } = bundleModule(relativePath, available);
    for (const name of names) {
      if (owners.has(name)) fail("top-level name " + name + " is declared in both " + owners.get(name) + " and " + relativePath);
      owners.set(name, relativePath);
    }
    if (code.length > 0) parts.push("// src/" + relativePath + "\n" + code);
    available.add(relativePath);
  }
  if (!owners.has("runPipe")) fail("runner.ts must declare runPipe");
  return parts.join("\n") + "\n";
}

/** Full text of src/runner.source.ts. */
export function generateRunnerSourceFile() {
  return (
    "// GENERATED by scripts/bundle-runner.mjs from src/runner.ts and its pure dependencies.\n" +
    "// Do not edit. Run `npm run generate:runner` in packages/engine after changing the runner.\n" +
    "export const RUNNER_SOURCE: string = " +
    JSON.stringify(buildRunnerJavaScript()) +
    ";\n"
  );
}

function main() {
  const target = join(ENGINE_ROOT, RUNNER_SOURCE_PATH);
  const next = generateRunnerSourceFile();
  const current = existsSync(target) ? readFileSync(target, "utf8").replace(/\r\n?/g, "\n") : null;
  if (process.argv.includes("--check")) {
    if (current !== next) {
      process.stderr.write(RUNNER_SOURCE_PATH + " is stale; run node scripts/bundle-runner.mjs\n");
      process.exit(1);
    }
    return;
  }
  if (current !== next) {
    writeFileSync(target, next, "utf8");
    process.stdout.write("bundle-runner: wrote " + RUNNER_SOURCE_PATH + "\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
