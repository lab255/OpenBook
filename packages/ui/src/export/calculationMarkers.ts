import type {PageSnapshot} from '@book.dev/sdk';
import type {ExportCell} from '../blockeditor/kit/scope';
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
type RenderSnapshot = PageSnapshot & {[gap]?: {source: PageSnapshot; cell: string; markers: BlockJSON[]}};

export function calculationWarning(snapshot: RenderSnapshot, title: string): string | undefined {
  const missing = snapshot[gap];
  if (!missing) return undefined;
  return [messages[getLocale()][1], title || t('common.untitled'), missing.cell].filter(Boolean).join(' — ');
}

export function exportSource(snapshot: RenderSnapshot): PageSnapshot {
  return snapshot[gap]?.source ?? snapshot;
}

export function viewerMarkers(snapshot?: RenderSnapshot): BlockJSON[] | undefined {
  return snapshot?.[gap]?.markers;
}

/** Only the render copy gets paragraphs. Keep original formulas in the source
 * island, and never evaluate stored pages to fill gaps in their saved values. */
export function markMissingCalculations(snapshot: PageSnapshot, computed: Map<string, ExportCell>): RenderSnapshot {
  const doc = snapshot.blockdoc as BlockDocSnapshot | undefined;
  if (snapshot.editor !== 'blocks' || !doc?.blocks) return snapshot;
  const markers: BlockJSON[] = [];
  const values = new Map(snapshot.values);
  let first: string | undefined;
  const visit = (blocks: BlockJSON[]): BlockJSON[] => blocks.map((block) => {
    const {props, id} = block;
    if (computed.get(id)?.stopped) {
      const label = String(props?.name || props?.title || props?.label || '').trim();
      first ??= label;
      values.delete(id);
      const text = [label, messages[getLocale()][0]].filter(Boolean).join(' — ');
      const marker: BlockJSON = {id, type: 'paragraph', text: [{t: text}]};
      markers.push(marker);
      return marker;
    }
    return block.children ? {...block, children: visit(block.children)} : block;
  });
  const blocks = visit(doc.blocks);
  if (first === undefined) return snapshot;
  return {...snapshot, blockdoc: {...doc, blocks}, values: [...values], [gap]: {source: snapshot, cell: first, markers}};
}
