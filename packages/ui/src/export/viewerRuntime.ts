import type {LibrarySnapshot} from '@book.dev/sdk';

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

/** A folder has one shared script, including for nested pages and blocks. */
export function folderRuntime({pages}: LibrarySnapshot, viewer: string, source: string): string {
  const needsReader = pages.some(({data}) => {
    const doc = (data.blockdoc ?? data.editorjs) as {blocks?: Block[]} | undefined;
    return Array.isArray(doc?.blocks) && doc.blocks.some(usesExpressions);
  });
  return needsReader ? standaloneRuntime(viewer, source) : viewer;
}
