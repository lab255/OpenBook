import {markAfter, type Someone} from '@/lib/authors';
import {useTranslation} from '@/providers';

/** The mark of a visitor, after a name that may be cut where there is no room. It never is. */
export function VisitorMark({who}: {who: Someone}) {
  const {t} = useTranslation();
  const mark = markAfter(t, who);
  return mark ? <span className="shrink-0" data-visitor-mark>{mark}</span> : null;
}
