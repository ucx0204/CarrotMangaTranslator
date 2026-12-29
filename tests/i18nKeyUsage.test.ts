import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { APP_I18N_RESOURCES } from "../src/shared/i18n/resources";
import { SUPPORTED_UI_LOCALES, type UiLocale } from "../src/shared/uiLocales";

const ROOT = process.cwd();
type Namespace = keyof (typeof APP_I18N_RESOURCES)["ko"];
type LiteralCall = { file: string; namespace: Namespace; key: string };

describe("i18n key usage", () => {
  // Only the catalog changes between locales. Keep the small set of calls,
  // not the source trees or ASTs, for this test suite.
  let rendererCalls: LiteralCall[] | undefined;
  let mainCalls: LiteralCall[] | undefined;
  it("resolves typed translators per function without treating missing keys as valid", () => {
    const source = `
      function components(t: TFunction<"components">) { t("manualRedaction.preparationHint"); }
      function renderer(t: TFunction<"renderer">) { t("missing.key"); }
      function view() { t("statusDock.open"); }
      function feature() { const { t } = useTranslation("components"); t("chat.open"); }
    `;
    const scopes = typedTranslatorScopes(source);
    const at = (key: string) =>
      literalTranslatorNamespace(
        scopes,
        source.indexOf(`t("${key}")`),
        "components",
      );
    expect(at("manualRedaction.preparationHint")).toBe("components");
    expect(at("missing.key")).toBe("renderer");
    expect(at("statusDock.open")).toBe("components");
    expect(
      literalTranslatorNamespace(
        scopes,
        source.indexOf('t("chat.open")'),
        "renderer",
      ),
    ).toBe("components");
    expect(
      catalogKeys(at("manualRedaction.preparationHint"), "ko").has(
        "manualRedaction.preparationHint",
      ),
    ).toBe(true);
    expect(catalogKeys(at("missing.key"), "ko").has("missing.key")).toBe(false);
  });
  it("does not mistake object names or non-string values for translation keys", () => {
    expect(
      flattenCatalog({
        label: "Text",
        nested: { title: "Title", empty: {} },
        number: 1,
        missing: null,
        list: ["Not a translation"],
      }),
    ).toEqual(["label", "nested.title"]);
  });

  it.each(SUPPORTED_UI_LOCALES)(
    "has catalog entries for literal renderer translation calls in %s",
    (locale) => {
      rendererCalls ??= rendererLiteralCalls();
      expectMissingKeys(rendererCalls, locale);
    },
  );

  it.each(SUPPORTED_UI_LOCALES)(
    "has catalog entries for main-process translation calls in %s",
    (locale) => {
      mainCalls ??= literalCalls(sourceFiles(join(ROOT, "src", "main")), [
        ["main", /\btMain\(\s*["']([^"']+)["']/g],
        ["common", /\btMainCommon\(\s*["']([^"']+)["']/g],
      ]);
      expectMissingKeys(mainCalls, locale);
    },
  );
});

function rendererLiteralCalls() {
  const root = join(ROOT, "src", "renderer", "src");
  const components = new Set(sourceFiles(join(root, "components")));
  const renderer = sourceFiles(root).filter(
    (file) => !components.has(file) && !file.endsWith("i18n.tsx"),
  );
  function calls(files: Iterable<string>, fallback: Namespace) {
    return literalCalls(files, [
      [fallback, /\bt\(\s*["']([^"']+)["']/g],
      [fallback, /\btranslate\(\s*t\s*,\s*["']([^"']+)["']/g],
    ]);
  }
  return [
    ...calls(components, "components"),
    ...calls(renderer, "renderer"),
    ...literalCalls(
      [join(root, "i18n.tsx")],
      [["common", /\bappI18n\.t\(\s*["']([^"']+)["']/g]],
    ),
  ];
}

function literalCalls(
  files: Iterable<string>,
  patterns: [Namespace, RegExp][],
) {
  const calls: LiteralCall[] = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    let scopes: TranslatorScope[] | undefined;
    for (const [fallback, pattern] of patterns) {
      pattern.lastIndex = 0;
      for (const match of source.matchAll(pattern)) {
        scopes ??= typedTranslatorScopes(source);
        const namespace = literalTranslatorNamespace(
          scopes,
          match.index,
          fallback,
        );
        calls.push({ file, namespace, key: match[1] });
      }
    }
  }
  return calls;
}

function expectMissingKeys(calls: LiteralCall[], locale: UiLocale) {
  const missing: string[] = [];
  for (const { file, namespace, key } of calls) {
    const parts = key?.split(":");
    const explicitNamespace = parts?.length === 2 ? parts[0] : undefined;
    const catalog =
      explicitNamespace && explicitNamespace in APP_I18N_RESOURCES[locale]
        ? (explicitNamespace as Namespace)
        : namespace;
    const knownKeys = catalogKeys(catalog, locale);
    if (
      key &&
      !knownKeys.has(explicitNamespace === catalog ? (parts?.[1] ?? key) : key)
    ) {
      missing.push(`${relativeSourcePath(file)}: ${key}`);
    }
  }
  expect(missing).toEqual([]);
}

type TranslatorScope = { start: number; end: number; namespace?: Namespace };

function typedTranslatorScopes(source: string): TranslatorScope[] {
  if (!source.includes("TFunction") && !source.includes("useTranslation"))
    return [];
  const file = ts.createSourceFile(
    "source.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const scopes: TranslatorScope[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node)) {
      const translator = node.parameters.find(
        (parameter) =>
          ts.isIdentifier(parameter.name) && parameter.name.text === "t",
      );
      const hook = hookTranslatorNamespace(node, file);
      if (translator || hook) {
        const type = translator?.type;
        const argument =
          type &&
          ts.isTypeReferenceNode(type) &&
          type.typeName.getText(file) === "TFunction"
            ? type.typeArguments?.[0]
            : undefined;
        const namespace =
          argument &&
          ts.isLiteralTypeNode(argument) &&
          ts.isStringLiteral(argument.literal)
            ? argument.literal.text
            : hook;
        scopes.push({
          start: node.getStart(file),
          end: node.end,
          namespace:
            namespace && Object.hasOwn(APP_I18N_RESOURCES.ko, namespace)
              ? (namespace as Namespace)
              : undefined,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return scopes.sort((a, b) => a.end - a.start - (b.end - b.start));
}

function hookTranslatorNamespace(
  node: ts.SignatureDeclaration,
  file: ts.SourceFile,
) {
  if (!("body" in node) || !node.body || !ts.isBlock(node.body as ts.Node))
    return;
  for (const statement of (node.body as ts.Block).statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const call = declaration.initializer;
      if (
        !ts.isObjectBindingPattern(declaration.name) ||
        !call ||
        !ts.isCallExpression(call)
      )
        continue;
      const argument = call.arguments[0];
      if (
        call.expression.getText(file) === "useTranslation" &&
        argument &&
        ts.isStringLiteral(argument) &&
        declaration.name.elements.some(
          (element) => element.name.getText(file) === "t",
        )
      )
        return argument.text;
    }
  }
}

function literalTranslatorNamespace(
  scopes: TranslatorScope[],
  position: number,
  fallback: Namespace,
): Namespace {
  // The nearest injected t owns its namespace; another helper cannot rebind the file.
  return (
    scopes.find(({ start, end }) => start <= position && position < end)
      ?.namespace ?? fallback
  );
}

const catalogs = new Map<string, Set<string>>();

function catalogKeys(namespace: Namespace, locale: UiLocale): Set<string> {
  // Use the exact composed catalog consumed by the app, including split modules.
  const key = `${locale}:${namespace}`;
  let keys = catalogs.get(key);
  if (!keys) {
    keys = new Set(flattenCatalog(APP_I18N_RESOURCES[locale][namespace]));
    catalogs.set(key, keys);
  }
  return keys;
}

function flattenCatalog(value: unknown, prefix = ""): string[] {
  if (typeof value === "string") {
    return [prefix];
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) =>
    flattenCatalog(child, prefix ? `${prefix}.${key}` : key),
  );
}

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      files.push(...sourceFiles(path));
    } else if (/\.(?:ts|tsx)$/.test(name)) {
      files.push(path);
    }
  }
  return files;
}

function relativeSourcePath(file: string): string {
  return file.slice(ROOT.length + 1).replaceAll("\\", "/");
}
