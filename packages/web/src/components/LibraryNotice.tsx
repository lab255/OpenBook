import {useTranslation} from '@book.dev/ui';
import type {LibraryProblem} from '@book.dev/server/browser';

type Copy = Record<LibraryProblem, {title: string; body: string}>;

// Only the web app shares a library between tabs, and hardly anybody sees this.
// The text loads with the notice, so the desktop app and first load stay as they are.
const COPY: Record<ReturnType<typeof useTranslation>['locale'], Copy> = {
  en: {
    unsupported: {
      title: 'This browser can’t open your library',
      body: 'OpenBook needs a newer browser and a secure (https) address to keep your pages safe. Nothing in your library was changed.',
    },
    'old-tab': {
      title: 'Reload your other OpenBook tabs',
      body: 'OpenBook was updated, and another tab still runs the earlier version. Reload or close it, and your library opens here.',
    },
    'not-responding': {
      title: 'Another OpenBook tab isn’t responding',
      body: 'Your library is open in that tab. Switch to it or close it to continue here.',
    },
    failed: {
      title: 'Your library couldn’t be opened',
      body: 'Reload this page to try again.',
    },
  },
  de: {
    unsupported: {
      title: 'Dieser Browser kann deine Bibliothek nicht öffnen',
      body: 'OpenBook braucht einen neueren Browser und eine sichere Adresse (https), um deine Seiten zu schützen. An deiner Bibliothek wurde nichts geändert.',
    },
    'old-tab': {
      title: 'Lade deine anderen OpenBook-Tabs neu',
      body: 'OpenBook wurde aktualisiert, und in einem anderen Tab läuft noch die frühere Version. Lade ihn neu oder schließe ihn, dann öffnet sich deine Bibliothek hier.',
    },
    'not-responding': {
      title: 'Ein anderer OpenBook-Tab reagiert nicht',
      body: 'Deine Bibliothek ist in diesem anderen Tab geöffnet. Wechsle dorthin oder schließe ihn, um hier weiterzuarbeiten.',
    },
    failed: {
      title: 'Deine Bibliothek konnte nicht geöffnet werden',
      body: 'Lade diese Seite neu, um es noch einmal zu versuchen.',
    },
  },
  ja: {
    unsupported: {
      title: 'このブラウザではライブラリを開けません',
      body: 'ページを安全に保つため、OpenBook には新しいブラウザと安全なアドレス（https）が必要です。ライブラリの内容は変更されていません。',
    },
    'old-tab': {
      title: 'ほかの OpenBook タブを再読み込みしてください',
      body: 'OpenBook が更新されましたが、別のタブで以前のバージョンが動いています。そのタブを再読み込みするか閉じると、ここでライブラリが開きます。',
    },
    'not-responding': {
      title: '別の OpenBook タブが応答していません',
      body: 'ライブラリはそのタブで開かれています。ここで続けるには、そのタブに切り替えるか、タブを閉じてください。',
    },
    failed: {
      title: 'ライブラリを開けませんでした',
      body: 'このページを再読み込みして、もう一度お試しください。',
    },
  },
  zh: {
    unsupported: {
      title: '此浏览器无法打开你的资料库',
      body: '为保护你的页面，OpenBook 需要较新的浏览器和安全地址（https）。你的资料库未作任何更改。',
    },
    'old-tab': {
      title: '请重新加载其他 OpenBook 标签页',
      body: 'OpenBook 已更新，但另一个标签页仍在运行旧版本。重新加载或关闭该标签页后，资料库会在此处打开。',
    },
    'not-responding': {
      title: '另一个 OpenBook 标签页没有响应',
      body: '你的资料库已在该标签页中打开。切换到该标签页或将其关闭，即可在此继续。',
    },
    failed: {
      title: '无法打开你的资料库',
      body: '请重新加载此页面重试。',
    },
  },
};

/**
 * Fills the window while there is no library yet; afterwards floats over it.
 * The web app has only the utility classes that `@book.dev/ui` itself uses.
 */
export default function LibraryNotice({problem, floating}: {problem: LibraryProblem; floating: boolean}) {
  const {locale} = useTranslation();
  const {title, body} = COPY[locale][problem];
  return (
    <div
      role="alert"
      className={floating
        ? 'fixed bottom-4 left-1/2 z-toast w-80 -translate-x-1/2 rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-md'
        : 'flex h-screen flex-col items-center justify-center px-6 text-center text-foreground'}
    >
      <p className="text-sm font-medium">{title}</p>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground" style={{textWrap: 'balance'}}>{body}</p>
    </div>
  );
}
