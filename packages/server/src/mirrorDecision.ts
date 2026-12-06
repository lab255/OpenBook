/** The mirror import guard; deliberately preserves timestamp and JSON semantics. */
export function mirrorImportDecision(
  current: {data: unknown; updatedAt: string} | null,
  data: unknown,
  base: string,
): 'missing' | 'unchanged' | 'conflict' | 'update' {
  if (current === null) return 'missing';
  if (JSON.stringify(current.data) === JSON.stringify(data)) return 'unchanged';
  return current.updatedAt > base ? 'conflict' : 'update';
}
