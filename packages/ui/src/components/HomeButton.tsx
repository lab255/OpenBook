import {House} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useNavigation, useTranslation} from '@/providers';
import {HOME_PAGE_ID} from '@/lib/homePage';
import {useLibraryClosed} from '@/lib/libraryClosed';
import {SIDEBAR_HOVER, SIDEBAR_SELECTED_ROW} from '@/lib/sidebarStyles';
import {cn} from '@/lib/utils';

/** Sidebar launcher for the Home view — the library's new-tab page. */
export default function HomeButton() {
  const {currentPageId, selectPageInPane} = useNavigation();
  const {t} = useTranslation();
  const {covers} = useLibraryClosed();
  const selected = currentPageId === HOME_PAGE_ID && !covers;
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn(
        'relative flex grow justify-start gap-2 px-2 text-sm text-muted-foreground',
        SIDEBAR_HOVER,
        selected && SIDEBAR_SELECTED_ROW,
      )}
      onClick={() => selectPageInPane(HOME_PAGE_ID, 'primary')}
    >
      <House className="h-4 w-4 shrink-0" />
      <span className="grow text-left">{t('nav.home')}</span>
    </Button>
  );
}
