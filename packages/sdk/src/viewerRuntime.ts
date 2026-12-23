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

function usesExpressions({type, props, children}: Block): boolean {
  if (type === 'formula' || (type === 'code' && props?.live)) return true;
  if ((type === 'searchselect' || type === 'tagfield') && props?.dynamic) return true;
  if (props?.source && (type === 'statuslight' || type === 'progressbar' ||
    (type === 'kitchart' && props.sourceMode !== 'database'))) return true;
  return Array.isArray(children) && children.some(usesExpressions);
}

/** Prefer the replicated state that the viewer renders. Each host supplies
 * its own Yjs projection, keeping a second Yjs instance out of the SDK. */
export function pageUsesExpressions(data: PageSnapshot, project: (update: string) => Block[]): boolean {
  const doc = data.blockdoc as {update?: string; blocks?: Block[]} | undefined;
  if (typeof doc?.update === 'string' && doc.update) {
    try {
      return project(doc.update).some(usesExpressions);
    } catch {
      // Match decodeSnapshot's fallback for unreadable updates.
    }
  }
  return Array.isArray(doc?.blocks) && doc.blocks.some(usesExpressions);
}
