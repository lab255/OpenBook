import {snapshotTableGrid, type SnapshotBlock} from '@book.dev/sdk';
import {type BlockJSON} from '@book.dev/ui/verification';

/** Only reorder/project table children; retain all texts, ids and unrelated
 * props. This cannot hide a changed paragraph or cell value. */
export function normalizeTableChildren(blocks: BlockJSON[]): BlockJSON[] {
  return blocks.map(block => {
    if (block.type !== 'table') return {...block, ...(block.children ? {children: normalizeTableChildren(block.children)} : {})};
    const grid = snapshotTableGrid(block as unknown as SnapshotBlock);
    const covered = new Set<string>();
    const children = grid.rows.map((row, r) => {
      const cells: BlockJSON[] = [];
      const slots = grid.cells[r];
      let end = slots.length;
      while (end > 0 && slots[end - 1] === null) end--;
      for (let c = 0; c < end; c++) {
        if (covered.has(`${r}/${c}`)) continue;
        const cell = slots[c];
        if (cell) {
          cells.push(cell as BlockJSON);
          const height = Number(cell.props?.rowspan ?? 1);
          const width = Number(cell.props?.colspan ?? 1);
          for (let dr = 0; dr < height; dr++) for (let dc = 0; dc < width; dc++) {
            if (dr || dc) covered.add(`${r + dr}/${c + dc}`);
          }
        } else {
          cells.push({id: `${row.id}-void-${c}`, type: 'cell', text: [], props: grid.colIds[c] ? {col: grid.colIds[c]} : undefined});
        }
      }
      return {...row, children: cells} as BlockJSON;
    });
    return {...block, children};
  });
}
