import type {TKey} from '@/i18n';
import {useTranslation} from '@/providers';

/** What became of a change. That it was saved can be seen, so that is only for a screen reader. */
export function Said({said}: {said: {key: TKey; bad: boolean} | null}) {
  const {t} = useTranslation();
  return (
    <>
      <p role="status" className="sr-only">{said && !said.bad && t(said.key)}</p>
      {said?.bad && <p role="alert" className="text-sm">{t(said.key)}</p>}
    </>
  );
}
