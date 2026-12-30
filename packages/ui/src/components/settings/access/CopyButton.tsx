import {useEffect, useRef, useState} from 'react';
import {Button} from '@/components/ui/button';
import {copyText} from '@/lib/pageActions';
import {useTranslation} from '@/providers';

export function CopyButton({text}: {text: string}) {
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
  return <Button variant="outline" size="sm" className="shrink-0 text-foreground" onClick={() => void copy()}>{t(copied ? 'access.copied' : 'access.copy')}</Button>;
}
