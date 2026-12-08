import type {Model, Transition} from '../explore';

export interface TreePage {
  parent: number;
  position: number;
  content: number;
  versions: number[];
  stamp: number | null;
  batch: number | null;
  exists: boolean;
  writes: number;
}
export interface TreeState {
  depth: number;
  pages: TreePage[];
  lastTrash: {root: number; before: string} | null;
}
export type TreeFault = 'save-parent' | 'save-position' | 'noop' | 'cycle' | 'restore-all' | 'version' | 'trashed-write' | 'trash-parent' | 'trash-ancestor' | 'live-purge' | 'restore-dependent' | 'restore-stamp';
export interface TreeOptions {
  pageCount?: number;
  maxDepth?: number;
  collideTrashTimestamps?: boolean;
  fault?: TreeFault;
}
export const treeProjection = (s: TreeState): string =>
  JSON.stringify(s.pages.map(p => [p.exists, p.parent, p.position, p.stamp !== null]));

export function descendants(pages: TreePage[], root: number): number[] {
  const found = new Set([root]);
  for (let i = 0; i < pages.length; i++) {
    pages.forEach((p, id) => {
      if (p.exists && found.has(p.parent)) found.add(id);
    });
  }
  return [...found];
}
export function ancestorTrashed(pages: TreePage[], id: number): boolean {
  const visited = new Set<number>([id]);
  let next = pages[id]!.parent;
  while (next >= 0 && !visited.has(next)) {
    visited.add(next);
    if (pages[next]!.stamp !== null) return true;
    next = pages[next]!.parent;
  }
  return false;
}
export const forest = (s: TreeState): boolean => s.pages.every((p, id) => {
  if (!p.exists) return true;
  const visited = new Set<number>([id]);
  let next = p.parent;
  while (next !== -1) {
    if (visited.has(next) || !s.pages[next]?.exists) return false;
    visited.add(next);
    next = s.pages[next]!.parent;
  }
  return true;
});

/** Fixed chain, binary contents, all operations in one coalescing window.
 * Timestamp collisions are selectable. Saves and version restores refuse trashed rows.
 * W4 identity is structural (timestamps excluded) and
 * applies only to trash of a live root immediately followed by its restore.
 */
