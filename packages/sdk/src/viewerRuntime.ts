import type {PageSnapshot} from './types.js';

/** Both classic-script paths use the same SBX-3 reader and hook. The legacy
 * inline module in toHtml can consume the named export directly. */
export function classicInterpreter(source: string): string {
  return source.replace('export function readSafeExpression', 'function readSafeExpression') +
    '\nglobalThis.__OB_SAFE_EXPRESSION__=readSafeExpression;';
}

/** A single external script for file://. Keep reader internals private and
 * install the hook before the viewer can boot a page. */
export function standaloneRuntime(viewer: string, source: string): string {
  return '(function(){\n' + classicInterpreter(source) + '\n})();\n' + viewer;
}

interface Block {
  type?: string;
  props?: Record<string, unknown>;
  children?: Block[];
}

const expressionRules = new Map<string, (props: Block['props']) => boolean>([
  ['formula', () => true],
  ['code', props => !!props?.live],
  ['searchselect', props => !!props?.dynamic],
  ['tagfield', props => !!props?.dynamic],
  ['statuslight', props => !!props?.source],
  ['progressbar', props => !!props?.source],
  ['kitchart', props => !!props?.source && props.sourceMode !== 'database'],
]);
const expressionTypes = Object.freeze([...expressionRules.keys()]);

function usesExpressions(block: Block): boolean {
  if (!block) return false;
  const {type, props, children} = block;
  if (type && expressionRules.get(type)?.(props)) return true;
  return Array.isArray(children) && children.some(usesExpressions);
}

/** Prefer the replicated state that the viewer renders. Each host supplies
 * its own Yjs projection, keeping a second Yjs instance out of the SDK.
 * When candidateTypes is supplied the host may return an empty projection
 * if it can rule out every type without decoding the document. */
export function pageUsesExpressions(
  data: PageSnapshot,
  project: (update: string, candidateTypes?: readonly string[]) => Block[],
): boolean {
  const doc = data.blockdoc as {update?: string; blocks?: Block[]} | undefined;
  if (typeof doc?.update === 'string' && doc.update) {
    try {
      // An unreadable update falls back to the JSON blocks. If those need
      // the reader we must still try the update, even on a byte miss.
      const fallbackNeedsReader = Array.isArray(doc.blocks) && doc.blocks.some(usesExpressions);
      return project(doc.update, fallbackNeedsReader ? undefined : expressionTypes).some(usesExpressions);
    } catch {
      // Match decodeSnapshot's fallback for unreadable updates.
    }
  }
  return Array.isArray(doc?.blocks) && doc.blocks.some(usesExpressions);
}
