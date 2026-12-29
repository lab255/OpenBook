import {useEffect} from 'react';
import {showToast} from '@/components/ui/toast';
import {t} from '@/i18n';
import {useAccount} from '@/providers/AccountProvider';

/** Kept outside the component: the layout can mount again for the same sign-in. */
let announced: object | null = null;

/** Says whom OpenBook signed in, where the person lands. The return page often
 *  closes or moves on before anybody can read it there. */
export function SignedInNotice(): null {
  const {signedIn} = useAccount();
  useEffect(() => {
    if (!signedIn || signedIn === announced) return;
    announced = signedIn;
    showToast({
      message: signedIn.name ? t('account.returnPage.done', {name: signedIn.name}) : t('account.returnPage.doneNoName'),
    });
  }, [signedIn]);
  return null;
}