export function treeModel({
  pageCount = 3,
  maxDepth = 3,
  collideTrashTimestamps = false,
  fault,
}: TreeOptions = {}): Model<TreeState> {
  return {
    name: `tree(pages=${pageCount},depth=${maxDepth},collide=${collideTrashTimestamps},fault=${fault ?? 'none'})`,
    init: () => [{
      depth: 0,
      pages: Array.from({length: pageCount}, (_, id) => ({
        parent: id - 1,
        position: 0,
        content: 0,
        versions: [],
        stamp: null,
        batch: null,
        exists: true,
        writes: 0,
      })),
      lastTrash: null,
    }],
    next: s => {
      if (s.depth === maxDepth) return [];
      const edges: Transition<TreeState>[] = [];
      const add = (action: string, update: (t: TreeState) => void): void => {
        const t = structuredClone(s);
        t.depth++;
        t.lastTrash = null;
        update(t);
        edges.push({action, state: t});
      };
      s.pages.forEach((p, id) => {
        if (!p.exists) return;
        for (const content of [0, 1]) {
          add(`save:${id}:${content}`, t => {
            const q = t.pages[id]!;
            if (p.stamp !== null && fault !== 'trashed-write') return;
            if (ancestorTrashed(s.pages, id) && fault !== 'trash-ancestor') return;
            if (content !== p.content) {
              if (!q.versions.length) q.versions.push(p.content);
              q.content = content;
              q.writes++;
            } else if (fault === 'noop') {
              q.writes++;
            }
            if (fault === 'save-parent') q.parent = -1;
            if (fault === 'save-position') q.position++;
          });
        }
        if (p.stamp === null) {
          for (let parent = -1; parent < pageCount; parent++) {
            if (parent !== -1 && !s.pages[parent]!.exists) continue;
            const target = parent;
            add(`move:${id}:${target}`, t => {
              if (ancestorTrashed(s.pages, id) && fault !== 'trash-ancestor') return;
              if (target >= 0 && (s.pages[target]!.stamp !== null || ancestorTrashed(s.pages, target)) && fault !== 'trash-parent') return;
              if (fault === 'cycle' || !descendants(s.pages, id).includes(target)) {
                t.pages[id]!.parent = target;
                t.pages[id]!.position = 0;
              }
            });
          }
        }
        add(`trash:${id}`, t => {
          if (p.stamp !== null) return;
          if (ancestorTrashed(s.pages, id) && fault !== 'trash-ancestor') return;
          if (p.stamp === null) t.lastTrash = {root: id, before: treeProjection(s)};
          for (const child of descendants(s.pages, id)) {
            if (t.pages[child]!.stamp === null) {
              t.pages[child]!.stamp = collideTrashTimestamps ? 1 : s.depth + 1;
              t.pages[child]!.batch = s.depth + 1;
            }
          }
        });
        if (p.stamp !== null) {
          add(`restore:${id}`, t => {
            if (ancestorTrashed(s.pages, id) && fault !== 'restore-dependent' && fault !== 'live-purge' && fault !== 'trash-ancestor') return;
            const restored = new Set([id]);
            for (let n = 0; n < pageCount; n++) {
              t.pages.forEach((q, child) => {
                if (q.exists && restored.has(q.parent) && ((fault === 'restore-stamp' ? q.stamp === p.stamp : q.batch === p.batch) || fault === 'restore-all')) {
                  restored.add(child);
                }
              });
            }
            for (const child of restored) {
              t.pages[child]!.stamp = null;
              t.pages[child]!.batch = null;
            }
          });
          add(`purge:${id}`, t => {
            if (ancestorTrashed(s.pages, id) && fault !== 'live-purge') return;
            if (descendants(s.pages, id).some(child => s.pages[child]!.stamp === null) && fault !== 'live-purge') return;
            for (const child of descendants(s.pages, id)) {
              t.pages[child]!.exists = false;
              t.pages[child]!.versions = [];
            }
          });
        }
        p.versions.forEach((content, version) => {
          add(`version:${id}:${version}`, t => {
            const q = t.pages[id]!;
            if (p.stamp !== null && fault !== 'trashed-write') return;
            if (ancestorTrashed(s.pages, id) && fault !== 'trash-ancestor') return;
            if (content !== p.content) {
              if (fault !== 'version') q.versions.push(p.content);
              q.content = content;
              q.writes++;
            }
          });
        });
      });
      return edges;
    },
    invariants: {W3: forest},
    transitionInvariants: {
      A11ancestor: (s, a, t) => !/^(save|version|move|trash):/.test(a)
        || !ancestorTrashed(s.pages, Number(a.split(':')[1])) || JSON.stringify(s.pages) === JSON.stringify(t.pages),
      A11purge: (s, a, t) => !a.startsWith('purge:') || s.pages.every((p, i) => !p.exists || p.stamp !== null || t.pages[i]!.exists),
      A11parent: (s, a, t) => !a.startsWith('move:') || Number(a.split(':')[2]) < 0
        || (s.pages[Number(a.split(':')[2])]!.stamp === null && !ancestorTrashed(s.pages, Number(a.split(':')[2])))
        || JSON.stringify(s.pages) === JSON.stringify(t.pages),
      A11: (s, a, t) => !/^(save|version):/.test(a) || s.pages.every((p, i) =>
        p.stamp === null || JSON.stringify(p) === JSON.stringify(t.pages[i])),
      W1: (s, a, t) => !a.startsWith('save:') || s.pages.every((p, i) =>
        p.parent === t.pages[i]!.parent && p.position === t.pages[i]!.position),
      W2: (s, a, t) => {
        const [op, id, content] = a.split(':');
        return op !== 'save' || s.pages[Number(id)]!.content !== Number(content)
          || JSON.stringify(s.pages) === JSON.stringify(t.pages);
      },
      W4: (s, a, t) => {
        if (!a.startsWith('restore:')) return true;
        const root = Number(a.split(':')[1]);
        if (ancestorTrashed(s.pages, root) && JSON.stringify(s.pages) === JSON.stringify(t.pages)) return true;
        const batch = s.pages[root]!.batch;
        const subtree = descendants(s.pages, root);
        return s.pages.every((p, i) =>
          (p.exists && p.stamp !== null && t.pages[i]!.stamp === null)
          === (p.exists && p.batch === batch && subtree.includes(i)));
      },
      W4identity: (s, a, t) => !s.lastTrash || a !== `restore:${s.lastTrash.root}`
        || treeProjection(t) === s.lastTrash.before,
      W7: (s, a, t) => {
        if (!a.startsWith('version:')) return true;
        const id = Number(a.split(':')[1]);
        return s.pages[id]!.content === t.pages[id]!.content
          || t.pages[id]!.versions.includes(s.pages[id]!.content);
      },
    },
    terminal: s => s.depth === maxDepth || s.pages.every(p => !p.exists),
  };
}
