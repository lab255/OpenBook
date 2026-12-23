import type {PageSnapshot} from '@book.dev/sdk';
import type {BlockDocSnapshot, BlockJSON} from '../blockeditor/model';
import {getLocale, t} from '@/i18n';

// Export-only copy stays outside the standalone viewer's message bundle.
const messages = {
  en: ['Not calculated', 'Some values are missing from the export.'],
  de: ['Nicht berechnet', 'Im Export fehlen einige Werte.'],
  ja: ['未計算', '書き出したファイルに一部の値が含まれていません。'],
  zh: ['未计算', '导出的文件中缺少部分值。'],
};

const gap = Symbol('export calculation gap');
type RenderSnapshot = PageSnapshot & {[gap]?: {source: PageSnapshot; cell: string}};

export function calculationWarning(snapshot: RenderSnapshot, title: string): string | undefined {
  const missing = snapshot[gap];
  if (!missing) return undefined;
  return [messages[getLocale()][1], title || t('common.untitled'), missing.cell].filter(Boolean).join(' — ');
}

export function exportSource(snapshot: RenderSnapshot): PageSnapshot {
  return snapshot[gap]?.source ?? snapshot;
}

/** Only the render copy gets paragraphs. Keep original formulas in the source
 * island, and never evaluate stored pages to fill gaps in their saved values. */
export function markMissingCalculations(snapshot: PageSnapshot, stored = false): RenderSnapshot {
  const doc = snapshot.blockdoc as BlockDocSnapshot | undefined;
  if (snapshot.editor !== 'blocks' || !doc?.blocks) return snapshot;
  const values = new Map(snapshot.values);
  let first: string | undefined;
  const visit = (blocks: BlockJSON[]): BlockJSON[] => blocks.map((block) => {
    const {type, props, id} = block;
    const calculated = type === 'formula' || (type === 'code' && props?.live) ||
      type === 'progressbar' || type === 'statuslight' ||
      (type === 'kitchart' && props?.sourceMode !== 'database');
    // JSON turns an undefined saved result into null. A freshly computed
    // null, however, is a legitimate result.
    const missing = values.get(id) === undefined || (stored && values.get(id) === null);
    if (calculated && (first !== undefined || missing)) {
      const label = String(props?.name || props?.title || props?.label || '').trim();
      first ??= label;
      values.delete(id);
      const text = [label, messages[getLocale()][0]].filter(Boolean).join(' — ');
      return {id, type: 'paragraph', text: [{t: text}]};
    }
    return block.children ? {...block, children: visit(block.children)} : block;
  });
  const blocks = visit(doc.blocks);
  if (first === undefined) return snapshot;
  return {...snapshot, blockdoc: {...doc, blocks}, values: [...values], [gap]: {source: snapshot, cell: first}};
}
