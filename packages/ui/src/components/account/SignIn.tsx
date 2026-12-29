import {DEFAULT_ACCOUNT_URL} from '@book.dev/sdk';
import {GitHubLogoIcon} from '@radix-ui/react-icons';
import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {inputVariants} from '@/components/ui/input';
import {useAccount, useTranslation} from '@/providers';
import {cn} from '@/lib/utils';

/**
 * The one way to sign in, wherever an account is needed: a button, the wait with its
 * way out, and why a sign-in ended without one. A dialog that needs an account puts
 * this in its body and goes on by itself once `useAccount()` has one.
 */
export default function SignIn() {
  const {t} = useTranslation();
  const {ableMode, accountUrl, error, signIn, signInPending, submitCode} = useAccount();
  if (signInPending) return <SignInWaiting />;
  return (
    <div className="flex flex-col items-start gap-2">
      <Button className="w-full truncate sm:w-auto" onClick={signIn}>
        {/* GitHub is the one way into OpenBook's own account service. Another service
            has its own ways, so there the button doesn't name one. */}
        {!ableMode && accountUrl === DEFAULT_ACCOUNT_URL
          ? <><GitHubLogoIcon className="h-4 w-4" />{t('account.signin.signInButton')}</>
          : t('account.signin.able.signInButton')}
      </Button>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!ableMode && <ManualCodeEntry onSubmit={submitCode} />}
    </div>
  );
}

/**
 * Shown while a sign-in is open in the browser, wherever it was started: the first
 * one, another account, or signing in again. There is always a way out, and the
 * account in use stays in use.
 */
export function SignInWaiting() {
  const {t} = useTranslation();
  const {ableMode, signIn, cancel, submitCode} = useAccount();
  return (
    <div className="flex w-full flex-col items-start gap-3 rounded-lg border border-border p-4">
      <p role="status" className="text-sm text-muted-foreground">
        {t(ableMode ? 'account.signin.able.connecting' : 'account.signin.connecting')}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={signIn}>{t('account.signin.openAgain')}</Button>
        <Button variant="ghost" size="sm" onClick={cancel}>{t('account.signin.cancel')}</Button>
      </div>
      {!ableMode && <ManualCodeEntry onSubmit={submitCode} />}
    </div>
  );
}

/**
 * A fallback for when the `openbook://` deep link can't complete the sign-in
 * (e.g. unsigned dev builds, where macOS shows an "open app?" prompt the user
 * dismisses): the user copies the code from the browser and pastes it here. The
 * field accepts a bare code or the whole `openbook://auth-callback#token=…` URL.
 * Kept understated since the deep link is the normal path.
 */
function ManualCodeEntry({onSubmit}: {onSubmit: (raw: string) => void}) {
  const {t} = useTranslation();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="cursor-pointer self-start text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        {t('account.signin.manualToggle')}
      </button>
    );
  }

  const submit = (): void => {
    const v = code.trim();
    if (v) onSubmit(v);
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <p className="text-xs text-muted-foreground">{t('account.signin.manualHint')}</p>
      <textarea
        autoFocus
        value={code}
        onChange={(e) => setCode(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit();
        }}
        rows={2}
        spellCheck={false}
        placeholder={t('account.signin.manualPlaceholder')}
        className={cn(inputVariants({inputSize: 'sm'}), '!h-auto min-h-control-sm resize-none bg-background font-mono text-xs')}
      />
      <div className="flex gap-2">
        <Button size="sm" onClick={submit} disabled={!code.trim()}>
          {t('account.signin.manualSubmit')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setOpen(false);
            setCode('');
          }}
        >
          {t('account.signin.cancel')}
        </Button>
      </div>
    </div>
  );
}
