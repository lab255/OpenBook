import {useEffect, useRef, useState} from 'react';
import {Button} from '@/components/ui/button';
import {copyText} from '@/lib/pageActions';
import {useTranslation} from '@/providers';

/** `label`: where nothing beside it says what is copied, and it is the next thing to do. */
export function CopyButton({text, label}: {text: string; label?: string}) {
  const {t} = useTranslation();
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    if (!(await copyText(text))) return;
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1500);
  };
  return <Button variant={label ? undefined : 'outline'} size="sm" className={label ? 'shrink-0' : 'shrink-0 text-foreground'} onClick={() => void copy()}>{copied ? t('access.copied') : label ?? t('access.copy')}</Button>;
}
