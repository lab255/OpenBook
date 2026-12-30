import {useId, useState} from 'react';
import type {MemberRole} from '@book.dev/sdk';
import {cleanError} from '@/components/settings/adminGate';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select} from '@/components/ui/select';
import {useData} from '@/data';
import {useTranslation} from '@/providers';
import {useAttempt} from './useAccessChange';

/** What a member's role lets them do, in the words of the rows. */
export function RoleSelect({name, value, disabled, onChange}: {name: string; value: MemberRole; disabled: boolean; onChange: (role: MemberRole) => void}) {
  const {t} = useTranslation();
  return (
    <Select aria-label={name} value={value} inputSize="sm" align="end" wrapperClassName="w-auto" disabled={disabled} onChange={(e) => onChange(e.target.value as MemberRole)}>
      <option value="viewer">{t('access.canComment')}</option>
      <option value="admin">{t('access.canManage')}</option>
    </Select>
  );
}

/** Adds somebody to the library itself, by their email address. */
export function AddMember({onAdded, onCancel}: {onAdded: (who: string) => void; onCancel: () => void}) {
  const {t} = useTranslation();
  const client = useData();
  const attempt = useAttempt();
  const id = useId();
  const [who, setWho] = useState('');
  const [role, setRole] = useState<MemberRole>('viewer');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    const value = who.trim();
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    try {
      await attempt(() => client.inviteMember(value, {role}));
      onAdded(value);
    } catch (e) {
      setError(cleanError(e, ''));
      setBusy(false);
    }
  };
  return (
    <form
      className="flex flex-col gap-2 rounded-md bg-muted px-3 py-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <Label htmlFor={id} className="text-sm font-medium">{t('visitors.addMember')}</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          autoFocus
          id={id}
          type="email"
          autoComplete="off"
          inputSize="sm"
          className="min-w-32 flex-1 bg-background max-[30rem]:basis-full"
          placeholder={t('sharePage.email')}
          aria-describedby={`${id}-hint`}
          value={who}
          onChange={(e) => setWho(e.target.value)}
        />
        <RoleSelect name={t('members.inviteRole')} value={role} disabled={busy} onChange={setRole} />
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">{t('visitors.memberHint')}</p>
      {error !== null && <p role="alert" className="text-sm">{error ? t('visitors.addFailed', {error}) : t('visitors.addFailedPlain')}</p>}
      <span className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button type="submit" size="sm" disabled={busy || !who.trim()}>{t('common.add')}</Button>
      </span>
    </form>
  );
}
