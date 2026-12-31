import {accountPerson, personLine, useHere} from './accountPerson';
import {useVisits} from './visits';
import {ProfileAvatar} from '@/components/ProfileAvatar';
import {PERSON_TEXT, PERSON_NAME, PERSON_DETAIL} from '@/components/ui/menu-app-classes';
import {useOptionalAccount, useSelfIdentity, useTranslation} from '@/providers';

/**
 * Who you are here: your name and account, or "You, on this Mac" while there is no
 * account. The sidebar's foot and Settings show the same line.
 */
export default function SelfLine({avatar}: {avatar: string}) {
  const {t} = useTranslation();
  const {name, profile, source, seed} = useSelfIdentity();
  const account = useOptionalAccount();
  const here = t(`account.person.you.${useHere()}`);
  const active = account?.accounts.find((candidate) => candidate.id === account.activeAccountId);
  const person = active && accountPerson(active, t);
  const title = source ? name : here;
  const visits = useVisits();
  const detail = person
    ? personLine(active, person.label === title ? person.detail : person.label, t)
    : source === 'profile' ? here : null;
  const line = visits ? [t('signInHere.detail'), detail].filter(Boolean).join(' · ') : detail;
  return (
    <>
      <ProfileAvatar profile={profile} seed={seed} className={avatar} />
      <span className={PERSON_TEXT}>
        <span className={PERSON_NAME} title={title}>{title}</span>
        {line && <span className={PERSON_DETAIL} title={line}>{line}</span>}
      </span>
    </>
  );
}
