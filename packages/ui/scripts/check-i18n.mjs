#!/usr/bin/env node

import {globSync, readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const LOCALES = ['en', 'de', 'ja', 'zh'];
const MESSAGES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'i18n', 'messages');

const unwrap = (expression) => {
  let current = expression;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  return current;
};

const propertyName = (name, sourceFile) => {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  throw new Error(`${sourceFile.fileName}: unsupported catalog key ${name.getText(sourceFile)}`);
};

const flattenObject = (object, sourceFile, prefix = '', messages = new Map()) => {
  for (const property of object.properties) {
    // App-only messages are omitted from the standalone viewer.
    if (ts.isSpreadAssignment(property)) {
      const branch = unwrap(property.expression);
      if (ts.isConditionalExpression(branch) && branch.condition.getText(sourceFile) === '__OB_SAFE_EXPORT_VIEWER__'
        && ts.isObjectLiteralExpression(branch.whenFalse)) {
        flattenObject(branch.whenFalse, sourceFile, prefix, messages);
        continue;
      }
    }
    if (!ts.isPropertyAssignment(property)) {
      throw new Error(`${sourceFile.fileName}: unsupported catalog property ${property.getText(sourceFile)}`);
    }

    const name = propertyName(property.name, sourceFile);
    const key = prefix ? `${prefix}.${name}` : name;
    const value = unwrap(property.initializer);
    if (ts.isObjectLiteralExpression(value)) flattenObject(value, sourceFile, key, messages);
    else messages.set(key, value.getText(sourceFile));
  }
  return messages;
};

const catalogMessages = (locale) => {
  const fileName = resolve(MESSAGES_DIR, `${locale}.ts`);
  const sourceFile = ts.createSourceFile(
    fileName,
    readFileSync(fileName, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== locale || !declaration.initializer) continue;
      const initializer = unwrap(declaration.initializer);
      if (!ts.isObjectLiteralExpression(initializer)) {
        throw new Error(`${fileName}: exported catalog ${locale} is not an object literal`);
      }
      return flattenObject(initializer, sourceFile);
    }
  }

  throw new Error(`${fileName}: could not find catalog ${locale}`);
};

const catalogsByLocale = Object.fromEntries(LOCALES.map((locale) => [locale, catalogMessages(locale)]));
const keysByLocale = Object.fromEntries(LOCALES.map((locale) => [locale, new Set(catalogsByLocale[locale].keys())]));
const englishKeys = keysByLocale.en;
const variables = (message) => new Set([...message.matchAll(/\{(\w+)\}/g)].map((match) => match[1]));
const sameSet = (a, b) => a.size === b.size && [...a].every((value) => b.has(value));

console.log(`i18n parity (English source: ${englishKeys.size} keys)`);
for (const locale of LOCALES) {
  const keys = keysByLocale[locale];
  const missing = [...englishKeys].filter((key) => !keys.has(key));
  const extra = [...keys].filter((key) => !englishKeys.has(key));
  const placeholderMismatches = [...englishKeys].filter((key) => keys.has(key) && !sameSet(
    variables(catalogsByLocale.en.get(key)), variables(catalogsByLocale[locale].get(key)),
  ));
  const namespaces = new Map();
  for (const key of missing) {
    const namespace = key.split('.')[0];
    namespaces.set(namespace, (namespaces.get(namespace) ?? 0) + 1);
  }
  const topMissing = [...namespaces]
    .sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b))
    .slice(0, 5)
    .map(([namespace, count]) => `${namespace} (${count})`)
    .join(', ');

  console.log(`${locale}: missing ${missing.length}, extra ${extra.length}, placeholder mismatches ${placeholderMismatches.length}`);
  console.log(`  top missing namespaces: ${topMissing || 'none'}`);
}

// Settings and Customise are fully translated. Catch new English fallbacks
// here without turning the rest of the app's partial catalogs into errors.
const src = resolve(MESSAGES_DIR, '../..');
const settingsKeys = new Set([...englishKeys].filter(key =>
  /^(settings|appearance|theme|emoji|menu\.colour|ai\.providerShort|ai\.feature|account\.signin)\./.test(key)));
const report = message => {
  console.error(message);
  process.exitCode = 1;
};
const labelProps = new Set(['label', 'title', 'aria-label', 'description', 'hint']);
// Inspect only literal text. Constants, alt text, other component props
// and toast messages still need manual review.
function literalText(node) {
  if (ts.isJsxText(node) || ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map(span => span.literal.text)].join(' ');
  }
  return '';
}
function isLabel(node, text) {
  if (ts.isJsxText(node)) return true;
  let parent = node.parent;
  while (ts.isParenthesizedExpression(parent)
    || (ts.isConditionalExpression(parent) && parent.condition !== node)
    || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      && parent.right === node)) {
    node = parent;
    parent = node.parent;
  }
  if (ts.isJsxExpression(parent)) {
    if (ts.isJsxElement(parent.parent) || ts.isJsxFragment(parent.parent)) return true;
    parent = parent.parent;
  }
  // Segmented controls and select options also carry labels in object literals.
  if (ts.isPropertyAssignment(parent) && parent.name.getText() === 'label') return text !== 'Esc';
  if (!ts.isJsxAttribute(parent)) return false;
  if (parent.name.getText() === 'placeholder') return /\s/.test(text);
  return labelProps.has(parent.name.getText());
}
for (const path of globSync([
  'components/*Settings*.tsx', 'components/settings/*.tsx', 'components/appearance/*.tsx',
  'components/PageCover.tsx', 'components/LibraryStatusDot.tsx', 'components/EmojiGrid.tsx', 'lib/settingsIndex.ts', 'lib/aiFeatures.ts',
], {cwd: src})) {
  const file = ts.createSourceFile(path, readFileSync(resolve(src, path), 'utf8'), ts.ScriptTarget.Latest, true);
  const visit = node => {
    if (ts.isStringLiteralLike(node) && englishKeys.has(node.text)) settingsKeys.add(node.text);
    // Ignore punctuation, version prefixes and technical placeholders such as URLs.
    const text = literalText(node);
    if (/[A-Za-z]{2}/.test(text) && text.trim() !== 'https://' && isLabel(node, text)) {
      const {line} = file.getLineAndCharacterOfPosition(node.getStart(file));
      report(`${path}:${line + 1}: translate Settings label "${text.trim()}"`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}
for (const key of settingsKeys) {
  for (const locale of LOCALES.slice(1)) {
    const message = catalogsByLocale[locale].get(key);
    if (!message || !sameSet(variables(message), variables(catalogsByLocale.en.get(key)))) {
      report(`${locale}: missing Settings translation or mismatched placeholders for ${key}`);
    }
  }
}
console.log(`Settings and Customise: ${settingsKeys.size} keys checked`);
