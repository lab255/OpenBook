import type {EffectiveVisibility, PageSharing, PageVisibility, PageVisibilitySettings, SharingLeftOut, SharingPage} from '@book.dev/sdk';

/** What the Share dialog says about the pages under one. */

const OPENNESS: Record<EffectiveVisibility, number> = {restricted: 0, members: 1, authenticated: 2, public: 3};

/** Who can really open the page, or `null` while that takes the library's default and it isn't known. */
export function effectiveScope(
  scope: PageVisibility, {above, ownAccess}: Pick<PageVisibilitySettings, 'above' | 'ownAccess'>, library: EffectiveVisibility | null,
): EffectiveVisibility | null {
  if (scope !== 'inherit') return scope;
  if (!above) return library;
  // A page kept out of a share still never opens wider than what is above it.
  if (ownAccess) return library && (OPENNESS[library] < OPENNESS[above.visibility] ? library : above.visibility);
  return above.visibility;
}

export interface IncludedPages {
  pages: number;
  rows: number;
  names: Array<SharingPage & {ownSetting?: boolean}>;
  leftOut: SharingLeftOut[];
}

/**
 * The pages to list. While a page has no general setting, sharing is about people, and
 * they reach pages under it whatever those pages' own setting; a general setting doesn't.
 */
export function includedPages({people, visibility}: PageSharing, scope: PageVisibility): IncludedPages {
  if (scope !== 'inherit') return visibility;
  const own = new Set(visibility.leftOut.filter(({why}) => why === 'own').map(({id}) => id));
  return {...people, names: people.names.map((page) => (own.has(page.id) ? {...page, ownSetting: true} : page))};
}
