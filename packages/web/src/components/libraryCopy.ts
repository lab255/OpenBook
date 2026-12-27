import type {LibraryMessages, LibraryProblem} from '@book.dev/server/browser';
import type {useTranslation} from '@book.dev/ui';

type Locale = ReturnType<typeof useTranslation>['locale'];

interface Copy {
  /** The notice for each problem. `mounted` replaces `body` once pages are showing. */
  problems: Record<LibraryProblem, {title: string; body: string; mounted?: string}>;
  reload: string;
  /** Errors of single changes, shown wherever the app shows an error. */
  errors: LibraryMessages;
}

// Only the web app shares a library between tabs. This loads together with the
// library, so the desktop app and the first load stay as they are.
export const LIBRARY_COPY: Record<Locale, Copy> = {
  en: {
    problems: {
      'open-elsewhere': {
        title: 'Your library is open in another tab',
        body: 'At this address, OpenBook can be open in only one tab at a time. Close the other tab, and your library opens here.',
      },
      'old-tab': {
        title: 'Reload your other OpenBook tabs',
        body: 'OpenBook was updated, and another tab still runs the earlier version. Reload or close it, and your library opens here.',
      },
      'not-responding': {
        title: 'Another OpenBook tab isn’t responding',
        body: 'Your library is open in that tab. Switch to it or close it to continue here.',
        mounted: 'Switch to that tab or close it. Keep this one open: text you type on the page is saved once the other tab answers or is closed.',
      },
      failed: {
        title: 'Your library couldn’t be opened',
        body: 'Reload this page to try again.',
        mounted: 'Reload this page to try again. Your latest changes may not have been saved.',
      },
    },
    reload: 'Reload',
    errors: {
      handover: 'The OpenBook tab that was saving this change was closed. Check the change and try again.',
      outdated: 'Another OpenBook tab is running an older version. Reload your OpenBook tabs.',
    },
  },
  de: {
    problems: {
      'open-elsewhere': {
        title: 'Deine Bibliothek ist in einem anderen Tab geöffnet',
        body: 'Unter dieser Adresse kann OpenBook nur in einem Tab gleichzeitig geöffnet sein. Schließe den anderen Tab, dann öffnet sich deine Bibliothek hier.',
      },
      'old-tab': {
        title: 'Lade deine anderen OpenBook-Tabs neu',
        body: 'OpenBook wurde aktualisiert, und in einem anderen Tab läuft noch die frühere Version. Lade ihn neu oder schließe ihn, dann öffnet sich deine Bibliothek hier.',
      },
      'not-responding': {
        title: 'Ein anderer OpenBook-Tab reagiert nicht',
        body: 'Deine Bibliothek ist in diesem anderen Tab geöffnet. Wechsle dorthin oder schließe ihn, um hier weiterzuarbeiten.',
        mounted: 'Wechsle zu dem anderen Tab oder schließe ihn. Lass diesen hier offen: Text, den du auf der Seite schreibst, wird gespeichert, sobald der andere Tab antwortet oder geschlossen ist.',
      },
      failed: {
        title: 'Deine Bibliothek konnte nicht geöffnet werden',
        body: 'Lade diese Seite neu, um es noch einmal zu versuchen.',
        mounted: 'Lade diese Seite neu, um es noch einmal zu versuchen. Deine letzten Änderungen wurden möglicherweise nicht gespeichert.',
      },
    },
    reload: 'Neu laden',
    errors: {
      handover: 'Der OpenBook-Tab, der diese Änderung gespeichert hat, wurde vorher geschlossen. Prüfe die Änderung und versuche es noch einmal.',
      outdated: 'In einem anderen OpenBook-Tab läuft eine ältere Version. Lade deine OpenBook-Tabs neu.',
    },
  },
  ja: {
    problems: {
      'open-elsewhere': {
        title: 'ライブラリは別のタブで開かれています',
        body: 'このアドレスでは、OpenBook を一度に 1 つのタブでしか開けません。別のタブを閉じると、ここでライブラリが開きます。',
      },
      'old-tab': {
        title: 'ほかの OpenBook タブを再読み込みしてください',
        body: 'OpenBook が更新されましたが、別のタブで以前のバージョンが動いています。そのタブを再読み込みするか閉じると、ここでライブラリが開きます。',
      },
      'not-responding': {
        title: '別の OpenBook タブが応答していません',
        body: 'ライブラリはそのタブで開かれています。ここで続けるには、そのタブに切り替えるか、タブを閉じてください。',
        mounted: 'そのタブに切り替えるか、タブを閉じてください。このタブは開いたままにしてください。ページに入力した文章は、別のタブが応答するか閉じられると保存されます。',
      },
      failed: {
        title: 'ライブラリを開けませんでした',
        body: 'このページを再読み込みして、もう一度お試しください。',
        mounted: 'このページを再読み込みして、もう一度お試しください。直前の変更は保存されていない可能性があります。',
      },
    },
    reload: '再読み込み',
    errors: {
      handover: 'この変更を保存していた OpenBook タブが閉じられました。変更を確認して、もう一度お試しください。',
      outdated: '別の OpenBook タブで古いバージョンが動いています。OpenBook のタブを再読み込みしてください。',
    },
  },
  zh: {
    problems: {
      'open-elsewhere': {
        title: '你的资料库已在另一个标签页中打开',
        body: '在此地址，OpenBook 同一时间只能在一个标签页中打开。关闭另一个标签页后，资料库会在此处打开。',
      },
      'old-tab': {
        title: '请重新加载其他 OpenBook 标签页',
        body: 'OpenBook 已更新，但另一个标签页仍在运行旧版本。重新加载或关闭该标签页后，资料库会在此处打开。',
      },
      'not-responding': {
        title: '另一个 OpenBook 标签页没有响应',
        body: '你的资料库已在该标签页中打开。切换到该标签页或将其关闭，即可在此继续。',
        mounted: '请切换到该标签页或将其关闭，并保持此标签页打开：你在页面上输入的文字会在另一个标签页响应或关闭后保存。',
      },
      failed: {
        title: '无法打开你的资料库',
        body: '请重新加载此页面重试。',
        mounted: '请重新加载此页面重试。你最近的更改可能尚未保存。',
      },
    },
    reload: '重新加载',
    errors: {
      handover: '正在保存此更改的 OpenBook 标签页已关闭。请检查该更改并重试。',
      outdated: '另一个 OpenBook 标签页正在运行旧版本。请重新加载你的 OpenBook 标签页。',
    },
  },
};

/** For errors raised outside React. The language provider keeps `<html lang>` current. */
export const libraryMessages = (): LibraryMessages =>
  (LIBRARY_COPY[document.documentElement.lang as Locale] ?? LIBRARY_COPY.en).errors;
