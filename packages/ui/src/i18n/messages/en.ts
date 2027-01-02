/**
 * The English message catalog — the **source of truth** for i18n. Other locales
 * (`de`/`ja`/`zh`) mirror this shape and may omit keys (they fall back to English).
 * Keys are referenced as dotted paths, e.g. `t('settings.title')`. `{var}`
 * placeholders are interpolated by `t(key, {var})`.
 */
export const en = {
  blockEditor: {togglelistToggle: 'Expand or collapse toggle list', togglelistEmpty: 'Empty toggle. Click to add content.', togglelistSummary: 'Toggle', resizeColumn: 'Resize column {column}', accordionItem: 'Item {number}', accordionAddLabel: 'Item', accordionAdd: 'Add item', accordionItemLabel: 'Item label'},
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {workspace: {
    breadcrumb: string;
    home: string;
    reload: string;
    minimize: string;
    restore: string;
    maximize: string;
    about: string;
    title: string;
    tagline: string;
    description: string;
    learn: string;
    support: string;
    slides: string;
    open: string;
    previous: string;
    nextSlide: string;
    exit: string;
    escape: string;
    next: string;
    end: string;
    notes: string;
    empty: string;
    elapsed: string;
    loading: string;
  }} : {
    workspace: {
      breadcrumb: 'Breadcrumb',
      home: 'Go to Home',
      reload: 'Reload',
      minimize: 'Minimize',
      restore: 'Restore',
      maximize: 'Maximize',
      about: 'About',
      title: 'About OpenBook',
      tagline: 'A second brain for thinking in public and in private.',
      description: 'OpenBook is a notebook for writing, organizing, and connecting your ideas — with live, reactive blocks that turn notes into something you can compute with. Your pages are yours, stored locally and synced on your terms.',
      learn: 'Learn more',
      support: 'Get support',
      slides: 'Slide presentation of the page',
      open: 'Open the page to present it.',
      previous: 'Previous slide',
      nextSlide: 'Next slide',
      exit: 'Exit present',
      escape: 'Exit (Esc)',
      next: 'Next',
      end: 'End of deck',
      notes: 'Speaker notes',
      empty: 'No notes for this slide',
      elapsed: 'Elapsed time',
      loading: 'Loading…',
    },
  }),
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {review: {
    visitor: string;
    visitorMark: string;
    visitorNamed: string;
    notMember: string;
    askedBy: string;
    askedByVisitor: string;
    askedByOwner: string;
    unnamed: string;
    agent: string;
    hidden: string;
    hiddenBefore: string;
    sent: string;
    noPage: string;
    open: string;
    empty: string;
    hint: string;
    pending: string;
    blocks: string;
    thread: string;
    resolved: string;
    edit: string;
    description: string;
    current: string;
    suggested: string;
    text: string;
    suggest: string;
    notSent: string;
    unsure: string;
    add: string;
    body: string;
    comment: string;
    suggestion: string;
    comments: string;
    replace: string;
    set: string;
    insert: string;
    move: string;
    theme: string;
    table: string;
    database: string;
    page: string;
    accepted: string;
    rejected: string;
    accept: string;
    reject: string;
    discuss: string;
    one: string;
    many: string;
    showRow: string;
    block: string;
    changeText: string;
    addBlocks: string;
    moveBlock: string;
    removeBlock: string;
    changeBlock: string;
    changeTable: string;
    changeLook: string;
    changeDetails: string;
    changeRow: string;
    changeColumn: string;
    changeColumns: string;
    createDatabase: string;
    columnType: string;
    columnOptions: string;
    placeAfter: string;
    placeFirst: string;
    placeIn: string;
    elsewhere: string;
    noChange: string;
    unknown: string;
    wrote: string;
    mention: string;
    optionName: string;
    removesOption: string;
    renamesOption: string;
    optionColor: string;
    dismiss: string;
    dismissSuggestion: string;
    addedAfter: string;
    addedFirst: string;
    addedLast: string;
    addedIn: string;
    changedSince: string;
    newPage: string;
    newRow: string;
    newDatabase: string;
    makePage: string;
    makeRow: string;
    makeDatabase: string;
    members: string;
    invited: string;
    shared: string;
    rowShared: string;
    sharedOpen: string;
    rowSharedOpen: string;
    also: string;
    moreText: string;
    formula: string;
    formulas: string;
    embed: string;
    embeds: string;
    image: string;
    images: string;
    tableOne: string;
    tables: string;
    link: string;
    links: string;
    other: string;
    others: string;
    file: string;
    files: string;
    needsAdmin: string;
    needsAdminDatabase: string;
    someone: string;
    deletes: string;
    all: string;
    asText: string;
    unfit: string;
    again: string;
    notDone: string;
    notShown: string;
    appRemoved: string;
    someApp: string;
    noText: string;
    columns: string;
  }} : {
    review: {
      visitor: 'Visitor',
      visitorMark: 'visitor',
      visitorNamed: '{name} (visitor)',
      notMember: 'not a member',
      askedBy: 'Assistant, asked by {name}',
      askedByVisitor: 'Assistant, asked by a visitor',
      askedByOwner: 'Assistant, asked by the owner',
      unnamed: 'Someone',
      agent: 'AI agent',
      hidden: 'Comments and suggestions are shown only to members of this library and people this page is shared with.',
      hiddenBefore: 'Only members of this library and people this page is shared with will see what you send. It won’t show here afterwards.',
      sent: 'Sent to the people who can see comments on this page.',
      noPage: 'No page selected',
      open: 'Open a page to review its suggestions and comments.',
      empty: 'No suggestions or comments yet.',
      hint: 'Select text or a block in the document and choose “Suggest edit”, or ask the assistant to propose changes.',
      pending: 'Open suggestions',
      blocks: 'Block comments',
      thread: 'Comment thread',
      resolved: 'Resolved',
      edit: 'Suggest an edit',
      description: 'Propose new text for this block. It is saved for review, not applied.',
      current: 'Current',
      suggested: 'Suggested',
      text: 'Suggested text',
      suggest: 'Suggest',
      notSent: 'This couldn’t be sent. Try again.',
      unsure: 'This may already have been sent, but that can’t be checked. If you send it again, it’s added as a new one.',
      add: 'Add a comment…',
      body: 'Comment body',
      comment: 'Comment',
      suggestion: 'Open suggestion',
      comments: 'View comments',
      replace: 'Replace text',
      set: 'Set cell',
      insert: 'Insert',
      move: 'Move',
      theme: 'Page theme',
      table: 'Table structure',
      database: 'Database change',
      page: 'Page change',
      accepted: 'Accepted',
      rejected: 'Rejected',
      accept: 'Accept',
      reject: 'Reject',
      discuss: 'Discuss',
      one: '{count} comment',
      many: '{count} comments',
      showRow: 'Make this row visible to everyone who can see its database.',
      block: 'Block change',
      changeText: 'Change text in “{page}”',
      addBlocks: 'Add to “{page}”',
      moveBlock: 'Move something within “{page}”',
      removeBlock: 'Remove from “{page}”',
      changeBlock: 'Change a block in “{page}”',
      changeTable: 'Change a table in “{page}”',
      changeLook: 'Change how “{page}” looks',
      changeDetails: 'Change the details of “{page}”',
      changeRow: 'Change the row “{row}” in “{database}”',
      changeColumn: 'Change the column “{column}” in “{database}”',
      changeColumns: 'Change the columns of “{database}”',
      createDatabase: 'Create the database “{name}” in “{page}”',
      columnType: 'Type',
      columnOptions: 'Options',
      placeAfter: '“{block}” after “{previous}”',
      placeFirst: '“{block}” at the start',
      placeIn: '“{block}” at the start of “{container}”',
      elsewhere: 'This suggestion is about something that isn’t on this page, so it can’t be accepted.',
      noChange: 'There is nothing left here for it to change.',
      unknown: 'Couldn’t find out what this would change.',
      wrote: '{name} wrote:',
      mention: '{page} (page)',
      optionName: '“{option}”',
      removesOption: 'Removes the option {option}',
      renamesOption: 'The option {from} becomes {to}',
      optionColor: 'Colour of {option}',
      dismiss: 'Dismiss',
      dismissSuggestion: 'Dismiss suggestion',
      addedAfter: 'After “{previous}”',
      addedFirst: 'At the start of the page',
      addedLast: 'At the end of the page',
      addedIn: 'At the start of “{container}”',
      changedSince: 'This has changed since you last looked. Check it, then accept.',
      newPage: 'New page',
      newRow: 'New row',
      newDatabase: 'New database',
      makePage: 'Accepting makes this page under “{page}”.',
      makeRow: 'Accepting adds this row to “{page}”.',
      makeDatabase: 'Accepting makes this database under “{page}”.',
      members: 'Every member of this library can open it then.',
      invited: 'Only the owner, admins and people invited to it can open it then.',
      shared: 'More people can open the page it goes under, but not this one until you share it.',
      rowShared: 'More people can open the database, but not this row until you share it.',
      sharedOpen: 'More people can open the page it goes under, but not this one until you share it or open this library to more people.',
      rowSharedOpen: 'More people can open the database, but not this row until you share it or open this library to more people.',
      also: 'Also has {what}.',
      moreText: 'more text',
      formula: 'a formula',
      formulas: '{count} formulas',
      embed: 'an embed',
      embeds: '{count} embeds',
      image: 'a picture',
      images: '{count} pictures',
      tableOne: 'a table',
      tables: '{count} tables',
      link: 'a link',
      links: '{count} links',
      other: 'another block',
      others: '{count} other blocks',
      file: 'a file',
      files: '{count} files',
      needsAdmin: 'Only the owner and admins can accept this, because it adds a page to the library.',
      needsAdminDatabase: 'Only the owner and admins can accept this, because it adds a database to the library.',
      someone: 'Unknown sender',
      deletes: 'Rejecting deletes the proposed content.',
      all: 'Show everything',
      asText: 'Formulas and embeds are shown as text.',
      unfit: 'The database has changed, so this row no longer fits. Reject it and ask for a new one.',
      again: 'This couldn’t be accepted. Check it again before you accept it.',
      notDone: 'This couldn’t be rejected. Try again.',
      notShown: 'This couldn’t be shown. Try again.',
      appRemoved: 'App removed',
      someApp: 'An app',
      noText: 'No text',
      columns: 'Properties',
    },
  }),
  common: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {
      collapse: string;
      expand: string;
      confirm: string;
    } : {
      collapse: 'Collapse',
      expand: 'Expand',
      confirm: 'Confirm',
    }),
    cancel: 'Cancel',
    close: 'Close',
    delete: 'Delete',
    save: 'Save',
    add: 'Add',
    remove: 'Remove',
    copy: 'Copy',
    untitled: 'Untitled',
    undo: 'Undo',
    settings: 'Settings',
    noOptions: 'No options',
    moreInfo: 'More info',
  },
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {libraryWindow: {
    opening: string;
    cantReach: string;
    cantReachShort: string;
    tryAgain: string;
    cantOpen: string;
    signInAgain: string;
    signIn: string;
    closeTitle: string;
    closeBody: string;
    close: string;
    reloadTitle: string;
    reload: string;
    quitTitle: string;
    quitBody: string;
    quit: string;
    signOutTitle: string;
    signOut: string;
    isOpen: string;
    recording: string;
    fileReady: string;
    save: string;
    notSaved: string;
    fileNotSaved: string;
    ok: string;
  }; leave: {
    title: string;
    body: string;
    keep: string;
    quit: string;
    restart: string;
    close: string;
    reload: string;
  }} : {
    // Shown by the desktop app when a save can't finish before it quits.
    libraryWindow: {
      opening: 'Opening “{name}”…',
      cantReach: 'Can’t reach “{name}”.',
      cantReachShort: 'Can’t reach',
      tryAgain: 'Try Again',
      cantOpen: 'You can’t open “{name}” with this account.',
      signInAgain: 'Sign in again to keep working in “{name}”.',
      signIn: 'Sign In',
      closeTitle: 'Close “{name}” without saving?',
      closeBody: 'Your last changes can’t be saved without a connection.',
      close: 'Close',
      reloadTitle: 'Reload “{name}” without saving?',
      reload: 'Reload',
      quitTitle: 'Quit without saving?',
      quitBody: '“{name}” has changes that can’t be saved without a connection.',
      quit: 'Quit',
      signOutTitle: 'Sign out without saving?',
      signOut: 'Sign Out',
      isOpen: 'Open in another window',
      recording: 'Recording works in the browser.',
      fileReady: '“{name}” is ready.',
      save: 'Save…',
      notSaved: 'Couldn’t save “{name}”.',
      fileNotSaved: 'Couldn’t save the file.',
      ok: 'OK',
    },
    leave: {
      title: 'Your latest changes aren’t saved yet',
      body: 'OpenBook couldn’t save them in time. If you leave now, they may be lost.',
      keep: 'Keep open',
      quit: 'Quit anyway',
      restart: 'Restart anyway',
      close: 'Close anyway',
      reload: 'Reload anyway',
    },
  }),
  comments: {
    delete: 'Delete comment',
  },
  errorBoundary: {
    title: 'Something went wrong',
    message: 'This part of OpenBook ran into an unexpected error. Your work is saved — you can head back home or reload.',
    pageTitle: 'This page couldn\'t be opened',
    pageMessage: 'Its content ran into an error while rendering. Your other pages are fine — open one from the sidebar, or head home.',
  },
  navigation: {
    loadError: {
      title: 'Can\'t reach this library',
      localUnreachable: 'This library\'s local service isn\'t responding.',
      unreachable: __OB_SAFE_EXPORT_VIEWER__ ? 'The device that publishes this library may be offline or unreachable.' : 'The computer that keeps this library may be offline or out of reach.',
      siteOffline: __OB_SAFE_EXPORT_VIEWER__ ? 'The device that publishes this library is offline right now.' : 'The computer that keeps this library is offline right now.',
      retry: 'Retry',
    },
  },
  settings: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {description: string} : {
      description: 'Application settings',
    }),
    title: 'Settings',
    fullscreen: 'Full screen',
    exitFullscreen: 'Exit full screen',
    enterFullscreen: 'Enter full screen',
    closeSettings: 'Close settings',
    searchPlaceholder: 'Search settings…',
    searchNoResults: 'No settings match your search.',
    section: {
      preferences: 'Preferences',
      account: __OB_SAFE_EXPORT_VIEWER__ ? 'Account' : 'You',
      library: 'Library',
      advanced: 'Advanced',
    },
    tab: {
      general: 'General',
      libraries: 'Libraries & servers',
      profile: 'Profile',
      appearance: 'Appearance',
      customisation: 'Shortcuts',
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {updates: string} : {updates: 'Updates'}),
      signin: __OB_SAFE_EXPORT_VIEWER__ ? 'Account & sync' : 'Account',
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {access: string} : {access: 'Access'}),
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {sharing: 'Sharing & publishing'} : {}),
      extensions: 'Extensions',

      ai: 'AI',
      admin: 'Backups & data',
      agents: 'Agents & AI admin',
      diagnostics: 'Diagnostics',
    },
    scope: {
      device: 'This device',
      library: 'This library',
      account: __OB_SAFE_EXPORT_VIEWER__ ? 'Your account' : 'OpenBook account',
    },
  },
  appearance: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {
      defaultBackground: string;
      backgroundColor: string;
      changeCover: string;
      gradient: Record<(typeof import('@book.dev/sdk').COVER_GRADIENTS)[number]['id'], string>;
    } : {
      defaultBackground: 'Default background',
      backgroundColor: 'Background {color}',
      changeCover: 'Change',
      gradient: {
        dawn: 'Dawn',
        ocean: 'Ocean',
        dusk: 'Dusk',
        forest: 'Forest',
        ember: 'Ember',
        slate: 'Slate',
        citrus: 'Citrus',
        mint: 'Mint',
        grape: 'Grape',
        sand: 'Sand',
        rose: 'Rose',
        night: 'Night',
      },
    }),
    title: 'Appearance',
    colorMode: 'Color mode',
    light: 'Light',
    dark: 'Dark',
    system: 'System',
    colorScheme: 'Color scheme',
    colorTheme: 'Accent color',
    colorThemeHint: 'The accent threads through buttons, links, the sidebar, and the logo.',
    accentGray: 'Gray',
    accentBold: 'Bold',
    accentPastel: 'Pastel',
    accentNeutral: 'Neutral',
    sidebar: 'Sidebar',
    sidebarHint: 'A soft tinted panel, or a full accent surface.',
    sidebarTinted: 'Tinted',
    sidebarAccent: 'Full accent',
    interfaceIntensity: 'Interface',
    interfaceIntensityHint: 'How saturated the neutral gray surfaces read.',
    neutralWarm: 'Warm',
    neutralCool: 'Cool',
    neutralNeutral: 'Neutral',
    controlIntensity: 'Control intensity',
    controlIntensityHint: 'How strongly buttons and rows shade on hover and when selected.',
    dataColors: 'Data colours',
    dataColorsHint: 'The palette for tags, charts, map pins, and status lights.',
    dataColorsPastel: 'Pastel',
    dataColorsVivid: 'Vivid',
    dataColorsMuted: 'Muted',
    blurOverlays: 'Blur behind overlays',
    blurOverlaysHint: 'Blur the page when a dialog or search opens.',
    // Layout toggle moved here from the Shortcuts tab (SET2-7).
    autoHideSidebar: 'Auto-hide sidebar',
    autoHideSidebarHint: 'Collapse the sidebar until you move to the screen edge.',
    levelOff: 'Off',
    levelSubtle: 'Subtle',
    levelMedium: 'Medium',
    levelStrong: 'Strong',
    levelSoft: 'Soft',
    levelVivid: 'Vivid',
    pageTheme: 'Page theme',
    pageThemeHint: 'Override the accent and style for this page only.',
    presets: 'Page theme',
    presetsHint: 'A coordinated look — control colour, font, background, and cover in one tap.',
    preset: {
      clean: 'Clean',
      editorial: 'Editorial',
      notebook: 'Notebook',
      technical: 'Technical',
      vibrant: 'Vibrant',
      calm: 'Calm',
    },
    controlColor: 'Control colour',
    controlColorHint: 'The accent for buttons, links, and selection.',
    matchApp: 'Match app',
    pageCustomiseSubtitle: 'Cover, width, theme & typefaces — this page only',
    pageCustomiseEmpty: 'Open a page to customise it here.',
    // Cross-pointers between the two appearance scopes (OB-548 / SET2-7): the
    // per-page Customise pane and the app-wide Appearance settings share the same
    // pickers, so each surface links to the other to keep the scope clear.
    appWidePointer: 'App-wide theme & colours',
    perPageTitle: 'Style one page',
    perPagePointer: 'To style just one page — theme, fonts, cover, width — use that page’s Customise pane.',
    openPageCustomise: 'Open Customise pane',
    cover: 'Cover',
    coverHint: 'A banner image or gradient above the title.',
    fullWidth: 'Full width',
    fullWidthHint: 'Use the whole page width — on by default for databases.',
    // Per-page agent-edits override (AGED-5). Inherit follows the library default;
    // Suggest / Direct pin this page regardless of the library setting.
    agentEdits: 'Agent edits',
    agentEditsHint: 'Whether agents edit this page directly or file suggestions to review.',
    agentEditsInherit: 'Library default',
    agentEditsSuggest: 'Suggest edits for review',
    agentEditsDirect: 'Edit page directly',
    agentEditsInheritingSuggest: 'Following the library default — agents suggest edits for review.',
    agentEditsInheritingDirect: 'Following the library default — agents edit this page directly.',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {agentEditsFollowingDatabase: string} : {agentEditsFollowingDatabase: 'Following its database — agents suggest edits for review.'}),
    background: 'Background',
    backgroundHint: 'Tint the page canvas.',
    fontBody: 'Body font',
    fontBodyHint: 'The primary typeface, used for paragraphs.',
    fontHeading: 'Heading font',
    fontHeadingHint: 'The secondary typeface, used for the title and headings.',
    fontSans: 'Sans',
    fontSerif: 'Serif',
    fontMono: 'Mono',
    fontCustom: 'Custom',
    fontCustomPlaceholder: 'e.g. "Inter", system-ui',
  },
  theme: {
    default: 'Default',
    sandstone: 'Sandstone',
    slate: 'Slate',
    ocean: 'Ocean',
    forest: 'Forest',
    violet: 'Violet',
    sunset: 'Sunset',
    rose: 'Rose',
    teal: 'Teal',
    amber: 'Amber',
    graphite: 'Graphite',
    'pastel-sky': 'Sky',
    'pastel-mint': 'Mint',
    'pastel-lavender': 'Lavender',
    'pastel-rose': 'Blush',
    'pastel-peach': 'Peach',
    'pastel-butter': 'Butter',
  },
  nav: {
    sidebar: 'Sidebar',
    pages: 'Pages',
    newPage: 'New page',
    newDatabase: 'New database',
    back: 'Back',
    forward: 'Forward',
    goBack: 'Go back',
    goForward: 'Go forward',
    toggleSidebar: 'Toggle sidebar',
    trash: 'Trash',
    more: 'More actions',
    favorites: 'Favorites',
    recents: 'Recents',
    suggested: 'Suggested',
    home: 'Home',
    templates: 'Templates',
    // Sidebar page-tree empty state (a brand-new library with no pages).
    emptyPages: 'No pages yet',
    emptyPagesHint: __OB_SAFE_EXPORT_VIEWER__ ? 'Create a page or start from a template.' : 'Your pages will be listed here.',
    crumbMenu: 'Siblings and subpages of "{page}"',
    crumbSiblings: 'Siblings',
    crumbSubpages: 'Subpages',
    crumbCollapsed: 'Show hidden pages',
    hiddenPage: 'Hidden from navigation and search',
  },
  tabs: {
    new: 'New tab',
    close: 'Close tab',
    closeOthers: 'Close other tabs',
    closeRight: 'Close tabs to the right',
    duplicate: 'Duplicate tab',
    moveToWindow: 'Move to new window',
  },
  trash: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {blockedAncestor: string; blockedLive: string; blockedBulk: string; blockedInaccessible: string; moreNames: string} : {
      blockedAncestor: 'A containing page is in trash. Restore or delete that page first.',
      blockedLive: 'This page contains the live page “{page}” and cannot be permanently deleted. Restore it before managing its contents.',
      blockedInaccessible: 'This page contains a live page you cannot access. Restore this page before managing its contents.',
      moreNames: 'and {count} more',
      blockedBulk: '{count} page(s) could not be permanently deleted: {pages}. Restore these pages before managing their live contents.',
    }),
    movedToast: 'Moved "{page}" to trash',
    description: 'Deleted pages stay here until you restore them or they are cleaned up automatically.',
    loading: 'Loading…',
    empty: 'The trash is empty.',
    restore: 'Restore',
    restoreItem: 'Restore {page}',
    deleteForever: 'Delete forever',
    purgeItem: 'Delete {page} forever',
    purgeTitle: 'Permanently delete "{page}"?',
    cannotUndo: 'This cannot be undone.',
    emptyTitle: 'Empty the trash?',
    emptyBody: 'Permanently delete everything in the trash. This cannot be undone.',
    emptyTrash: 'Empty trash',
    // Full-page trash view (the navigable `?page=trash` pseudo-page).
    pageEmptyHint: 'Deleted pages will appear here.',
  },
  pane: {
    config: 'Block settings',
    configEmpty: 'Open a block’s settings to edit it here.',
    customise: 'Customise',
    review: 'Review',
    links: 'Linked references',
    graph: 'Page graph',
    agent: 'Assistant',
    history: 'Version history',
    hide: 'Hide split pane',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {backTo: string} : {backTo: 'Back to {page}'}),
    makeMain: 'Make this the main pane',
    splitView: 'Split view',
  },
  history: {
    title: 'Version history',
    noPage: 'Open a page to see its version history.',
    loading: 'Loading versions…',
    empty: 'No saved versions yet.',
    emptyHint: 'Versions are captured automatically as you edit and save this page.',
    loadError: 'Couldn’t load version history.',
    retry: 'Try again',
    current: 'Current',
    currentVersion: 'Current version',
    currentHint: 'The live document — you’re viewing it now.',
    previewing: 'Previewing {when} · {who}',
    unknownAuthor: 'Unnamed collaborator',
    serverAuthor: 'Automatic checkpoint',
    selectHint: 'Select a version to preview it here.',
    previewError: 'Couldn’t load this version’s preview.',
    restore: 'Restore this version',
    restoring: 'Restoring…',
    confirmTitle: 'Restore this version?',
    confirmBody: 'This replaces the current content. The current version stays recoverable in history.',
    confirmAction: 'Restore',
    restored: 'Version restored.',
    restoreError: 'Couldn’t restore this version.',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {versionMissing: string} : {versionMissing: 'Version no longer exists.'}),
    // PVH-6 — Preview ⇄ Compare toggle + the diff view.
    viewMode: 'View mode',
    preview: 'Preview',
    compare: 'Compare',
    compareTitle: 'Compare this version with the current document',
    previewTitle: 'Preview this version read-only',
    comparing: 'Changes from {when} → current',
    diffLoading: 'Computing changes…',
    diffError: 'Couldn’t compute the differences.',
    diffNoChanges: 'No changes — this version matches the current document.',
    diffAdded: 'Added',
    diffRemoved: 'Removed',
    diffChanged: 'Changed',
    diffEmptyBlock: '(empty)',
    diffFormattingChanged: 'Formatting changed',
    diffOpaqueChanged: '{type} changed',
    diffUnchangedRunPlural: '{count} unchanged blocks',
    diffHideUnchanged: 'Hide unchanged',
  },
  move: {
    title: 'Move page',
    heading: 'Move "{page}" to…',
    placeholder: 'Search for a destination…',
    topLevel: 'Top level',
    currentLocation: 'current location',
    noResults: 'No destination found.',
  },
  menu: {
    clipboard: {copy: 'Copy', cut: 'Cut', paste: 'Paste'},
    colour: {
      default: 'Default', gray: 'Grey', brown: 'Brown', orange: 'Orange', yellow: 'Yellow',
      green: 'Green', blue: 'Blue', purple: 'Purple', pink: 'Pink', red: 'Red',
    },
    openTab: 'Open in new tab',
    openWindow: 'Open in new window',
    openSplit: 'Open in split view',
    diffAgainstCurrent: 'Compare with current',
    acceptSuggestion: 'Accept suggestion',
    rejectSuggestion: 'Reject suggestion',
    copyMessage: 'Copy message',
    favorite: 'Add to favorites',
    unfavorite: 'Remove from favorites',
    rename: 'Rename',
    copyLink: 'Copy link',
    copyLinkLocalOnly: __OB_SAFE_EXPORT_VIEWER__ ? 'This link only works on this device. Publish this library to get a link you can share.' : 'This link only works on this device. Turn on the web address to get a link you can share.',
    copyLinkPublish: __OB_SAFE_EXPORT_VIEWER__ ? 'Publish' : 'Open Access',
    // Desktop-only: an `openbook://page/<id>` link that opens the page in the app.
    copyInternalLink: 'Copy internal link',
    internalLinkCopied: 'Internal link copied',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {linkCopied: string; favoriteAdded: string} : {linkCopied: 'Link copied', favoriteAdded: 'Added to favorites'}),
    duplicate: 'Duplicate',
    addSubpage: 'Add subpage',
    addDatabase: 'Add database',
    moveTo: 'Move to…',
    moveToTrash: 'Move to trash',
    options: 'Menu',
    fullWidth: 'Full width',
    favourite: 'Favourite',
    sectionPage: 'Page',
    block: {
      sectionBlock: 'Block',
      moveUp: 'Move up',
      moveDown: 'Move down',
      duplicate: 'Duplicate',
      deleteBlock: 'Delete block',
      linkToPage: 'Link to page',
      suggestEdit: 'Suggest edit…',
      comment: 'Comment…',
      bulkSelected: '{count} blocks selected',
      bulkDuplicate: 'Duplicate {count}',
      bulkTurnInto: 'Turn into ({count})',
      bulkDelete: 'Delete {count}',
    },
    table: {
      sectionRow: 'Row',
      sectionColumn: 'Column',
      rowOptions: 'Row {n} options',
      columnOptions: 'Column {n} options',
      insertRowAbove: 'Insert row above',
      insertRowBelow: 'Insert row below',
      insertColumnLeft: 'Insert column left',
      insertColumnRight: 'Insert column right',
      insertRowsAboveN: 'Insert {n} rows above',
      insertRowsBelowN: 'Insert {n} rows below',
      insertColumnsLeftN: 'Insert {n} columns left',
      insertColumnsRightN: 'Insert {n} columns right',
      duplicateRow: 'Duplicate row',
      moveRowUp: 'Move row up',
      moveRowDown: 'Move row down',
      moveColumnLeft: 'Move column left',
      moveColumnRight: 'Move column right',
      deleteRow: 'Delete row',
      deleteColumn: 'Delete column',
      rowColour: 'Row colour',
      columnColour: 'Column colour',
      toggleHeader: 'Toggle header row',
      // TBL-6 — the range variant of the cell menu (right-click inside a
      // multi-cell selection). Singular counts reuse deleteRow/deleteColumn;
      // selecting a whole live axis uses deleteTable.
      sectionSelection: 'Selection',
      clearCells: 'Clear contents',
      tintCells: 'Cell colour',
      deleteTable: 'Delete table',
      mergeCells: 'Merge cells',
      splitCell: 'Split cell',
      rangeToolbar: 'Cell selection actions',
      rangeToolbarMore: 'More cell actions',
      deleteRowsN: 'Delete {n} rows',
      deleteColumnsN: 'Delete {n} columns',
    },
  },
  share: {
    open: 'Share',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {unsupportedHint: 'Sharing isn’t available on this server.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {title: 'Share this page'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {description: 'Choose who can access this page, and invite people to view or edit it.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {loadError: 'Couldn’t load sharing settings for this page.'} : {}),
    unclaimedNotice: __OB_SAFE_EXPORT_VIEWER__ ? 'Settings apply once you claim this library — until then anyone who can reach it can edit.' : 'These settings take effect once this library has an owner. Until then, what people can do depends on the library’s default.',
    browserLocalNotice: __OB_SAFE_EXPORT_VIEWER__ ? 'Only this browser can reach this library — publish from the desktop app to share.' : 'Only this browser can reach this library. To share it, use the OpenBook desktop app.',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {enforcementCaveat:
      'People you invite may not be able to open this page at its published link yet — that’s still rolling out. Direct access is already limited as set here.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {siteRestrictedNotice:
      'This page is set to anyone-with-the-link, but your address doesn’t serve pages to signed-out visitors yet — turn on published pages so they can open it.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {makeSitePublished: 'Serve published pages'} : {}),
    // The address scope is library-global — shown here per-page, but it governs
    // every published page, so say so plainly to avoid a per-page misread.
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {siteGlobalHint: 'Applies to your whole library, not just this page.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {siteScopeLibraryTag: '· whole library'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {publishState: {
      liveAt: 'Published at',
      notPublished: 'Not published',
      guestOff: 'Published, but signed-out visitors can\'t open it.',
      live: 'Published',
      action: 'Publish page',
    }} : {}),
    listing: {
      label: 'Hide from navigation and search',
      hint: 'Keep this page out of navigation and search. People with access can still open its link.',
      inheritHint: 'Applies only to this page; access still follows the library default.',
      restrictedHint: 'Only invited people can reach this page, so navigation and search visibility do not apply.',
    },
    forms: {
      accepts: 'This page accepts public submissions',
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {status: 'Ready'} : {}),
      blocked: 'Blocked',
      settings: 'Form settings',
      notReady: 'This form isn\'t ready — bind a database to accept responses',
      reachability: {
        liveAt: 'Signed-out visitors can submit at {host}.',
        live: __OB_SAFE_EXPORT_VIEWER__ ? 'Signed-out visitors who can open this public page can submit.' : 'Anyone who can open this shared page can send the form, without signing in.',
        pageLimited: __OB_SAFE_EXPORT_VIEWER__ ? 'The form is enabled, but signed-out visitors cannot reach it until this page is public.' : 'The form is on, but people who aren’t signed in can’t reach it until this page is shared by link.',
        addressLimited: __OB_SAFE_EXPORT_VIEWER__ ? 'The page is public, but this address does not serve it to signed-out visitors.' : 'The page is shared by link, but at the web address everyone has to sign in.',
        unpublished: __OB_SAFE_EXPORT_VIEWER__ ? 'The page is public, but this library does not have a public address yet.' : 'The page is shared by link, but this library has no web address yet.',
        browserLocal: __OB_SAFE_EXPORT_VIEWER__ ? 'Only this browser can reach the form; publish from the desktop app to accept submissions from others.' : 'Only this browser can reach the form. To collect answers from others, use the OpenBook desktop app.',
        checking: 'Checking whether signed-out visitors can reach the form…',
        guestBlocked: __OB_SAFE_EXPORT_VIEWER__ ? 'A public address is configured, but signed-out visitors cannot reach the form.' : 'This library has a web address, but it is closed to people who aren’t signed in.',
      },
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {guestOffCaveat: 'Guest access is off, so signed-out visitors get a "page not found" (404) error even at this public address.'} : {}),
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {manageGuestAccess: 'Manage guest access'} : {}),
    },
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {scopeLabel: 'Who can access'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {scopeAdvancedShort: 'More options'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {scope: {
      inherit: 'Library default',
      inheritHint: 'Follows the library’s default access setting.',
      public: 'Anyone with the link',
      publicHint: 'Visible to anyone, including people who aren’t signed in.',
      authenticated: 'Anyone signed in',
      authenticatedHint: 'Limits viewing to people who are signed in.',
      members: 'Library members',
      membersHint: 'Limits viewing to members of this library.',
      restricted: 'Only people invited',
      restrictedHint: 'Limits access to you and the people you invite below.',
    }} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {addLabel: 'Invite people'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {invitePlaceholder: 'Invite by email'} : {}),
    levelLabel: 'Access level',
    levelRead: 'Can view',
    levelWrite: 'Can edit',
    peopleLabel: 'People with access',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {loadingPeople: 'Loading people…'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {noPeople: 'No one invited yet.'} : {}),
    remove: 'Remove {name}',
    // Delivery help (P0-2): the instance invite writes an access row but sends
    // no email, so the owner has to hand over the link and explain the sign-in.
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {deliver: {
      short: 'Invitees aren’t notified — send them the link.',
      hint: 'Invitees aren’t notified automatically. Send them this page’s link — each opens it by signing in with the email you invited them as.',
      copy: 'Copy link to send',
    }} : {}),
    // Inline publish (SHR-3): shown to a manager on an unpublished desktop instead
    // of a dead local-only link, driving the same publish the Settings toggle does.
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {publish: {
      hint: 'This link only works on this device.',
    }} : {}),
    linkHints: {
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {inherit: 'People with library access can open this link.'} : {}),
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {public: 'Anyone with the link can open this page.'} : {}),
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {authenticated: 'Anyone signed in who opens this link can view this page.'} : {}),
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {members: 'Only library members who open this link can view this page.'} : {}),
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {restricted: 'Only the people you invite can open this link.'} : {}),
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {hidden: 'This page stays hidden from navigation and search; people with access can still use this link.'} : {}),
      localOnly: 'This link only works on this device.',
      browserLocal: __OB_SAFE_EXPORT_VIEWER__ ? 'This link only works in this browser — for anyone else it opens their own library, not this page. Publishing happens from the desktop app.' : 'This link only works in this browser. For anyone else it opens their own library, not this page. To share, use the OpenBook desktop app.',
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {publishedAt: 'Links use your published address, {host}.'} : {}),
    },
    copyLink: 'Copy link',
    copied: 'Copied',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {readOnlyDescription: 'Who can access this page. Ask a library admin to change these settings.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {effective: {
      write: 'Library default now: anyone who can reach it can edit.',
      read: 'Library default now: anyone who can reach it can view.',
      off: 'Library default now: only invited people.',
    }} : {}),
    // The effective default once the instance is claimed (SHR-6) — what `inherit`
    // resolves to via the root `defaultVisibility`, not the guest gate above.
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {effectiveDefault: {
      public: 'Right now the library default makes pages set to Library default visible to anyone with the link.',
      authenticated: 'Right now the library default limits pages set to Library default to anyone signed in.',
      members: 'Right now the library default limits pages set to Library default to library members.',
      restricted: 'Right now the library default limits pages set to Library default to you and people invited to them.',
    }} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {effectiveDefaultShort: {
      public: 'anyone with the link',
      authenticated: 'anyone signed in',
      members: 'library members',
      restricted: 'invited people',
    }} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {manageLibrary: 'Library sharing settings'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {manageMembers: 'Manage members'} : {}),
    error: {
      network: 'Couldn’t reach the server. Check your connection and try again.',
      forbidden: 'You don’t have permission to change sharing for this page.',
      notFound: 'This page no longer exists.',
      generic: 'Something went wrong. Please try again.',
    },
  },
  command: {
    title: 'Command palette',
    placeholder: 'Search pages or run a command…',
    noResults: 'No results found.',
    search: 'Search',
    pages: 'Pages',
    rows: 'Database rows',
    notes: 'In your notes',
    noPages: 'No pages yet',
    actions: 'Actions',
    groupFavorites: 'Favorites',
    groupRecent: 'Recent',
    groupCreate: 'Create',
    groupView: 'View',
    groupNavigation: 'Navigation',
    groupApp: 'App',
    favorite: 'Add to favorites',
    unfavorite: 'Remove from favorites',
    createPage: 'New page',
    newDatabase: 'New database',
    insertSample: 'Explore the sample document',
    newFromTemplate: 'New from template',
    importContent: 'Import content',

    askAssistant: 'Ask the assistant',
    openSettings: 'Open settings',
    settingsFor: 'Settings: {name}',
    openTrash: 'Open trash',
    toggleSidebar: 'Toggle sidebar',
    toggleFullWidth: 'Toggle full width',
    themeToLight: 'Switch to light mode',
    themeToDark: 'Switch to dark mode',
    splitView: 'Split view',
    closeSplit: 'Close split view',
    customisePage: 'Customise page',
    reviewSuggestions: 'Review suggestions & comments',
    linkedReferences: 'Linked references',
    pageGraph: 'Page graph',
    versionHistory: 'Version history',
    sharePage: 'Share this page',
    exportAs: 'Export: {name}',
    presentFull: 'Present: full screen',
    presentPresenter: 'Present: presenter view',
    goBack: 'Go back',
    goForward: 'Go forward',
    current: 'Current page',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {searching: string; noResultsFor: string; createNamed: string; groupCommands: string; close: string} : {
      searching: 'Searching…',
      noResultsFor: 'No results for “{query}”',
      createNamed: 'New page “{name}”',
      groupCommands: 'Commands',
      close: 'Close',
    }),
  },
  page: {
    saving: 'Saving…',
    saved: 'Saved',
    saveFailed: 'Couldn’t save',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {changeNotFound: string} : {changeNotFound: 'This change doesn’t fit the page any more. Open the page and ask for it again.'}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {olderText: string; showOlderText: string; olderTextShown: string; olderTextDecline: string; olderTextNotNeeded: string} : {olderText: 'This page has older text that isn’t shown', showOlderText: 'Show older text', olderTextShown: 'The older text is now above the rest', olderTextDecline: 'Not needed', olderTextNotNeeded: 'This page won’t ask again. Version history keeps the older text for 30 days.'}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {saveConflict: string} : {saveConflict: 'Save conflict — keep a copy of your changes before reloading'}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {conflictExport: string; conflictReload: string; conflictDiscard: string; conflictLeave: string} : {conflictExport: 'Export local copy', conflictReload: 'Reload server version', conflictDiscard: 'Reloading or leaving will discard changes that have not been saved. Export a local copy first.', conflictLeave: 'Leave without saving?'}),
    // Editing is absent from the standalone viewer; keep this editor-only copy out.
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {saveTrashed: string} : {saveTrashed: 'Page or containing page is in trash — latest changes are not saved'}),
    // GATE-6 titlebar indicator: this page is live at the published site address.
    publishedAt: __OB_SAFE_EXPORT_VIEWER__ ? 'Published — anyone with the link can open this at {host}' : 'Shared: anyone with the link can open this at {host}',
    actions: 'Page actions',
    delete: 'Move to trash',
    titleLabel: 'Page title',
    changeIcon: 'Change page icon',
    changeIconMenu: 'Change icon…',
    removeIcon: 'Remove icon',
    addCover: 'Add cover',
    coverChoose: 'Choose a cover',
    coverChange: 'Change cover',
    coverReposition: 'Reposition',
    coverReplace: 'Replace…',
    coverDone: 'Save position',
    coverRemove: 'Remove',
    coverDragHint: 'Drag to reposition',
    coverImageUrl: 'Image URL',
    coverApply: 'Apply',
    editorPlaceholder: 'Write something, or press Tab for blocks…',
    export: 'Export',
    exportMarkdown: 'Markdown (.md)',
    exportHtml: 'Interactive HTML',
    exportPdfPaged: 'PDF — paged',
    exportPdfContinuous: 'PDF — continuous',
    exportPdfSlides: 'Slides (PDF)',
    exportHtmlSlides: 'Slides (HTML)',
    exportPlugin: 'Plugin (.zip)',
    exportPluginFailed: 'Can’t export this page as a plugin',
    exportPluginFailedOk: 'OK',
    exportBooksTitle: 'Include your books in this export?',
    exportBooksWarning: 'The file will contain your financial records — accounts, transactions, postings and reconciliations. Anyone who can open the file can read them.',
    exportBooksInclude: 'Include your books (ledger records)',
    exportBooksExcluded: 'Your books will not be included. Ledger blocks will export as placeholders.',
    exportBooksUnavailable: 'Your books can’t be included in this export because you don’t have access to the records. Ledger blocks will export as placeholders.',
    exportBooksConfirm: 'Export',
    exportBooksConfirmInclude: 'Export with books',
    exportBooksCaptureFailed: 'Your books couldn’t be included — the records couldn’t be read completely. The file was exported without them.',
    exportHiddenPagesSkipped: '{count} hidden pages skipped.',
    present: 'Present',
    presentFull: 'Full screen',
    presentPresenter: 'Presenter view',
  },
  home: {
    morning: 'Good morning',
    afternoon: 'Good afternoon',
    evening: 'Good evening',
    customize: 'Customize Home',
    widgetActions: 'Quick actions',
    widgetRecents: 'Jump back in',
    widgetFavorites: 'Favorites',
    widgetEdited: 'Recently edited',
    importContent: 'Bring your content',
    justNow: 'just now',
    welcome: 'Welcome to OpenBook',
    getStarted: 'Get started',
    firstRunHint: __OB_SAFE_EXPORT_VIEWER__ ? 'Create a page and type “/” to add blocks. Press ⌘K (Ctrl+K) anywhere for search and commands.' : 'In a page, type “/” to add blocks. Press {shortcut} anywhere for search and commands.',
    browseTemplates: 'Start from a template',
    trySample: 'Explore the sample document',
    restoreFromTrash: 'Restore from trash',
  },
  flow: {
    title: 'Dataflow',
    open: 'Dataflow view',
    empty: 'Nothing reactive on this page yet',
    emptyHint: 'Add named inputs, live code, charts or status lights — their wiring appears here as a live graph.',
  },
  graph: {
    title: 'Page graph',
    wholeLibrary: 'Whole library',
    mention: 'Mention',
    relation: 'Relation',
    cap: 'Showing the {shown} closest pages of {total} in this neighborhood',
    loading: 'Loading graph…',
    empty: 'No linked pages yet',
    emptyHint: 'Link pages with @-mentions or database relations — the connections appear here.',
  },
  mention: {
    label: 'Link to page',
    create: 'Create subpage “{name}”',
    empty: 'No pages — keep typing to create one.',
  },
  properties: {
    owner: 'Owner',
    setOwner: 'Set owner',
    ownerPlaceholder: 'Type a name…',
    you: 'You',
    clear: 'Clear',
    verification: 'Verification',
    verified: 'Verified',
    verify: 'Verify',
    unverify: 'Remove verification',
    verifiedBy: 'by {name}',
    verifyExpired: 'Verification expired',
    verifyExpiryPrompt: 'Verify · choose an expiry',
    verifyReverify: 'Re-verify · update expiry',
    verifyExpiry30: 'Expires in 30 days',
    verifyExpiry90: 'Expires in 90 days',
    verifyExpiry365: 'Expires in 1 year',
    verifyNoExpiry: 'No expiry',
    verifyExpiresOn: 'Expires {date}',
    verifyExpiredOn: 'Expired {date}',
    backlinks: 'Backlinks',
    backlinkCount: '{count} backlinks',
    backlinkCountOne: '1 backlink',
    noBacklinks: 'No backlinks',
    refresh: 'Refresh',
  },
  links: {
    title: 'Linked references',
    open: 'Linked references',
    noPage: 'Open a page to see what links to it.',
    backlinks: 'Backlinks',
    unlinkedMentions: 'Unlinked mentions',
    loading: 'Loading…',
    noBacklinks: 'No pages link here yet.',
    noMentions: 'No unlinked mentions.',
    mentionsNeedName: 'Name this page to find unlinked mentions.',
    empty: 'Nothing links here yet.',
    emptyHint: 'Mention this page from another with @, or its name will surface here as an unlinked mention.',
  },
  emoji: {
    label: 'Emoji',
    search: 'Search emoji',
    tabEmoji: 'Emoji',
    tabIcons: 'Icons',
    searchEmoji: 'Search emoji…',
    searchIcons: 'Search icons…',
    recent: 'Recent',
    noResults: 'No matches',
    cat: {
      smileys: 'Smileys',
      people: 'People',
      nature: 'Animals & nature',
      food: 'Food & drink',
      activity: 'Activity',
      travel: 'Travel & places',
      objects: 'Objects',
      symbols: 'Symbols',
    },
  },
  confirm: {
    trashTitle: 'Move this page to the trash?',
    trashBody: 'You can restore it later from the trash.',
    trashConfirm: 'Move to trash',
  },
  backup: {
    heading: 'Backup & restore',
    intro: 'Export your whole library to a single file, or restore one — choosing which pages to bring back.',
    export: 'Export backup',
    exporting: 'Exporting…',
    restore: 'Restore backup…',
    exported: 'Exported {count} pages.',
    exportFailed: 'Export failed: {error}',
    readFailed: 'Couldn’t read backup: {error}',
    importHeading: 'Import content',
    importIntro: 'Bring in pages from a Notion export or a Markdown file.',
    importContent: 'Import from Notion or Markdown…',
    folderHeading: 'Export',
    folderIntro: 'Save your library as a folder of readable .html files (one per page). Load a folder back in to restore — it round-trips losslessly.',
    folderExport: 'Export to folder…',
    folderExporting: 'Exporting…',
    folderImport: 'Import from folder…',
    folderExported: 'Exported {count} pages to {location}.',
    folderEmpty: 'No OpenBook pages found in that folder.',
    restored: 'Restored {count} pages{detail}.',
    restoreFailed: 'Restore failed: {error}',
    partialRestoreWarning: 'Warning: {message}.',
    // LGR-15: the outcome of a bundle's ledger history section. A `skipped-*`
    // outcome must be LOUD — pages restoring fine while the books' history did
    // not is the one result an operator must never mistake for success.
    ledgerRestored: 'Ledger history restored — run Export & verify (or GET /api/ledger/verify) to confirm the books.',
    ledgerSkippedExisting: 'Ledger history NOT restored: this library already has a ledger. Restore the bundle into a fresh library to bring its books back.',
    ledgerSkippedCopy: 'Ledger history NOT restored: copying assigns new ids, which would sever the audit trail. Use Overwrite into a fresh library.',
    ledgerSkippedIncomplete: 'Ledger history NOT restored: the restore selection did not include the ledger’s own pages. Select everything and restore again.',
    added: '{count} added',
    overwrittenCount: '{count} overwritten',
    renamedCount: '{count} renamed',
    dialog: {
      title: 'Restore backup',
      summary: '{count} pages. Pick what to restore.',
      summaryDated: '{count} pages · exported {date}. Pick what to restore.',
      selected: '{count} selected',
      all: 'All',
      none: 'None',
      accessDelta: '{publicPages} pages would be made public, {subjectGrants} subject grants, {agentEditRelaxations} agent-edit relaxations.',
      installForeignAccess: 'Install access settings from this backup',
      installForeignAccessHint: 'This backup came from another or unknown instance. Leave off to restore pages restricted, without ACL grants or direct agent edits.',
      overwrite: 'Overwrite existing pages',
      overwriteHint: 'Restore in place by id. Off (default) imports as copies, suffixing names that clash.',
      restoreN: 'Restore {count}',
      confirmTitle: 'Overwrite {count} existing pages?',
      confirmBody: 'Restoring in place will replace the current content of {count} pages. This can’t be undone.',
      confirmBodyNone: 'No existing pages match — these will be added as new pages.',
      confirmOverwrite: 'Overwrite',
    },
    schedule: {
      heading: 'Scheduled backups',
      intro: 'Automatic snapshots on a rolling schedule — kept alongside your manual exports, with older ones pruned for you.',
      webOnly: 'Scheduled backups run in the desktop app or on a connected server. In the browser, use Export above to save a copy.',
      enable: 'Enable scheduled backups',
      enableHint: 'When on, OpenBook writes snapshots to the folder below and keeps a rolling set per interval.',
      cadenceDaily: 'Daily',
      cadenceWeekly: 'Weekly',
      cadenceMonthly: 'Monthly',
      cadenceYearly: 'Yearly',
      keptLast: 'Last {when} · {count} kept',
      never: 'No backup yet',
      lastSkipped: 'Last run skipped {count} item(s)',
      lastError: 'Last error: {error}',
      backupNow: 'Back up now',
      backingUp: 'Backing up…',
      ranNow: 'Backed up — {file}',
      ranNowSkipped: 'Backed up — {file} · skipped {count} item(s)',
      folder: 'Backup folder',
    },
  },
  storage: {
    heading: 'Storage',
    compactHeading: 'Database maintenance',
    intro:
      'Compact the local database to reclaim disk space. Editing leaves behind storage overhead that this rewrites away; the app pauses briefly while it runs.',
    compact: 'Compact database',
    compacting: 'Compacting…',
    confirmTitle: 'Compact the database?',
    confirmBody:
      'This rewrites the local database to reclaim space and may take a moment. The app will pause until it finishes.',
    confirmAction: 'Compact',
    reclaimed: 'Reclaimed {amount} — database is now {size}.',
    alreadyCompact: 'Already compact — nothing to reclaim ({size}).',
    unavailable: 'Compaction isn’t available for this server.',
    remoteUnavailable: 'Compaction runs on the local database only — it’s unavailable while connected to a remote server.',
    failed: 'Compaction failed: {error}',
  },
  library: {
    libraries: 'Libraries',
    icon: 'Icon',
    name: 'Name',
    serverUrl: __OB_SAFE_EXPORT_VIEWER__ ? 'Server URL' : 'Address',
    namePlaceholder: 'Home wiki',
    urlPlaceholder: 'https://my-server.example:4319',
    addButton: 'Add library',
    urlRequired: __OB_SAFE_EXPORT_VIEWER__ ? 'Enter the server URL for this library.' : 'Type the address of the library.',
    removeLibrary: 'Remove {name}',
    thisDevice: 'This device',
    // STAB-9: the LAN-served UI labels the shared library's connection with this
    // instead of "This device" — the guest is on the network, not the host.
    localNetwork: 'Local network',
    manage: 'Manage libraries…',
    // The switcher's connect-to-a-server action (the add-a-library flow is the
    // connect flow — it adds the server and switches this device onto it).
    connectAction: 'Connect to a library…',
    connectTitle: 'Connect to a library',
    connectDescription: __OB_SAFE_EXPORT_VIEWER__ ? 'Enter another OpenBook server’s address. This device connects to it and reloads onto that library.' : 'Type the address of a library.',
    connectButton: 'Connect',
    urlUnsafe: __OB_SAFE_EXPORT_VIEWER__ ? 'Enter an http:// or https:// server URL.' : 'An address starts with http:// or https://.',
    mixedContentBlocked: __OB_SAFE_EXPORT_VIEWER__ ? 'This app is served over https, so it can’t reach a plain http:// address. Use the server’s https:// forwarding address instead.' : 'This app can’t open an address that starts with http://, so it opens in the browser.',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {nameOptional: string; noAnswer: string; cantTell: string; notStored: string; opensInBrowser: string; openInBrowser: string; webAddress: string; removed: string; noAnswerFrom: string; yoursInBrowser: string; nameOnYourDevices: string; nameHere: string; nameForAll: string; nameByOwner: string; nameWhenOpen: string; nameFailed: string} : {
      nameOptional: 'Name (optional)',
      noAnswer: 'No library answers at this address. Check the address, and that OpenBook is open on that computer.',
      cantTell: 'OpenBook can’t tell whether a library answers at this address. You can open it in the browser instead.',
      notStored: 'Your library list couldn’t be saved: this browser or device has no space left. Nothing was changed.',
      opensInBrowser: 'Opens in the browser',
      openInBrowser: 'Open in the browser',
      webAddress: 'You sign in to this library in the browser, so it opens there.',
      removed: '“{name}” removed',
      noAnswerFrom: 'Can’t reach it. That computer may be asleep or offline, or OpenBook isn’t open there.',
      yoursInBrowser: 'Your library · Opens in the browser',
      nameOnYourDevices: 'Only you see this name, on all your devices.',
      nameHere: 'Only you see this name, on this device.',
      nameForAll: 'Everyone who belongs to this library sees this name.',
      nameByOwner: 'Only the owner can change this name.',
      nameWhenOpen: 'Open this library to change its name.',
      nameFailed: 'The name couldn’t be saved. Try again.',
    }),
    fromAccount: 'From your account',
    onThisDevice: 'On this device',
    connectFromAccount: 'Connect',
    accountSyncedHint: 'Synced to your account and available on your other devices.',
    status: {
      connected: 'Connected',
      reachable: 'Reachable',
      unreachable: 'Unreachable',
      checking: 'Checking…',
      unknown: 'Status unknown',
    },
  },
  librarySettings: {
    title: 'Libraries & servers',
    description:
      'Every server this device can open — the one place to set a server. Switch between them from the library menu; add, rename, re-point, or remove them here.',
    yourLibraries: 'Your libraries',
    reconnect: 'Reconnect',
    localFallback: 'Local library',
    active: 'Active',
    thisDeviceHint: 'This device — always available. It can’t be removed or pointed at another server.',
    addTitle: 'Add a library',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {removeTitle: 'Remove {name}?', removeBody: 'This only removes it from this device’s library list. The server and its data are untouched.'} : {}),
  },
  ai: {
    transcription: {
      enable: 'Enable local transcription',
      downloadAvailable: 'Download available components',
      update: 'Update local transcription',
      enabling: 'Setting up local transcription…',
      stageLine: '{stage}: {state}',
      modelReady: 'Downloaded',
      modelStage: 'Whisper model',
      updateAvailable: 'Update available',
      provisioning: 'Preparing runtime…',
      installed: 'Installed',
      pending: 'Not installed',
      unsupported: 'Built-in runtime unavailable on this platform. Set {override} on the server to use an existing runtime.',
      failed: 'Failed: {detail}',
      override: 'Using {override}.',
      overrideMissing: '{override} is set, but its executable is unavailable.',
      setupFailed: 'Could not start local transcription setup: {detail}',
      localInactive: 'Local Whisper is not used with this provider.',
      title: 'Transcription',
      provider: 'Transcription provider',
      local: 'Default (local)',
      cloud: 'Cloud (OpenAI-compatible)',
      privacy: 'Cloud transcription sends meeting audio to the configured endpoint. Only enable it if you trust that service with your recordings.',
      description: 'Recordings use Whisper locally by default, with no cloud key. Whisper base is multilingual (~142 MiB).',
      modelPresent: 'Model downloaded.',
      modelAbsent: 'Not downloaded',
      ready: 'Ready to transcribe.',
      downloading: 'Downloading…',
      downloadingProgress: 'Downloading {progress}%',
    },
    title: 'AI',
    description: 'An optional model powers note search, task breakdown, and writing help. Run it locally — nothing leaves your machine — or connect the Claude API.',
    providerLabel: 'Engine',
    defaultEngine: 'Default engine',
    defaultEngineHint: 'Used everywhere by default. Each provider below has its own settings, and the agent can switch per conversation.',
    provider: {
      off: 'Off',
      offHint: 'No model. Note search still works (keyword ranking).',
      llama: 'Built-in (llama.cpp)',
      llamaHint: 'Runs inside OpenBook on any platform. Download a model below.',
      mlx: 'MLX (Apple Silicon)',
      mlxHint: 'Uses mlx_lm.server for the fastest local inference on Apple Silicon.',
      openai: 'Local server (OpenAI-compatible)',
      openaiHint: 'Ollama, LM Studio, llama-server, or any compatible endpoint.',
      claude: 'Claude (Anthropic API)',
      claudeHint: 'Anthropic’s hosted Claude models. Needs an API key — prompts are sent to Anthropic.',
      mock: 'Mock (test)',
    },
    // Short provider names for the per-provider config section headings (the
    // radio above carries the full label, so these avoid repeating it).
    providerShort: {
      llama: 'Built-in',
      mlx: 'MLX',
      openai: 'Local server',
      claude: 'Claude',
    },
    ready: 'Engine ready · {embeddings}',
    semantic: 'semantic search enabled',
    lexicalOnly: 'keyword search only',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {saveLost: string; saveHeld: string} : {saveLost: 'Couldn’t save your AI settings', saveHeld: 'Will save when you sign in again'}),
    notReady: 'Engine not ready.',
    model: 'Model',
    modelFile: 'Model file (GGUF)',
    modelFileHint: 'A file in the server’s models directory.',
    downloadDefault: 'Download recommended model (~1 GB)',
    downloading: 'Downloading… {progress}%',
    downloadingNoPct: 'Downloading…',
    downloadDone: 'Model downloaded.',
    endpoint: 'Endpoint',
    baseUrl: 'Server URL',
    mlxUrlHint: 'Where mlx_lm.server listens. Started automatically when possible.',
    openaiUrlHint: 'The OpenAI-compatible server’s address.',
    modelName: 'Model',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {changeIn: {app: string; computer: string}} : {changeIn: {app: 'Change this in the OpenBook app on the computer with the library.', computer: 'Change this on the computer with the library.'}}),
    mlxModelHint: 'An MLX model id, e.g. mlx-community/Qwen2.5-1.5B-Instruct-4bit.',
    openaiModelHint: 'The model name your server expects.',
    apiKey: 'API key',
    apiKeyHint: 'An Anthropic API key from console.anthropic.com (starts with “sk-ant-api…”) — not a `claude setup-token`. Stored on the server; never sent back to your browser.',
    apiKeySet: '•••••••• (key set)',
    apiKeySetStatus: 'Key set',
    apiKeyKeepHint: 'Leave blank to keep the current key.',
    apiKeyClear: 'Clear key',
    claudeModelHint: 'A Claude model id, e.g. claude-opus-4-8 or claude-haiku-4-5.',
    search: 'Note search',
    searchHint: 'Notes are indexed for search automatically; rebuild if results look stale.',
    reindex: 'Rebuild index',
    indexing: 'Indexing…',
    indexed: '{pages} pages indexed',
    notIndexed: 'Index builds on first search.',
    assistant: 'Assistant',
    assistantHint: 'Defaults for the library agent. These can be overridden per conversation.',
    effort: 'Effort',
    effortHint: 'How hard the agent works: more effort means more reasoning, more steps, and slower replies.',
    effortLow: 'Low',
    effortMed: 'Medium',
    effortHigh: 'High',
    thinking: 'Show reasoning',
    thinkingHint: 'Surface the model’s thinking as a collapsible block (when it emits any).',
    skills: 'Skills',
    skillsHint: 'Reusable prompt recipes the assistant can follow. Markdown instructions, no code.',
    skillName: 'Name',
    skillNamePlaceholder: 'weekly-review',
    skillDescription: 'Description',
    skillDescriptionPlaceholder: 'What this skill is for',
    skillInstructions: 'Instructions',
    skillInstructionsPlaceholder: 'Steps the assistant should follow…',
    skillAdd: 'Add skill',
    skillSave: 'Save',
    skillCancel: 'Cancel',
    skillDelete: 'Delete',
    skillEmpty: 'No skills yet. Add one to teach the assistant a repeatable recipe.',
    features: 'Features',
    featuresHint: 'Choose how each AI feature shows up in menus. Recommended keeps it up front; Enabled hides it until you search for it; Disabled removes it.',
    featureVisibility: {
      recommended: 'Recommended',
      enabled: 'Enabled',
      disabled: 'Disabled',
    },
    feature: {
      assistant: 'Assistant',
      continue: 'Continue writing',
      tasks: 'Break into tasks',
    },
    mcp: {
      title: 'External tools (MCP)',
      hint: 'Let the assistant use tools from MCP servers you connect. Off by default. External tools see everything the assistant sends them and their results are untrusted — once it uses one, its edits stay behind review.',
      enable: 'Enable external tools',
      enableHint: 'Master switch. With this off, no external server is contacted.',
      empty: 'No external servers yet. Add one to let the assistant use its tools.',
      addServer: 'Add server',
      serverName: 'Name',
      serverNamePlaceholder: 'My tools',
      serverId: 'Id',
      serverIdHint: 'Lowercase letters, digits, hyphens (no underscores). Used to namespace tools as mcp__id__tool.',
      transport: 'Transport',
      transportHttp: 'HTTP (remote endpoint)',
      transportStdio: 'Command (local process)',
      stdioHiddenHint: 'Local-command (stdio) servers are only available on a desktop or single-user instance; this instance accepts HTTP endpoints only.',
      stdioWarn: 'This runs a local program with your server’s privileges. Only add a command you trust.',
      url: 'Endpoint URL',
      urlPlaceholder: 'https://example.com/mcp',
      command: 'Command',
      commandPlaceholder: 'npx',
      args: 'Arguments',
      argsPlaceholder: 'One per line',
      token: 'Auth token',
      tokenHint: 'Sent as a Bearer token (HTTP) or an env var (command). Write-only — leave blank to keep the stored token.',
      tokenSet: 'Token set',
      tokenClear: 'Clear token',
      enableServer: 'Enabled',
      test: 'Test',
      testing: 'Testing…',
      testOk: 'Connected · {count} tool(s): {tools}',
      testFail: 'Could not connect: {error}',
      delete: 'Remove',
      adminOnly: 'Only an instance admin can manage external tools.',
      save: 'Save',
      saveError: 'Could not save: {error}',
    },
  },
  agent: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {stateRunning: string; stateFinished: string; stateApproval: string; rowRunning: string; rowFinished: string; rowApproval: string} : {stateRunning: 'Assistant is working', stateFinished: 'Assistant has replied', stateApproval: 'Assistant needs your approval',
      rowRunning: 'Working', rowFinished: 'Replied', rowApproval: 'Needs approval'}),
    title: 'Assistant',
    hint: 'Ask about your notes — the assistant can search, read, create pages, and build databases in this library.',
    placeholder: 'Ask anything…',
    thinking: 'Working…',
    reset: 'New conversation',
    close: 'Close assistant',
    error: 'Something went wrong: {error}',
    notReady: 'The assistant needs a model — enable one in Settings → AI.',
    openSettings: 'Open AI settings',
    send: 'Send',
    stop: 'Stop',
    inputHint: 'Enter to send · Shift+Enter for a new line',
    suggestion1: 'What pages do I have?',
    suggestion2: 'Find my notes about planning',
    suggestion3: 'Create a page with a plan for today',
    reasoning: 'Reasoning',
    suggestionsTitle: 'Proposed {count} suggestion(s)',
    suggestionsHint: 'The assistant proposed these changes. Open Review to accept or reject each.',
    review: 'Review',
    proposalTitle: 'Proposed changes',
    proposalHint: 'The assistant wants to make these changes. Review and approve.',
    approve: 'Approve',
    reject: 'Discard',
    applied: __OB_SAFE_EXPORT_VIEWER__ ? 'Applied {count} change(s).' : 'Applied {count} changes.',
    appliedPartial: __OB_SAFE_EXPORT_VIEWER__ ? 'Applied {applied} change(s); {failed} could not be applied.' : 'Applied: {applied}. Could not be applied: {failed}.',
    applyFailed: 'Some changes could not be applied.',
    rejected: 'Changes discarded.',
    permissionTitle: 'Apply changes directly?',
    permissionHint: 'The assistant is asking to {summary} for you, skipping the review step.',
    permissionAllow: 'Allow direct edits',
    permissionKeepReview: __OB_SAFE_EXPORT_VIEWER__ ? 'Keep reviewing' : 'Don’t allow',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {stopped: string; permissionScope: string; permissionHintElsewhere: string; permissionNoPage: string; permissionPage: string; pageUnavailable: string} : {
      permissionScope: 'This covers the page’s content only.',
      stopped: 'Stopped. Changes already made are kept. A step in progress may still finish.',
      permissionHintElsewhere: 'The assistant is asking to edit a page for you, skipping the review step.',
      permissionNoPage: 'Nothing was changed. Open the page you want changed, then ask again.',
      permissionPage: 'For “{page}”, not the page you have open.',
      pageUnavailable: 'The page this was about is gone or can’t be edited any more. Nothing was changed.',
    }),
    permissionAllowed: __OB_SAFE_EXPORT_VIEWER__ ? '✓ Direct edits allowed for this conversation.' : '✓ Direct edits allowed on “{page}” until you close the assistant.',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {permissionExternalDeclined: string} : {permissionExternalDeclined: 'External tools not allowed.'}),
    permissionDeclined: 'Kept the review flow.',
    permissionGrantedMsg: 'Yes — you may apply changes directly, without the review step.',
    permissionDeniedMsg: 'No — please keep proposing changes for me to review.',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {changeTitle: string; changesTitle: string; appliedOne: string; changesPartial: string; changesAllow: string; changesAllowed: string; changesDeclined: string; changesAllowedMsg: string; changesDeniedMsg: string; changesUnavailable: string; changesAnswered: string; changesBusy: string; change: {trashRow: string; trashRows: string; trashRowPage: string; trashRowPages: string; trashRowsPage: string; trashRowsPages: string; subpage: string; subpages: string; rowName: string; rowWas: string; lineWas: string; databaseWas: string; optionUnused: string; optionRow: string; optionRows: string; optionUnseen: string; optionRowUnseen: string; optionRowsUnseen: string; showAll: string; fewer: string; addColumn: string; renameColumn: string; columnOptions: string; optionsAfter: string; optionsRemoved: string; renameDatabase: string; createDatabase: string; createPage: string; moveInto: string; moveIntoBefore: string; moveTop: string; moveTopBefore: string; moveBefore: string; moveLast: string}} : {
      changeTitle: 'Make this change?',
      changesTitle: 'Make these {count} changes?',
      appliedOne: 'Applied 1 change.',
      changesPartial: 'Applied: {applied}. Not fully applied: {failed}.',
      changesAllow: 'Allow',
      changesAllowed: '✓ Allowed, for these changes only.',
      changesDeclined: 'Not allowed.',
      changesAllowedMsg: 'Yes, make exactly these changes.',
      changesDeniedMsg: 'No, don’t make these changes.',
      changesUnavailable: 'This request has expired, or something in it is different now. Nothing was changed. Ask again if you still want it.',
      changesAnswered: 'You had already allowed these changes, so they were made. Check the result in your library.',
      changesBusy: 'Your earlier answer is still being handled. Check your library.',
      change: {
        trashRow: 'Move the row {row} in “{database}” to the trash',
        trashRows: 'Move {count} rows in “{database}” to the trash',
        trashRowPage: 'Move the row {row} in “{database}” to the trash, with its subpage',
        trashRowPages: 'Move the row {row} in “{database}” to the trash, with its {pages} subpages',
        trashRowsPage: 'Move {count} rows in “{database}” to the trash, with 1 subpage',
        trashRowsPages: 'Move {count} rows in “{database}” to the trash, with their {pages} subpages',
        subpage: '1 subpage',
        subpages: '{count} subpages',
        rowName: '“{name}”',
        rowWas: '“{name}” (was “{was}”)',
        lineWas: '{name} (was “{was}”)',
        databaseWas: 'The database was called “{was}” before',
        optionUnused: '{option} (not used)',
        optionRow: '{option} (in 1 row)',
        optionRows: '{option} (in {count} rows)',
        optionUnseen: '{option} (in rows you can’t see)',
        optionRowUnseen: '{option} (in 1 row, and in rows you can’t see)',
        optionRowsUnseen: '{option} (in {count} rows, and in rows you can’t see)',
        showAll: 'Show all',
        fewer: 'Show fewer',
        addColumn: 'Add the column “{column}” to “{database}”',
        renameColumn: 'Rename the column “{from}” to “{to}” in “{database}”',
        columnOptions: 'Change the options of “{column}” in “{database}”',
        optionsAfter: 'New options: {options}',
        optionsRemoved: 'Removed: {options}',
        renameDatabase: 'Rename the database “{from}” to “{to}”',
        createDatabase: 'Create the database “{name}”',
        createPage: 'Create the page “{name}”',
        moveInto: 'Move “{page}” into “{parent}”',
        moveIntoBefore: 'Move “{page}” into “{parent}”, before “{before}”',
        moveTop: 'Move “{page}” to the top level',
        moveTopBefore: 'Move “{page}” to the top level, before “{before}”',
        moveBefore: 'Move “{page}” before “{before}”',
        moveLast: 'Move “{page}” after the other pages at its level',
      },
    }),
    permissionExternalTitle: 'Allow external tools?',
    permissionExternalHint: 'The assistant wants to {summary}. This sends your inputs to a third-party server; its results are treated as untrusted and your edits stay behind review.',
    permissionExternalAllow: 'Allow external tools',
    permissionExternalAllowed: __OB_SAFE_EXPORT_VIEWER__ ? '✓ External tools allowed for this conversation.' : '✓ External tools allowed until you close the assistant.',
    permissionExternalGrantedMsg: 'Yes — you may use the connected external tools for this conversation.',
    externalBadge: 'External',
    externalTool: 'External tool',
    interviewTitle: 'A few questions',
    interviewStep: 'Step {current} of {total}',
    interviewBack: 'Back',
    interviewNext: 'Next',
    interviewSubmit: 'Send answers',
    interviewPlaceholder: 'Type your answer…',
    interviewSent: 'Answers sent.',
    interviewAnswersHeader: 'Here are my answers:',
    effortLow: 'Low',
    effortMed: 'Medium',
    effortHigh: 'High',
    thinkingToggle: 'Reasoning',
    provider: 'Provider for this conversation',
    model: 'Model for this conversation',
    modelPlaceholder: 'Default model',
    modelAuto: 'Default',
    modelCustom: 'Custom model',
    modelSettings: 'Conversation model & effort',
    tool: {
      search_notes: 'Searching notes',
      read_page: 'Reading a page',
      list_pages: 'Listing pages',
      create_page: 'Creating a page',
      append_to_page: 'Adding to a page',
      inspect_page_structure: 'Inspecting page structure',
      get_kit_values: 'Reading input values',
      list_db_views: 'Listing database views',
      get_db_row: 'Reading a database row',
      describe_database: 'Inspecting a database',
      update_block: 'Editing a block',
      update_block_props: 'Formatting a block',
      delete_block: 'Deleting a block',
      move_page: 'Rearranging pages',
      request_edit_access: 'Requesting edit access',
      ask_user: 'Asking you',
      set_kit_value: 'Setting an input value',
      set_db_cell: 'Setting a database cell',
      create_database: 'Creating a database',
      update_database: 'Renaming a database',
      create_property: 'Adding a column',
      update_property: 'Editing a column',
      create_row: 'Adding a row',
      update_row: 'Updating a row',
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {delete_row: string} : {delete_row: 'Moving a row to the trash'}),
      add_blocks: 'Adding blocks',
      set_page_appearance: 'Restyling the page',
    },
  },
  link: {
    open: 'Open link',
    copyAddress: 'Copy link address',
    edit: 'Edit link…',
    remove: 'Remove link',
    urlLabel: 'Link URL',
    pageTitle: 'Link to page',
    databaseTitle: 'Link to database',
    pagePlaceholder: 'Search pages…',
    databasePlaceholder: 'Search databases…',
    noPages: 'No pages found',
    noDatabases: 'No databases found',
  },
  meetingBlock: {
    manage: 'Meeting actions',
    retryAll: 'Retry failed transcriptions',
    copyTranscript: 'Copy transcript',
    transcriptCopied: 'Transcript copied',
    transcriptCopyFailed: 'Could not copy transcript',
    deleteTranscript: 'Delete transcript',
    deleteTranscriptTitle: 'Delete transcript?',
    deleteTranscriptBody: 'Removes the transcript text. Audio, summary and notes are kept.',
    deleteTranscriptPending: 'Transcription still in progress may add new text.',

    needsAttention: 'Needs attention',
    discard: 'Discard',
    discardConfirm: 'Discard unsaved meeting audio?',
    discardConfirmBody: 'This audio hasn\'t been saved to the page and can\'t be recovered.',
    recordingSessions: 'Recording sessions',
    elapsed: 'Elapsed recording time',
    goToMeeting: 'Go to meeting',
    tabs: 'Meeting sections',
    exportAudio: 'Export audio',
    exportAudioFailed: 'Audio could not be exported. Check access and try again.',
    summary: 'Summary',
    summaryOffer: 'Your transcript is ready to summarize.',
    generateSummary: 'Generate summary',
    editSummary: 'Edit summary',
    replaceSummaryTitle: 'Regenerate summary?',
    replaceSummaryBody: 'The current summary, including any edits you\'ve made, will be replaced with a new one generated from the transcript.',
    replaceSummaryConfirm: 'Replace summary',
    decisions: 'Decisions',
    actionItems: 'Action items',
    noSummary: 'No summary yet.',
    addSummary: 'Add summary',
    regenerateSummary: 'Regenerate summary',
    cancelSummary: 'Cancel',
    generatingSummary: 'Generating summary…',
    summaryUnavailable: 'Connect an OpenBook server and configure AI in Settings → AI to summarize this meeting.',
    summaryForbidden: 'Summaries require a paid or eligible plan, a signed-in account and page access.',
    summaryFailed: 'Summary generation failed. Your previous summary is unchanged; try again.',
    locked: 'Meeting locked by its section',
    readOnly: 'Read-only meeting',
    elsewhere: 'Recording or processing on another client.',
    incomplete: 'Transcript incomplete',
    addNote: 'Add note',
    label: 'Meeting',
    hint: 'Record audio, transcribe and take notes',
    record: 'Record',
    pause: 'Pause',
    resume: 'Resume',
    stop: 'Stop',
    idle: 'Ready',
    requesting: 'Requesting microphone…',
    recording: 'Recording',
    paused: 'Paused',
    processing: 'Processing',
    done: 'Done',
    player: 'Meeting playback',
    play: 'Play',
    uploadFailedStatus: 'Upload failed',
    failedChunks: '{count} chunks not transcribed',
    pausePlayback: 'Pause playback',
    seekSegment: 'Seek to {time}',
    seek: 'Playback position',
    playbackFailed: 'Audio could not be played. Try again.',
    playback: 'Play audio chunk starting at {time}',
    saveAudio: 'Save audio copy',
    transcript: 'Transcript',
    notes: 'Notes',
    noAI: 'Transcription requires a connected OpenBook server. Recording and notes are still available.',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {notAllowed: string} : {notAllowed: 'You can’t transcribe in this library. Recording and notes still work.'}),
    noStore: 'Connect an asset store and open a saved page to record.',
    unsupported: 'This browser does not support microphone recording.',
    permission: 'Microphone access failed. Allow microphone access in browser settings, then try again.',
    captureFailed: 'Recording stopped unexpectedly. Captured audio is being saved.',
    unconfigured: 'Go to Settings → AI, choose a transcription provider (or "Enable local transcription"), then retry.',
    forbidden: 'Transcription requires a paid or eligible plan, a signed-in account and page access.',
    missing: 'Audio asset or page was not found. Check access and retry.',
    transcriptionFailed: 'Transcription failed. Your audio is saved; retry when the service is available.',
    uploading: 'Saving audio…',
    uploadFailed: 'Audio upload failed. Keep this page open, retry or save an audio copy.',
    retryUpload: 'Retry upload',
    transcribing: 'Transcribing…',
    untranscribed: 'Not transcribed',
    transcribed: 'Transcribed',
    retryTranscription: 'Retry transcription',
  },
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {signInHere: Record<'question' | 'trust' | 'unencrypted' | 'signIn' | 'notNow' | 'menu' | 'detail' | 'title' | 'text' | 'keyTitle' | 'keyText' | 'openSettings', string>} : {signInHere: {
    question: 'Sign in to this library as {name}?',
    trust: 'Only do this if you trust whoever runs it. While you’re signed in here, they could use your sign-in at your other libraries.',
    unencrypted: 'This address isn’t encrypted, so others on the network could read your sign-in too.',
    signIn: 'Sign in',
    notNow: 'Not now',
    menu: 'Sign in to this library…',
    detail: 'Not signed in here',
    title: 'You’re not signed in here',
    text: 'You see what this library shows without a sign-in. Sign in to see your own pages.',
    keyTitle: 'This library needs its access token',
    keyText: 'Ask whoever runs it for the token, and enter it in the settings of this library. You can sign in after that.',
    openSettings: 'Open settings',
  }}),
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {signInWait: {title: string; text: string; outTitle: string; outText: string}} : {signInWait: {
    title: 'Waiting for your sign-in',
    text: 'Your page opens when it arrives.',
    outTitle: 'You’re signed out',
    outText: 'Sign in again to open your page.',
  }}),
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {rights: {library: string; page: string; refused: string; refusedRows: string; otherEnd: string; otherEnds: string; linkFailed: string; noVersions: string; signInToComment: string; ownerInstalls: string; trashEmpty: string; noPages: string}} : {rights: {
    library: 'You can’t add or remove pages in this library.',
    page: 'You can only read this page.',
    refused: 'You don’t have permission to do this here.',
    refusedRows: 'You don’t have permission to do this for {count} of the {total} rows.',
    otherEnd: 'The link wasn’t saved: you can only view the row at the other end.',
    otherEnds: 'The link wasn’t saved: you can only view {count} of the rows at the other end.',
    linkFailed: 'The link wasn’t saved.',
    noVersions: 'No earlier versions.',
    signInToComment: 'Sign in to comment',
    ownerInstalls: 'Only the owner can install extensions.',
    trashEmpty: 'Pages you move to the trash appear here.',
    noPages: 'There are no pages here that you can open.',
  }}),
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {unsaved: {row: string; rows: string; count: string; tryAgain: string; retry: string; keepOld: string; discardRow: string; refused: string; cell: string; otherAccount: string; byAccount: string; shortOther: string; othersNames: string; shortBy: string; recording: string; discard: string; discardTitleBy: string; discardTitle: string; discardBody: string; discardClose: string; discardNewPage: string; discardChanges: string; coverTitle: string; coverTitleBy: string; coverText: string; changes: string; discardConfirm: string; newPage: string; newPageText: string; showNewPage: string; icon: string; page: string; pages: string; aPage: string; others: string; change: string; copy: string; copyText: string; copyMake: string; csv: string}} : {unsaved: {
    newPage: 'A new page couldn’t be saved',
    newPageText: 'This page couldn’t be saved. What you wrote is still here.',
    showNewPage: 'Show',
    icon: 'The icon couldn’t be saved',
    page: '“{name}” isn’t saved yet',
    pages: '{count} pages aren’t saved yet',
    aPage: 'A page isn’t saved yet',
    others: 'Changes from another account aren’t saved yet',
    change: 'A change to “{name}” couldn’t be saved',
    copy: 'Some of your text couldn’t be saved',
    copyText: '“{name}” can’t take this any more. What you wrote is still here.',
    copyMake: 'Save as a new page',
    csv: 'Not everything in “{name}” was imported',
    row: '“{name}” wasn’t saved',
    rows: '{count} names weren’t saved',
    count: '{count} names not saved',
    tryAgain: 'Try again',
    retry: 'Not saved. Try again',
    keepOld: 'Keep “{name}”',
    discardRow: 'Discard “{name}”',
    refused: 'Not saved: you can only view this page. Copy your text, or export a copy to keep it',
    cell: 'Not saved. You can only view this.',
    otherAccount: 'Not saved: these changes are from another account and can only be saved with that one',
    byAccount: 'Not saved: these changes are from {name} and can only be saved with that account',
    shortOther: 'Not saved: changes from another account',
    othersNames: 'Names typed with another account aren’t saved. Sign in with that account to save them.',
    shortBy: 'Not saved: changes from {name}',
    recording: 'Not saved: a recording from another account',
    discard: 'Discard and open the saved page',
    discardTitleBy: 'Discard the changes from {name}?',
    discardTitle: 'Discard these changes?',
    discardBody: 'The unsaved changes are deleted. The page opens as it was last saved. This can’t be undone.',
    discardClose: 'The unsaved changes are deleted and the page closes. This can’t be undone.',
    discardNewPage: 'The unsaved changes are deleted. The page goes to the Trash, unless there is something else in it.',
    discardChanges: 'Discard changes',
    coverTitle: 'Unsaved changes from another account',
    coverTitleBy: 'Unsaved changes from {name}',
    coverText: 'To save them and open the page, use that account.',
    changes: 'Unsaved changes',
    discardConfirm: 'Discard',
  }}),
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {otherAddress: {title: string; stays: string; appsTitle: string; apps: {mac: string; computer: string}}} : {otherAddress: {
    title: 'This library isn’t accepting your sign-in',
    stays: 'It only accepts sign-ins for a different web address, and that can only be changed on the computer that holds the library.',
    appsTitle: 'This address is only for apps',
    apps: {mac: 'If it belongs to this Mac, choose this Mac’s library in the library menu.', computer: 'If it belongs to this computer, choose this computer’s library in the library menu.'},
  }}),
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {sharePage: Record<'failed' | 'unowned' | 'unowned_write' | 'unowned_read' | 'unowned_off' | 'opensSet' | 'opensChanged' | 'changed' | 'noOwner' | 'isPublicUnread' | 'isMembersNamed' | 'isNamed' | 'stopUnknown' | 'stillShared' | 'lost' | 'opensEvery' | 'opensLinks' | 'opensAccountPages' | 'cantCheck' | 'title' | 'loading' | 'isPublic' | 'isPublicUsual' | 'isPublicNotYet' | 'isAccounts' | 'isMembers' | 'isMembersOne' | 'isMembersMany' | 'isPeopleOne' | 'isPeopleMany' | 'isNobody' | 'isManagers' | 'who' | 'onlyAdded' | 'onlyAddedHint' | 'onlyAddedAdmins' | 'members' | 'onePerson' | 'manyPeople' | 'noMembers' | 'accounts' | 'accountsHint' | 'link' | 'linkHint' | 'linkComment' | 'usual' | 'visitorsOff' | 'visitorsOffAt' | 'changeThere' | 'add' | 'email' | 'noEmail' | 'sendIt' | 'sendLink' | 'waiting' | 'levelOf' | 'viewOrEdit' | 'allPeople' | 'fewerPeople' | 'changeTo' | 'change' | 'signInTurnOn' | 'signingIn' | 'address' | 'stop' | 'stopTitle' | 'ends' | 'endsLink' | 'endsLinkNote' | 'endsScopeNote' | 'endsAbove' | 'endsUnder' | 'underOne' | 'underMany' | 'andOne' | 'andMore' | 'afterNobody' | 'afterMembers' | 'afterMembersUsual' | 'afterAccounts' | 'afterAnyone' | 'stayOne' | 'stayMany' | 'formLinks' | 'formStops' | 'notYou' | 'stopped' | 'stoppedPeople' | 'stoppedFollows' | 'stoppedOpen' | 'losesOne' | 'losesMany' | 'goneAll' | 'goneSome' | 'noAddress' | 'links' | 'opensVisitors' | 'opensAccounts' | 'notNow' | 'turnOn', string> & {needsAddress: Record<'mac' | 'computer', string>}} : {sharePage: {
    failed: 'OpenBook couldn’t load who can open this page.',
    unowned: 'These choices start to count once this library has an owner.',
    unowned_write: 'Until then, anyone who can reach the library can read and change every page.',
    unowned_read: 'Until then, anyone who can reach the library can read every page.',
    unowned_off: 'Until then, people have to sign in to open the library.',
    opensSet: 'Pages set to anyone with the link, or to anyone signed in, then open for those people.',
    opensChanged: 'What opens has changed in the meantime. Check it, then choose again.',
    title: 'Share “{page}”',
    loading: 'Loading…',
    isPublic: 'Anyone with the link can read it. No sign-in needed.',
    isPublicUsual: 'Anyone with the link can open it, as is usual for this library.',
    isPublicNotYet: 'It’s set to anyone with the link, but people who aren’t signed in can’t open it yet.',
    isAccounts: 'Anyone signed in can open it.',
    isMembers: 'Only members of this library can open it.',
    isMembersOne: 'Shared with 1 person, and members of this library.',
    isMembersMany: 'Shared with {n} people, and members of this library.',
    isPeopleOne: 'Shared with 1 person.',
    isPeopleMany: 'Shared with {n} people.',
    isNobody: 'Only you can open it.',
    isManagers: 'Only the owner and admins can open it.',
    who: 'Who can open this page?',
    onlyAdded: 'Only people I add',
    onlyAddedHint: 'Nobody else, not even members',
    onlyAddedAdmins: 'Nobody else, except admins',
    members: 'Members of this library',
    onePerson: '1 person',
    manyPeople: '{n} people',
    noMembers: 'There are no members yet.',
    accounts: 'Anyone signed in',
    accountsHint: 'Everyone with an OpenBook account. Once you choose something else, you can’t choose this again.',
    link: 'Anyone with the link',
    linkHint: 'No sign-in needed. They can read, not change.',
    linkComment: 'No sign-in needed. They can read and comment, not change.',
    usual: 'usual for this library',
    visitorsOff: 'This library is closed to people who aren’t signed in.',
    visitorsOffAt: 'At {host}, everyone has to sign in.',
    changeThere: 'Change this in Settings',
    add: 'Add people',
    email: 'Email address',
    noEmail: 'OpenBook doesn’t send email.',
    sendIt: 'Send {who} the link. They sign in with that address to open the page.',
    sendLink: 'Send {who} the link.',
    waiting: 'Hasn’t signed in yet',
    levelOf: 'What {name} can do',
    viewOrEdit: 'Can view or edit',
    allPeople: 'Show everyone',
    fewerPeople: 'Show fewer',
    address: 'Address of this page',
    stop: 'Stop sharing',
    stopTitle: 'Stop sharing “{page}”?',
    ends: 'This ends:',
    endsLink: 'The link for anyone',
    endsLinkNote: 'People who aren’t signed in can’t open the page any more.',
    endsScopeNote: 'They can’t open the page any more.',
    endsAbove: 'People added to pages above',
    endsUnder: 'They are no longer shared from here.',
    underOne: '1 page under it',
    underMany: '{n} pages under it',
    andOne: '1 more person',
    andMore: '{n} more people',
    afterNobody: 'After that, only the owner and admins can open it.',
    afterMembers: 'Members of this library can still open it.',
    afterMembersUsual: 'Members of this library can still open it, because that is usual for this library.',
    afterAccounts: 'Anyone signed in can still open it, because that is usual for this library.',
    afterAnyone: 'Anyone with the link can still open this page, because pages in this library are usually open to everyone. To close this page, choose “Only people I add”.',
    stayOne: '1 page under it is shared on its own, and stays so.',
    stayMany: '{n} pages under it are shared on their own, and stay so.',
    formLinks: 'Links to forms keep working. You can turn them off in the database.',
    formStops: 'Forms in this page stop for people who aren’t signed in.',
    notYou: 'You won’t be able to open it yourself any more.',
    stopped: 'Sharing has stopped.',
    stoppedPeople: 'The people you added have been removed.',
    stoppedFollows: 'This page now follows the library.',
    stoppedOpen: 'Anyone with the link can still open this page, because pages in this library are usually open to everyone.',
    losesOne: 'On 1 page under it, some people lose access.',
    losesMany: 'On {n} pages under it, some people lose access.',
    goneAll: 'Choosing the old setting again doesn’t bring their access back.',
    goneSome: 'On {n} of them, choosing the old setting again doesn’t bring their access back.',
    changeTo: 'Change to “{choice}”?',
    change: 'Change access',
    noAddress: 'This library has no web address yet.',
    links: 'This links the library to your OpenBook account. It stays linked when you turn the address off.',
    opensVisitors: 'Pages without a setting of their own then open without signing in, because of an older setting. You can change that in Settings → Access first.',
    opensAccounts: 'Anyone signed in can then open every page without a setting of its own, because of an older setting. You can change that in Settings → Access first.',
    notNow: 'Not now',
    turnOn: 'Turn on web address',
    changed: 'Someone changed who can open this page in the meantime, so nothing was saved. Check it, then choose again.',
    noOwner: 'This library has no owner yet.',
    isPublicUnread: 'It’s set to anyone with the link. OpenBook can’t tell right now whether the web address lets them in.',
    isMembersNamed: 'Members of this library and the people added to it can open it.',
    isNamed: 'Only the people it’s shared with and the people who manage this library can open it.',
    stopUnknown: 'OpenBook couldn’t check whether sharing has stopped. Open Share again to see.',
    stillShared: 'The page is still shared.',
    lost: 'You can’t open this page any more.',
    opensEvery: 'Pages in this library are usually open to everyone. With a web address, anyone can open {pages} without signing in.',
    opensLinks: 'With a web address, anyone with the link can open the {pages} shared by link without signing in.',
    opensAccountPages: 'With a web address, anyone with an OpenBook account can open {pages}.',
    cantCheck: 'OpenBook couldn’t check who can open this library, so the web address can’t be turned on now.',
    signInTurnOn: 'Sign in and turn on web address',
    signingIn: 'Finish signing in. The web address then turns on by itself.',
    needsAddress: {mac: 'To share a page, the library needs a web address. Other people open pages there while this Mac is on.', computer: 'To share a page, the library needs a web address. Other people open pages there while this computer is on.'},
  }}),
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {sharePages: Record<'label' | 'withOne' | 'withMany' | 'withLater' | 'only' | 'still' | 'end' | 'thenLibrary' | 'anywayLibrary' | 'thenPage' | 'thenAbove' | 'anywayPage' | 'anywayAbove' | 'endsPeople' | 'stillClosed' | 'later' | 'included' | 'includedMore' | 'leftOut' | 'leftOutMore' | 'showAll' | 'showLess' | 'includedTitle' | 'leftOutTitle' | 'whyRestricted' | 'whyApart' | 'whyOwn' | 'underOne' | 'underMany' | 'cannot' | 'ask' | 'include' | 'grantUnder' | 'grantUnderRead' | 'grantUnderMany' | 'from' | 'fromAbove' | 'same' | 'sameAbove' | 'apart' | 'join' | 'joinUnder' | 'separate' | 'separatesOne' | 'separatesMany' | 'staysSeparateOne' | 'staysSeparateMany' | 'keepSettingOne' | 'keepSettingMany' | 'bothOneOne' | 'bothOneMany' | 'bothManyOne' | 'bothManyMany' | 'atLeast' | 'lose' | 'comma' | 'rowAlso' | 'rowAlsoMore' | 'rowAlsoOne' | 'rowAlsoMany', string>} : {sharePages: {
    label: 'What to share',
    withOne: 'With the page under it',
    withMany: 'With the {n} pages under it',
    withLater: 'With pages under it',
    only: 'This page only',
    still: 'The pages under it are still shared with: {setting}.',
    end: 'Stop sharing them',
    thenLibrary: 'After that, the library’s default applies to them.',
    anywayLibrary: 'They are open through the library’s default anyway.',
    thenPage: 'After that, they are shared like “{page}”.',
    thenAbove: 'After that, they are shared like the page above.',
    anywayPage: 'They are open through “{page}” anyway.',
    anywayAbove: 'They are open through the page above anyway.',
    endsPeople: 'People added here then no longer get them through this page.',
    stillClosed: 'The pages under it are still open only to people who were invited.',
    later: 'Pages added under it later are included too.',
    included: 'Includes {names}.',
    includedMore: 'Includes {names} and {n} more.',
    leftOut: 'Not included: {names}.',
    leftOutMore: 'Not included: {names} and {n} more.',
    showAll: 'Show all',
    showLess: 'Show fewer',
    includedTitle: 'Included',
    leftOutTitle: 'Not included',
    whyRestricted: 'Only people added there',
    whyApart: 'Kept separate',
    whyOwn: 'Keeps its own setting',
    underOne: 'with the page under it',
    underMany: 'with the {n} pages under it',
    cannot: 'You can’t change every page under this one, so you can share only this page.',
    ask: 'Everyone this page is shared with can then open these pages too.',
    include: 'Include them',
    grantUnder: 'and pages under it',
    grantUnderRead: 'can view pages under it',
    grantUnderMany: 'and pages under them',
    from: 'From “{page}”',
    fromAbove: 'From a page above',
    same: 'Same as “{page}”',
    sameAbove: 'Same as the page above',
    apart: 'Kept separate from the pages above it. They are shared with: {who}.',
    join: 'Share with them too',
    joinUnder: 'If you share with them too, the pages under this one are included.',
    separate: 'Keep this page separate',
    separatesOne: '{n} page under it will be kept separate.',
    separatesMany: '{n} pages under it will be kept separate.',
    staysSeparateOne: '{n} page under it stays shared as it is now and is kept separate from this page.',
    staysSeparateMany: '{n} pages under it stay shared as they are now and are kept separate from this page.',
    keepSettingOne: '{n} page under it will keep its current setting.',
    keepSettingMany: '{n} pages under it will keep their current setting.',
    bothOneOne: '{n} page under it will be kept separate, and {m} will keep its current setting.',
    bothOneMany: '{n} page under it will be kept separate, and {m} will keep their current setting.',
    bothManyOne: '{n} pages under it will be kept separate, and {m} will keep its current setting.',
    bothManyMany: '{n} pages under it will be kept separate, and {m} will keep their current setting.',
    atLeast: 'At least {n}',
    lose: 'You will no longer be able to open {n} of the pages under it.',
    comma: ', ',
    rowAlso: 'Make this row visible to everyone who can see its database, including {names}.',
    rowAlsoMore: 'Make this row visible to everyone who can see its database, including {names} and {n} more.',
    rowAlsoOne: 'Make this row visible to everyone who can see its database, including 1 person the pages above it are shared with.',
    rowAlsoMany: 'Make this row visible to everyone who can see its database, including {n} people the pages above it are shared with.',
  }}),
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {moveAccess: Record<'title' | 'titleTop' | 'public' | 'authenticated' | 'members' | 'onePerson' | 'people' | 'onePersonHidden' | 'peopleHidden' | 'inAll' | 'closes' | 'closesToo' | 'if' | 'ifShared' | 'cannot' | 'go' | 'keep' | 'move', string>} : {moveAccess: {
    if: 'If you share “{page}” there:',
    ifShared: '“{to}” is shared. If you share “{page}” there too:',
    closesToo: 'Either way, people who can open it only because of where it is now lose access.',
    title: 'Move “{page}” into “{to}”?',
    titleTop: 'Move “{page}” to the top level?',
    public: 'Anyone with the link can open it there.',
    authenticated: 'Anyone signed in can open it there.',
    members: 'Every member of this library can open it there.',
    onePerson: '1 person gets access there: {names}.',
    people: '{n} people get access there: {names}.',
    onePersonHidden: '1 person that place is shared with gets access.',
    peopleHidden: '{n} people that place is shared with get access.',
    inAll: 'That opens {n} pages and database rows in all.',
    closes: 'People who can open it only because of where it is now lose access.',
    cannot: 'You can’t share it there, because you can’t change every page under it.',
    go: 'Move and share',
    keep: 'Move without sharing',
    move: 'Move',
  }}),
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {networkView: {bar: string; notSaved: string; mark: string; unsaved: string; noPages: string; form: string; comment: string; everyPage: string; everyPageButOne: string; everyPageBut: string; oneRow: string; rows: string; withRows: string; willOpen: string; opens: string; viewOnly: string; nothing: string; linkPages: string}} : {networkView: {
    bar: 'View only on this network. To edit or comment, ask the owner for the web address.',
    notSaved: 'Not saved. On this network the library can only be viewed.',
    mark: 'Not saved',
    unsaved: 'Not saved: the library is view only here. Export a copy to keep your changes',
    noPages: 'Nothing to view yet. No page is open to anyone with the link.',
    form: 'This form can only be sent from the library’s web address.',
    comment: 'Comments can only be added from the library’s web address.',
    everyPage: 'every page',
    everyPageButOne: 'every page except 1',
    everyPageBut: 'every page except {n}',
    oneRow: '1 database row',
    rows: '{n} database rows',
    withRows: '{pages} and {rows}',
    willOpen: 'Anyone on this network will be able to open {pages}, without signing in.',
    opens: 'Anyone on this network can open {pages}, without signing in.',
    viewOnly: 'On this network they can only read.',
    nothing: 'Nothing opens yet: no page is open to anyone with the link.',
    linkPages: 'the pages that anyone with the link can open',
  }}),
  formBlock: {
    label: 'Form',
    databaseReference: {
      chooseDatabase: 'Choose a database',
      chooseForm: 'Choose a form',
      searchDatabases: 'Search databases…',
      noDatabases: 'No databases yet — create one first.',
      noMatchingDatabases: 'No matching databases.',
      loadingForms: 'Loading forms…',
      loadingForm: 'Loading form…',
      databaseUnavailable: 'This database is unavailable.',
      noForms: 'This database has no form views. Open the database to create one.',
      openDatabase: 'Open database',
      back: '← Back',
      unconfigured: 'No form selected.',
      missing: 'This form no longer exists.',
      openForm: 'Open form',
    },
    untitledField: 'Untitled field',
    required: 'required',
    noFields: 'No fields yet.',
    openBuilder: 'Open builder',
    submit: 'Submit',
    pending: 'Submitting…',
    success: 'Thanks — your response has been recorded.',
    closed: 'This form is closed.',
    unavailable: 'This form is unavailable.',
    tooLarge: 'This response is too large to submit.',
    networkError: 'The form could not be submitted. Check your connection and try again.',
    retry: 'Retry',
    uploadingFiles: 'Uploading files…',
    filesReady: 'Selected files are ready.',
    fileTooLarge: 'Each file must be 5 MiB or smaller.',
    tooManyFiles: 'Attach no more than 5 files per submission.',
    storageFull: 'File storage is full. Remove a file or contact the form owner.',
    uploadRateLimited: 'Too many upload attempts. Wait a minute and try again.',
    uploadFailed: 'A file could not be uploaded. Try again.',
    errors: {
      required: 'This field is required.',
      type: 'Enter a valid value.',
      min: 'The value is below the minimum.',
      max: 'The value is above the maximum.',
      minLength: 'The response is too short.',
      maxLength: 'The response is too long.',
      pattern: 'The value does not match the required format.',
      option: 'Choose one of the available options.',
      unknownField: 'This field is not accepted.',
      tooLarge: 'This field is too large.',
      dateFormat: 'Enter a valid date.',
      emailFormat: 'Enter a valid email address.',
      urlFormat: 'Enter a valid HTTP or HTTPS URL.',
      phoneFormat: 'Enter a valid phone number.',
    },
    liveLink: 'Fill this form on the live site',
    formId: 'Form ID',
    destination: 'Submission database',
    noDatabase: 'No database bound',
    database: 'Database',
    databaseUnavailable: 'Database unavailable',
    databaseId: 'Database {id}',
    loadingDatabase: 'Loading database…',
    databaseSummary: '{name} · {count} rows',
    builder: {
      palette: 'Field palette',
      paletteHint: 'Drag a field into the canvas, or click to append it.',
      canvas: 'Form fields',
      emptyCanvas: 'Drop fields here or choose one from the palette.',
      addField: 'Add {kind}',
      dragField: 'Drag {label}',
      fieldActions: 'Actions for {label}',
      fieldSettings: 'Settings for {label}',
      moveUp: 'Move up',
      moveDown: 'Move down',
      removeField: 'Remove field',
      keyboardHint: 'Alt or Command + arrow keys moves a focused field.',
      label: 'Label',
      labelForField: 'Label for {label}',
      placeholder: 'Placeholder',
      required: 'Required',
      validation: 'Validation',
      minimum: 'Minimum',
      maximum: 'Maximum',
      minimumLength: 'Minimum length',
      maximumLength: 'Maximum length',
      pattern: 'Pattern',
      patternHint: 'JavaScript regular expression, screened by the form validator.',
      patternInvalid: 'Enter a valid regular expression.',
      patternUnsafe: 'This pattern is too complex to run safely.',
      patternTooLong: 'Patterns can be at most {count} characters.',
      advanced: 'Advanced',
      honeypot: 'Honeypot field',
      honeypotHint: 'Hidden from people; filled values are treated as bot submissions.',
      options: 'Options',
      optionsHint: 'Each choice has a reader-facing label and a stable stored ID.',
      optionLabel: 'Option label',
      optionId: 'Option ID',
      addOption: 'Add option',
      removeOption: 'Remove option {count}',
      databaseColumn: 'Database column',
      unboundColumn: 'Do not store this field',
      autoCreateColumn: 'Auto-create a compatible column',
      autoCreateProposal: 'Will create “{name}” ({type}) when database changes are saved.',
      noCompatibleColumns: 'No compatible columns yet.',
      saveColumns: 'Save database changes',
      savingColumns: 'Saving database changes…',
      columnsSaved: 'Database columns saved.',
      columnsSaveFailed: 'Could not save database columns. Try again.',
      fieldKind: {
        text: 'Short text',
        longtext: 'Long text',
        number: 'Number',
        select: 'Select',
        multiselect: 'Multi-select',
        checkbox: 'Checkbox',
        date: 'Date',
        email: 'Email',
        phone: 'Phone',
        url: 'URL',
        rating: 'Rating',
        files: 'Files',
      },
    },
    settings: {
      submitLabel: 'Submit button label',
      confirmation: 'After submission',
      confirmationMessage: 'Show a confirmation message',
      confirmationRedirect: 'Redirect to a URL',
      message: 'Confirmation message',
      redirectUrl: 'Redirect URL',
      enabled: 'Accept submissions',
      enabledHint: 'Turn off to keep the form visible without accepting new responses.',
      databasePicker: 'Submission database',
      chooseDatabase: 'Choose a database',
      createDatabase: 'Create a new database',
      responsesDatabaseName: 'Form responses',
      creatingDatabase: 'Creating database…',
      databaseCreateFailed: 'Could not create a database. Try again.',
      noDatabases: 'This page has no database yet — create one to store responses.',
      unavailableDatabase: 'Database {id} (unavailable)',
      submissionKey: 'Submission key',
      regenerateKey: 'Regenerate key',
      regenerateTitle: 'Regenerate the submission key?',
      regenerateWarning: 'Regenerating makes the current public link and existing embeds stop accepting submissions immediately. This cannot be undone.',
      regenerateConfirm: 'Regenerate key',
    },
  },
  slash: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {noMatches: string} : {noMatches: 'No matches'}),
    group: {
      pages: 'Pages',
      basic: 'Basic blocks',
      interactive: 'Interactive blocks',
      extensions: 'Extensions',
      ai: 'AI',
    },
    newpage: {label: 'New page', hint: 'Create a nested page and link it here'},
    newdatabase: {label: 'New database', hint: 'Create a nested database and link it here'},
    linkpage: {label: 'Link to page', hint: 'Insert a link to an existing page'},
    linkdatabase: {label: 'Link to database', hint: 'Insert a link to an existing database'},
    text: {label: 'Text', hint: 'Plain paragraph'},
    h1: {label: 'Heading 1', hint: 'Large section heading'},
    h2: {label: 'Heading 2', hint: 'Medium section heading'},
    h3: {label: 'Heading 3', hint: 'Small section heading'},
    bullet: {label: 'Bulleted list', hint: 'Simple list'},
    number: {label: 'Numbered list', hint: 'Ordered list'},
    todo: {label: 'To-do', hint: 'Checkbox item'},
    togglelist: {label: 'Toggle list', hint: 'Show or hide nested blocks'},
    quote: {label: 'Quote', hint: 'Pull quote'},
    callout: {label: 'Callout', hint: 'Highlighted note'},
    code: {label: 'Code', hint: 'Monospaced block'},
    chart: {label: 'Chart', hint: 'Line, bar, pie, KPI & more — live over inputs and databases'},
    livecode: {label: 'Live code', hint: 'Computes over inputs; name the output to chain'},
    htmlartifact: {label: 'HTML artifact', hint: 'Upload a .html file — runs interactive, sandboxed'},
    divider: {label: 'Divider', hint: 'Horizontal rule'},
    table: {label: 'Table', hint: '3 × 3 to start'},
    cols2: {label: '2 columns', hint: 'Side-by-side layout'},
    cols3: {label: '3 columns', hint: 'Three-across layout'},
    cols4: {label: '4 columns', hint: 'Four-across layout'},
    'ai-continue': {label: 'Continue writing', hint: 'AI continues from here'},
    'ai-tasks': {label: 'Break into tasks', hint: 'AI drafts to-dos for this'},
    custom: {
      meeting: {'label': 'Meeting', 'hint': 'Record audio, transcribe and take notes'},
      slider: {label: 'Slider', hint: 'A named live input'},
      formula: {label: 'Formula', hint: 'Live code over inputs'},
      number: {label: 'Number stepper', hint: 'A named number with − / + buttons'},
      textfield: {label: 'Text field', hint: 'A named text input'},
      radio: {label: 'Radio group', hint: 'Pick one of several options'},
      checklist: {label: 'Choice checklist', hint: 'Pick any of several options'},
      dropdown: {label: 'Dropdown', hint: 'Pick one option from a select'},
      toggle: {label: 'Toggle switch', hint: 'A named on/off switch'},
      location: {label: 'Location', hint: 'A place with coordinates'},
      actionbutton: {label: 'Button', hint: 'Set, step, or toggle an input — or open a link'},
      statuslight: {label: 'Status light', hint: 'Green / amber / red from a live value'},
      tooltipcard: {label: 'Tooltip', hint: 'A term that explains itself on hover'},
      linkcard: {label: 'Link card', hint: 'A titled card that opens a URL'},
      dbform: {label: 'Database form', hint: 'Embed a form view from an existing database'},
      form: {label: 'Form', hint: 'Build a standalone form on this page'},
    },
  },
  extensions: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {onlyHere: string} : {onlyHere: 'Extensions run only in the library on this computer.'}),
    description: 'Extend OpenBook with plugins: custom blocks, commands, and integrations, installed from a zip of TypeScript source.',
    install: 'Install from .zip…',
    installing: 'Installing…',
    installHint: 'A zip with openbook.json and TypeScript sources.',
    empty: 'No extensions installed',
    emptyHint: 'Install one from a zip — it can add blocks to the editor, commands to the palette, and integrations.',
    verified: 'Verified',
    verifiedBy: 'Signed and verified by {registry}',
    unverified: 'Unverified',
    unverifiedHint: 'Not signed by a registry you trust. It runs with the same access as your own live code.',
    loadError: 'Failed to load: {error}',
    enable: 'Enable {name}',
    remove: 'Remove {name}',
    trustNote: 'Extensions run with the same access as your documents’ live code. A “Verified” badge means a registry you trust signed this exact content — provenance, not a sandbox.',
    registries: 'Trusted registries',
    registriesHint: 'Extensions signed by any of these keys show as Verified.',
    builtIn: 'Built-in',
    registryName: 'Registry name',
    registryKey: 'Ed25519 public key (base64)',
    addRegistry: 'Trust registry',
    removeRegistry: 'Remove registry {name}',
    registryKeyInvalid: 'Enter a 32-byte Ed25519 public key in base64.',
    store: 'Extension store',
    storeHint: 'Browse and install extensions from a pinned store. A store is pinned by its URL and keys — check the fingerprints against a source you trust before pinning.',
    storeUrl: 'Store URL',
    storeConnect: 'Connect',
    storeConnectError: 'Could not read a plugin store at that URL: {error}',
    storePinTitle: 'Pin this store?',
    storePinHint: 'Before pinning, check these fingerprints against a source outside this page.',
    storePin: 'Pin store',
    storeRemove: 'Remove store {name}',
    storeNotaryFp: 'Notary key',
    storeRegistryFp: 'First-party key',
    storeNoKey: 'none',
    storeSearch: 'Search the store…',
    storeBrowse: 'Browse',
    storeEmpty: 'No extensions match.',
    storeInstall: 'Install',
    storeInstalled: 'Installed',
    storeUpdate: 'Update to v{version}',
    storeUpdateAvailable: 'Update available: v{version}',
    storeVerifying: 'Verifying…',
    storeInstalling: 'Installing…',
    storeBy: 'by {publisher}',
    storeVia: 'via {store}',
    storeFirstParty: 'First-party',
    storeClaimsFirstParty: 'Claims first-party',
    storeNotarised: 'Notarised',
    storePublisherSigned: 'Publisher-signed',
    storeUnreviewed: 'Not reviewed by the store',
    storeConfirmTitle: 'Install {name} v{version}?',
    storeConfirmVerified: 'The content was verified offline: it is exactly what the publisher signed.',
    storeConfirmNotarised: '{store} reviewed and countersigned this exact content.',
    storeConfirmFirstParty: 'Published by the store itself ({store}).',
    storeConfirmUnreviewed: 'The publisher’s signature verifies, but {store} has not reviewed this content. It will run with the same access as your own live code.',
    storeProvenanceChanged: 'This update comes from a different store or publisher-key set than first seen. Confirm the store and key fingerprints before continuing.',
    storeRevocationsStale: 'Revocation feed stale or unavailable — installs are blocked.',
    storeConfirmInstall: 'Install extension',
    storeError: 'Store error: {error}',
    revoked: 'Revoked',
    revokedHint: 'A pinned store revoked this version: {reason}. The extension is disabled until a fixed version is installed.',
  },
  importer: {
    htmlModeLabel: 'How should this HTML file land?',
    artifactOption: 'Run as interactive artifact',
    artifactOptionHint: 'Keep the file exactly as it is — scripts and styling run live in a sandboxed frame.',
    convertOption: 'Convert to editable blocks',
    convertOptionHint: 'Turn the visible content into OpenBook blocks you can edit. Scripts are dropped.',
    artifactNote: 'A new page will hold the original file, running sandboxed. Nothing is converted.',
    artifactHeuristicNote: 'This file contains scripts, so running it interactively is suggested.',
    title: 'Bring your content',
    description: 'Import from a Notion export or a Markdown file. Your originals stay untouched.',
    chooseFile: 'Choose a file',
    formats: 'Notion export (.zip), Markdown (.md), or HTML (.html)',
    pasteToggle: 'Paste Markdown',
    pasteHtmlToggle: 'Paste HTML',
    pastePlaceholder: 'Paste Markdown here…',
    pasteHtmlPlaceholder: 'Paste HTML here…',
    pasteImport: 'Import text',
    pastedLabel: 'Pasted Markdown',
    pastedHtmlLabel: 'Pasted HTML',
    reading: 'Reading your content…',
    summaryPage: __OB_SAFE_EXPORT_VIEWER__ ? '{count} page' : '{count} pages',
    summaryPageOne: '{count} page',
    summaryDatabase: '{count} databases',
    summaryDatabaseOne: '{count} database',
    summaryRow: '{count} rows',
    summaryRowOne: '{count} row',
    preview: 'Ready to import {summary}.',
    losslessNote: 'This is an OpenBook export — it restores exactly as it was, structure, databases and images included, as a new copy.',
    databasesNote: 'Relations, rollups and formulas come in as text — their values are kept. Toggle lists become headings.',
    imagesNote: '{count} images come in as real images — embedded ones are stored in your library, linked ones keep their link.',
    imagesNoteOne: '{count} image comes in as a real image — an embedded one is stored in your library, a linked one keeps its link.',
    downloadImages: 'Store a copy of linked images',
    downloadImagesHint: 'Download each linked image into your library. Off keeps the link (some links may be slow or fail to fetch).',
    back: 'Back',
    import: 'Import',
    importing: 'Importing your content…',
    importingDetail: 'Bringing in {summary}. A large import may take a moment.',
    done: 'Import complete',
    result: 'Imported {summary}.',
    databasesResult: 'Relations, rollups and formulas came in as text — their values are kept.',
    imagesResult: '{count} images imported.',
    imagesResultOne: '{count} image imported.',
    view: 'View imported',
    finish: 'Done',
    tryAgain: 'Try another file',
    unsupported: 'Choose a Notion export (.zip), a Markdown (.md), or an HTML (.html) file.',
    empty: 'There’s nothing to import in that file.',
    emptyPaste: 'Paste some content to import.',
    parseFailed: 'Couldn’t read that file: {error}',
    importFailed: 'Import failed: {error}',
    // ── Embedded ledger records (LX-4) ────────────────────────────────────────
    ledgerToggle: 'Restore ledger records',
    ledgerToggleHint: 'This export includes books — {accounts} and {entries}. They can only restore into a library that keeps no books yet.',
    ledgerAccounts: '{count} accounts',
    ledgerAccountsOne: '{count} account',
    ledgerEntries: '{count} journal entries',
    ledgerEntriesOne: '{count} journal entry',
    ledgerEvidenceNote: 'Receipts and other evidence files aren’t carried by HTML exports — restore a backup to recover them.',
    ledgerUnreadable: 'This export includes ledger records, but they can’t be restored: {reason}',
    ledgerRestored: 'Ledger records restored — {accounts} and {entries}.',
    ledgerEvidenceDropped: '{count} evidence attachments couldn’t be restored from this file; recover them from a backup.',
    ledgerEvidenceDroppedOne: '{count} evidence attachment couldn’t be restored from this file; recover it from a backup.',
    ledgerRefused: 'Ledger records were NOT restored: {error}',
    ledgerFailed: 'Restoring the ledger records failed: {error} Your pages were still imported.',
    ledgerAdminOnly: 'This export includes ledger records, but only a library admin can restore them — the pages will still import.',
  },
  templates: {
    title: 'Start with a template',
    description: 'Ready-made pages with sensible structure — pick one and make it yours.',
    creating: 'Creating…',
    tag: {
      interactive: 'Interactive',
      slides: 'Slides',
      database: 'Database',
    },
    section: {
      documents: 'Interactive documents',
      databases: 'Databases',
    },
    recipeScaler: {
      name: 'Recipe scaler',
      description: 'Scale weeknight ramen from one bowl to twelve — live ingredient quantities, batch guidance, and a cooking checklist.',
      guidance: 'Scale this weeknight ramen from one bowl to twelve: drag the servings slider and the ingredient amounts, prep load, pot count, chart and batch status all update together. Tick off each method step as you cook.',
    },
    groceryTracker: {
      name: 'Grocery price tracker',
      description: 'Price a weekly basket across shops — live charts, a budget light, and the maths tucked in a code block.',
    },
    taskBoard: {
      name: 'Project task board',
      description: 'Tasks with status, priority, owner and effort — a kanban board grouped by status, plus a table.',
      // The `guidance` strings label the standardized "how to use this" callout
      // each of these templates opens with; the English text mirrors the SDK's
      // canonical defaults (templates.ts GUIDANCE) exactly.
      guidance: 'This template shows a task database: the Status property drives the kanban columns, and the same rows back the Table and Calendar views. Try it: drag a card to another column, switch views, or right-click the view to export CSV.',
    },
    readingList: {
      name: 'Reading list',
      description: 'A gallery of books grouped by shelf, with authors and star ratings — plus a table view.',
      guidance: 'Each shelf is a gallery group, and the same books also list in a Table view. Try it: rate a book, move one to another shelf, or add your own.',
    },
    projectIntake: {
      name: 'Project intake',
      description: 'A gated brief that unlocks stage by stage, with a live effort-vs-impact prioritisation.',
    },
    savingsPlanner: {
      name: 'Savings & investing',
      description: 'A safety-net check, then sliders feed a live compound-growth projection toward a goal.',
    },
    roadmap: {
      name: 'Product roadmap',
      description: 'Initiatives on a timeline and a board, both split into swimlanes by area.',
      guidance: 'This template shows swimlanes: the Timeline bands and the Board lanes both split by Area. Try it: drag a bar to reschedule, collapse a lane, or move a card between stages.',
    },
    fieldMap: {
      name: 'Field map',
      description: 'Offices and partners pinned on a map, coloured by region — with a table view.',
      guidance: 'This template shows a map database: rows with a location render as region-coloured pins, and the address-only row waits under Unplaced. Try it: click a pin, geocode the unplaced row, or switch to the Table view.',
    },
    pitchDeck: {
      name: 'Pitch deck',
      description: 'Five present-ready slides with speaker notes — including a live revenue-mix donut you drag mid-pitch.',
    },
    compoundGrowth: {
      name: 'Compound growth',
      description: 'Watch £1 compound at 3/5/7/10% as you drag a months slider — the classic sample, as a fresh copy.',
    },
    teamStatus: {
      name: 'Team status dashboard',
      description: 'A locked panel whose controls stay live and sync across pages, a delivery funnel, and the week’s rituals in tabs.',
    },
    productHq: {
      name: 'Product HQ',
      description: 'Two linked databases — Initiatives and Tasks — with a two-way relation, % done rolled up, and dependencies on a timeline.',
      guidance: 'This template shows two linked databases: each initiative relates to tasks on the Tasks sub-page, and the Progress and Task count columns roll those tasks up. Try it: tick a task done on the sub-page and watch the rollup move, or open the Tasks timeline for the dependency arrows.',
    },
    dashboard: {
      name: 'Sales dashboard',
      description: 'A composite dashboard: KPI tiles and bar, pie and trend charts, all live over a seeded sample sales database.',
      guidance: 'This dashboard reads a sample sales database: the KPI tiles total the rows, and the bar, pie and trend charts group them — all live. Try it: edit a deal on the “… data” sub-page and watch a tile move.',
    },
    simpleBudget: {
      name: 'Simple Budget',
      description: 'Track personal finances with a double-entry journal and a live income statement.',
      guidance: 'A personal finance budget tracker built on double-entry accounting. The ledger seeds a chart of accounts and a month of sample transactions so you can explore the journal, run reports, and add your own entries.',
    },
    startupBooks: {
      name: 'Startup Books',
      description: 'Run startup bookkeeping with a journal, financial reports, bank imports, and reconciliation tools.',
      guidance: 'Comprehensive double-entry bookkeeping for a tech startup, with all reporting surfaces. The ledger seeds accounts for assets, liabilities, equity, revenue and expenses, plus sample transactions showing typical startup operations.',
    },
  },
  blocks: {
    subpagePage: 'Page',
    subpageDatabase: 'Database',
    expression: 'Expression',
    chart: 'Chart',
    slider: 'Slider',
    sliderEdit: 'Edit slider',
    creating: 'Creating {kind}…',
    referenceHint: 'reference cells with',
    chartPick: 'Pick at least one cell to plot',
    chartNoData: 'No numeric array data in the selected cells',
    chartPlot: 'plot',
    chartAnd: 'and',
    chartAddSeries: 'add series',
    chartRemoveSeries: 'Remove series',
    chartPickCell: '— pick a cell —',
    table: 'Table',
    todo: 'To-do list',
    listUnordered: 'Bulleted list',
    listOrdered: 'Numbered list',
    callout: 'Callout',
    calloutInfo: 'Info',
    calloutWarning: 'Warning',
    calloutSuccess: 'Success',
    calloutDanger: 'Danger',
    calloutEmoji: 'Change emoji',
    calloutPlaceholder: 'Write a callout…',
    accordion: 'Toggle',
    accordionToggle: 'Expand or collapse',
    accordionTitlePlaceholder: 'Toggle title',
    accordionContentPlaceholder: 'Hidden content…',
    divider: 'Divider',
    dividerLine: 'Line',
    dividerDashed: 'Dashed',
    dividerDotted: 'Dotted',
    dividerThick: 'Thick',
    dividerLabeled: 'Labeled',
    dividerLabelPlaceholder: 'Label',
    button: 'Button',
    buttonDefault: 'Button',
    buttonLabelPlaceholder: 'Button label',
    buttonEdit: 'Edit button',
    buttonUrlPlaceholder: 'https://… or /page',
    toc: 'Table of contents',
    tocTitle: 'On this page',
    tocEmpty: 'No headings yet — add a heading to build the outline.',
    artifact: {
      notHtml: 'That file isn’t an HTML document.',
      fallbackTitle: 'HTML artifact',
      add: 'Add an HTML artifact',
      addHint: 'Click to upload a .html file — it runs sandboxed',
      broken: 'Artifact failed to load',
      brokenHint: 'Click to choose another .html file',
      unavailable: 'HTML artifact unavailable',
      loading: 'Loading artifact…',
      replace: 'Replace HTML file',
      choose: 'Choose an HTML file',
      titlePlaceholder: 'Add a title…',
      titleLabel: 'Artifact title',
      resize: 'Drag to resize',
      expand: 'Open full window',
      close: 'Close full window',
      overlayDescription: 'The artifact fills the window. Esc or the close button returns to the page.',
      empty: 'Nothing to preview yet.',
      error: 'This content could not be displayed.',
    },
    image: {
      copy: 'Copy image',
      saveAs: 'Save image as…',
      openOriginal: 'Open original',
      setAltText: 'Set alt text…',
      size: 'Image size',
      sizeSmall: 'Small',
      sizeMedium: 'Medium',
      sizeFull: 'Full width',
      deleteBlock: 'Delete block',
      expand: 'Open full size',
      view: 'View image full size',
      viewAlt: 'View image full size: {alt}',
      replace: 'Replace image',
      lightboxLabel: 'Image viewer',
      close: 'Close',
      overlayDescription: 'The image fills the window. Zoom with the scroll wheel or +/−, drag to pan, double-click to toggle 100%; press 0 to fit. Esc or the close button returns to the page.',
      zoomControls: 'Zoom controls',
      zoomIn: 'Zoom in',
      zoomOut: 'Zoom out',
      zoomReset: 'Reset zoom to fit',
      zoomLevel: '{percent}%',
    },
  },
  editor: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {access: {
      stepper: string;
      slider: string;
      value: string;
      place: string;
      removeTag: string;
      insert: string;
      label: string;
      optionValue: string;
      remove: string;
      image: string;
      upload: string;
      icon: string;
      colour: string;
      peer: string;
      peers: string;
    }} : {
      access: {
        stepper: '{name} stepper',
        slider: '{name} slider',
        value: '{name} value',
        place: '{name} place',
        removeTag: 'Remove {tag}',
        insert: 'Insert {name}',
        label: 'Option {number} label',
        optionValue: 'Option {number} value',
        remove: 'Remove option {number}',
        image: 'Option {number} image URL',
        upload: 'Upload option {number} image',
        icon: 'Option {number} icon',
        colour: 'Option {number} colour',
        peer: '{count} other person here',
        peers: '{count} other people here',
      },
    }),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {composer: {
      link: string;
      linkUrl: string;
      comment: string;
      bold: string;
      italic: string;
      underline: string;
      type: string;
      select: string;
      addTag: string;
      invalid: string;
    }} : {
      composer: {
        link: 'link',
        linkUrl: 'Link URL',
        comment: 'Write a comment…',
        bold: 'bold',
        italic: 'italic',
        underline: 'underline',
        type: 'Type here…',
        select: 'Select…',
        addTag: 'Add a tag…',
        invalid: 'Letters, digits and _ only — not published',
      },
    }),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {plugin: {
      unknown: string;
      requires: string;
      signed: string;
      first: string;
      notarised: string;
      unreviewed: string;
      installing: string;
      install: string;
      now: string;
      verifying: string;
      verify: string;
      open: string;
      missing: string;
      checking: string;
      publisher: string;
      store: string;
    }} : {
      plugin: {
        unknown: 'Unsupported block “{type}”',
        requires: 'Requires the {name} plugin',
        signed: 'Publisher-signed',
        first: 'First-party',
        notarised: 'Notarised by {name}',
        unreviewed: 'Not reviewed by the store — it runs with the same access as your own live code',
        installing: 'Installing…',
        install: 'Install',
        now: 'Install now',
        verifying: 'Verifying…',
        verify: 'Verify & install',
        open: 'Open in OpenBook to install',
        missing: 'Plugin not available',
        checking: 'Checking your stores…',
        publisher: 'by {name}',
        store: 'via {name}',
      },
    }),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {canvas: {
      canvasProperties: string;
      back: string;
      canvasTools: string;
      canvas: string;
      help: string;
      canvasHelp: string;
      canvasShortcuts: string;
      penDrawsFingersMoveTheView: string;
      zoomFitActualSizeFExpand: string;
      penEnterStartsAPathArrows: string;
      selectionArrowsMoveUnitShiftCmd: string;
      gridUnitsSnapWithinScreenPixels: string;
      peersPointAndSelectWithoutLocking: string;
      panArrowsMovePixelsShiftSpace: string;
      closeHelp: string;
      drawingViewport: string;
      penPSelectVExpandF: string;
      canvasText: string;
      strokeWidth: string;
      pressureWidth: string;
      keepAspectRatio: string;
      name: string;
      objectName: string;
      textSize: string;
      deleteSelected: string;
      arrange: string;
      objects: string;
      noObjects: string;
      revealSelection: string;
      editText: string;
      eraseSelected: string;
      grid: string;
      snap: string;
      zoomOut: string;
      zoom: string;
      zoomPercentage: string;
      zoomIn: string;
      fit: string;
      actualSize: string;
      canvasHeight: string;
      resizeCanvasHeight: string;
      canvasCollaborators: string;
      canvasRequiresRecovery: string;
      select: string;
      pen: string;
      rectangle: string;
      ellipse: string;
      arrow: string;
      text: string;
      erase: string;
      pan: string;
      stroke: string;
      fill: string;
      fillColorOrNone: string;
      strokeColorValue: string;
      returnToPageF: string;
      expandCanvasF: string;
      viewOnly: string;
      emptyCanvasViewOnly: string;
      drawHereOrChooseAShape: string;
      sendToBack: string;
      sendBackward: string;
      bringForward: string;
      bringToFront: string;
      ink: string;
      canvasCountObjectsMode: string;
      editable: string;
      viewOnlyHint: string;
      start: string;
      end: string;
      shortcuts: string;
      shortcutsViewOnly: string;
      undo: string;
      redo: string;
      undoAction: string;
      redoAction: string;
      actions: {
        stroke: string;
        rectangle: string;
        ellipse: string;
        arrow: string;
        text: string;
        editText: string;
        erase: string;
        duplicate: string;
        arrange: string;
        move: string;
        resize: string;
        resizeArrow: string;
        resizeCanvas: string;
        rename: string;
        style: string;
        editPage: string;
      };
    }; dates: {today: string; tomorrow: string; yesterday: string}} : {
      canvas: {
        canvasProperties: 'Canvas properties',
        back: 'Back',
        canvasTools: 'Canvas tools',
        canvas: 'Canvas',
        help: 'Help (?)',
        canvasHelp: 'Canvas help',
        canvasShortcuts: 'Canvas shortcuts',
        penDrawsFingersMoveTheView: 'Pen draws. Fingers move the view.',
        zoomFitActualSizeFExpand: '+/− Zoom · 0 Fit · 1 Actual size · F Expand/return · ? Help.',
        penEnterStartsAPathArrows: __OB_SAFE_EXPORT_VIEWER__ ? 'Pen: Enter starts a path, arrows move 1 unit (Shift 10), Space places a point, Enter finishes. Shapes: Enter inserts at the center. Text: Cmd/Ctrl+Enter finishes.' : 'Pen: Enter starts a path, arrows move 1 unit (Shift 10), Space places a point, Enter finishes. Shapes: Enter inserts at the center. Text: {done} finishes.',
        selectionArrowsMoveUnitShiftCmd: __OB_SAFE_EXPORT_VIEWER__ ? 'Selection: arrows move 1 unit (Shift 10). Cmd/Ctrl+A selects all; D duplicates; [ / ] reorders (Shift sends to back/front); Z undoes; Shift+Z redoes; Ctrl+Y redoes. Delete erases.' : 'Selection: arrows move 1 unit (Shift 10). With {mod}: A selects all, D duplicates, [ / ] reorders (Shift sends to back/front), Z undoes. {redo} redoes. Delete erases.',
        gridUnitsSnapWithinScreenPixels: 'Grid: 16 units. Snap: within 4 screen pixels; hold Alt to bypass. Keyboard nudges and numeric fields stay exact. Freehand ink never snaps.',
        peersPointAndSelectWithoutLocking: 'Peers point and select without locking objects. Presence does not imply edit access.',
        panArrowsMovePixelsShiftSpace: 'Pan: arrows move 40 pixels (Shift 160). Space temporarily selects Pan. Escape cancels, then clears selection, then leaves the canvas. Tab leaves naturally.',
        closeHelp: 'Close help',
        drawingViewport: 'Drawing viewport',
        penPSelectVExpandF: 'Pen P · Select V · Expand F',
        canvasText: 'Canvas text',
        strokeWidth: 'Stroke width',
        pressureWidth: 'Pressure width',
        keepAspectRatio: 'Keep aspect ratio',
        name: 'Name',
        objectName: 'Object name',
        textSize: 'Text size',
        deleteSelected: 'Delete selected',
        arrange: 'Arrange',
        objects: 'Objects',
        noObjects: 'No objects',
        revealSelection: 'Reveal selection',
        editText: 'Edit text',
        eraseSelected: 'Erase selected',
        grid: 'Grid',
        snap: 'Snap',
        zoomOut: 'Zoom out',
        zoom: 'Zoom',
        zoomPercentage: 'Zoom percentage',
        zoomIn: 'Zoom in',
        fit: 'Fit',
        actualSize: 'Actual size',
        canvasHeight: 'Canvas height',
        resizeCanvasHeight: 'Resize canvas height',
        canvasCollaborators: 'Canvas collaborators',
        canvasRequiresRecovery: 'Canvas requires recovery',
        select: 'Select',
        pen: 'Pen',
        rectangle: 'Rectangle',
        ellipse: 'Ellipse',
        arrow: 'Arrow',
        text: 'Text',
        erase: 'Erase',
        pan: 'Pan',
        stroke: 'Stroke',
        fill: 'Fill',
        fillColorOrNone: 'Fill color or none',
        strokeColorValue: 'Stroke color value',
        returnToPageF: 'Return to page (F)',
        expandCanvasF: 'Expand canvas (F)',
        viewOnly: 'View only',
        emptyCanvasViewOnly: 'Empty canvas · View only',
        drawHereOrChooseAShape: 'Draw here, or choose a shape',
        sendToBack: 'Send to back',
        sendBackward: 'Send backward',
        bringForward: 'Bring forward',
        bringToFront: 'Bring to front',
        ink: 'Ink',
        canvasCountObjectsMode: 'Canvas, {count} objects, {mode}',
        editable: 'editable',
        viewOnlyHint: 'view only',
        start: 'Start',
        end: 'End',
        shortcuts: 'V Select · P Pen · R Rectangle · O Ellipse · A Arrow · T Text · E Erase · H Pan.',
        shortcutsViewOnly: 'H Pan.',
        undo: 'Undo',
        redo: 'Redo',
        undoAction: 'Undo {action}',
        redoAction: 'Redo {action}',
        actions: {
          stroke: 'stroke',
          rectangle: 'rectangle',
          ellipse: 'ellipse',
          arrow: 'arrow',
          text: 'text',
          editText: 'edit text',
          erase: 'erase',
          duplicate: 'duplicate',
          arrange: 'arrange',
          move: 'move',
          resize: 'resize',
          resizeArrow: 'resize arrow',
          resizeCanvas: 'resize canvas',
          rename: 'rename',
          style: 'style',
          editPage: 'edit page',
        },
      },
      dates: {today: 'Today', tomorrow: 'Tomorrow', yesterday: 'Yesterday'},
    }),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {kit: {
      action: string;
      addADescription: string;
      addATag: string;
      addOption: string;
      allowFreeEntry: string;
      amount: string;
      buttonAction: string;
      buttonLabel: string;
      cardUrl: string;
      changeChartKind: string;
      chartDataExpression: string;
      chartDataSource: string;
      chartKind: string;
      chooseADatabase: string;
      chooseAProperty: string;
      compact: string;
      copyValue: string;
      crossFilterInput: string;
      crossFilterProperty: string;
      data: string;
      database: string;
      decrease: string;
      description: string;
      displayName: string;
      dynamicOptions: string;
      dynamicOptionsExpression: string;
      dynamicSuggestions: string;
      dynamicSuggestionsExpression: string;
      expand: string;
      expandToSidePanel: string;
      filterByInput: string;
      format: string;
      groupBy: string;
      increase: string;
      input: string;
      kind: string;
      label: string;
      labels: string;
      labelsCommaSeparated: string;
      latitude: string;
      loadingVariables: string;
      longitude: string;
      max: string;
      measure: string;
      multipleSelection: string;
      noFilter: string;
      noNamedInputsOnThisPage: string;
      noNamedInputsOnThisPageHint: string;
      noNumericPropertyToMeasureAdd: string;
      of: string;
      okThreshold: string;
      onProperty: string;
      openMap: string;
      options: string;
      placeName: string;
      placeholder: string;
      progress: string;
      progressExpression: string;
      progressLabel: string;
      scopeThisChartToAControl: string;
      searchOptions: string;
      search: string;
      shownOnHoverOrFocus: string;
      source: string;
      status: string;
      statusExpression: string;
      statusLabel: string;
      staysInteractiveWhenLocked: string;
      subItemsParent: string;
      suggestions: string;
      suggestionsEditInOptions: string;
      targetInputName: string;
      term: string;
      theSymbolFormulasAndChartsReference: string;
      tip: string;
      tooltipText: string;
      uploadImage: string;
      useMyLocation: string;
      value: string;
      variable: string;
      variableName: string;
      variables: string;
      warnThreshold: string;
      addOptions: string;
      addSuggestionsInOptions: string;
      flipToggle: string;
      fraction: string;
      incrementInput: string;
      lat: string;
      lng: string;
      noColour: string;
      ok: string;
      openLink: string;
      override: string;
      percent: string;
      setInput: string;
      warn: string;
    }} : {
      kit: {
        action: 'Action',
        addADescription: 'Add a description…',
        addATag: 'Add a tag',
        addOption: 'Add option',
        allowFreeEntry: 'Allow free entry',
        amount: 'Amount',
        buttonAction: 'Button action',
        buttonLabel: 'Button label',
        cardUrl: 'Card URL',
        changeChartKind: 'Change chart kind',
        chartDataExpression: 'Chart data expression',
        chartDataSource: 'Chart data source',
        chartKind: 'Chart kind',
        chooseADatabase: 'Choose a database…',
        chooseAProperty: 'Choose a property…',
        compact: 'Compact',
        copyValue: 'Copy value',
        crossFilterInput: 'Cross-filter input',
        crossFilterProperty: 'Cross-filter property',
        data: 'Data',
        database: 'Database',
        decrease: 'Decrease',
        description: 'Description',
        displayName: 'Display name',
        dynamicOptions: 'Dynamic options',
        dynamicOptionsExpression: 'Dynamic options expression',
        dynamicSuggestions: 'Dynamic suggestions',
        dynamicSuggestionsExpression: 'Dynamic suggestions expression',
        expand: 'Expand',
        expandToSidePanel: 'Expand to side panel',
        filterByInput: 'Filter by input',
        format: 'Format',
        groupBy: 'Group by',
        increase: 'Increase',
        input: 'Input',
        kind: 'Kind',
        label: 'Label',
        labels: 'Labels',
        labelsCommaSeparated: 'Labels (comma-separated)',
        latitude: 'Latitude',
        loadingVariables: 'Loading variables…',
        longitude: 'Longitude',
        max: 'Max',
        measure: 'Measure',
        multipleSelection: 'Multiple selection',
        noFilter: 'No filter',
        noNamedInputsOnThisPage: 'No named inputs on this page yet — add a dropdown or radio input to filter by.',
        noNamedInputsOnThisPageHint: 'No named inputs on this page yet — add a slider, number, or other input block.',
        noNumericPropertyToMeasureAdd: 'No numeric property to measure — add a number column to this database.',
        of: 'Of',
        okThreshold: 'Ok threshold',
        onProperty: 'On property',
        openMap: 'Open map',
        options: 'Options',
        placeName: 'Place name…',
        placeholder: 'Placeholder',
        progress: 'Progress',
        progressExpression: 'Progress expression',
        progressLabel: 'Progress label',
        scopeThisChartToAControl: 'Scope this chart to a control’s value — reuse the same input across charts for a dashboard-wide filter.',
        searchOptions: 'Search options',
        search: 'Search…',
        shownOnHoverOrFocus: 'Shown on hover or focus',
        source: 'Source',
        status: 'Status',
        statusExpression: 'Status expression',
        statusLabel: 'Status label',
        staysInteractiveWhenLocked: 'Stays interactive when locked',
        subItemsParent: 'Sub-items (parent)',
        suggestions: 'Suggestions',
        suggestionsEditInOptions: 'Suggestions (edit in Options)',
        targetInputName: 'Target input name',
        term: 'Term',
        theSymbolFormulasAndChartsReference: 'The symbol formulas and charts reference',
        tip: 'Tip',
        tooltipText: 'Tooltip text',
        uploadImage: 'Upload image',
        useMyLocation: 'Use my location',
        value: 'Value',
        variable: 'Variable',
        variableName: 'Variable name',
        variables: 'Variables:',
        warnThreshold: 'Warn threshold',
        addOptions: 'add options ⚙',
        addSuggestionsInOptions: 'add suggestions in Options ↓',
        flipToggle: 'flip toggle',
        fraction: 'fraction',
        incrementInput: 'increment input',
        lat: 'lat',
        lng: 'lng',
        noColour: 'no colour',
        ok: 'ok ≥',
        openLink: 'open link',
        override: 'override',
        percent: 'percent',
        setInput: 'set input',
        warn: 'warn ≥',
      },
    }),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {edit: {
      addABlockBelow: string;
      dragToMoveClickForActions: string;
      turnInto: string;
      textColour: string;
      background: string;
      selectBlock: string;
      section: string;
      sectionName: string;
      complete: string;
      tabs: string;
      tabLabel: string;
      addTab: string;
      thisBlockCouldnTBeDisplayed: string;
      closedNotPrinted: string;
      changeCalloutIcon: string;
      speakerNote: string;
      resizeLastColumn: string;
      unsupportedCell: string;
      addRow: string;
      hideCode: string;
      wrapCode: string;
      live: string;
      chooseCodeLanguage: string;
      searchLanguages: string;
      noLanguagesFound: string;
      copyCode: string;
      runCode: string;
      codeHiddenClickToShow: string;
      outputName: string;
      fileName: string;
      theSymbolLaterBlocksChartsAnd: string;
      nameItOpenbookJsonToMake: string;
      evaluateOverTheDocumentSInputs: string;
      loadingImage: string;
      loadingImageHint: string;
      clickToUploadOrPasteDrop: string;
      chooseAnImageFile: string;
      imageActions: string;
      dragToResize: string;
      altTextDescribeTheImageFor: string;
      altText: string;
      addACaption: string;
      imageCaption: string;
      image: string;
      imageUnavailable: string;
      imageFailedToLoadChooseAnother: string;
      uploadAnImage: string;
      imageFailedToLoad: string;
      addAnImage: string;
      resizeImage: string;
      resizeImageFromLeft: string;
      thatFileIsnTAnImage: string;
      textFormatting: string;
      link: string;
      addLink: string;
      colourHighlight: string;
      textColourAndHighlight: string;
      colours: string;
      defaultTextColour: string;
      highlight: string;
      noHighlight: string;
      insertAMention: string;
      insertABlock: string;
      formulaSource: string;
      boldB: string;
      italicI: string;
      underlineU: string;
      strikethroughS: string;
      codeE: string;
      movedIntoColumns: string;
      movedAbove: string;
      movedBelow: string;
      pastedCells: string;
      thatFileIsnTAnImageHint: string;
      deleted: string;
      duplicated: string;
      movedUp: string;
      movedDown: string;
      cut: string;
      copied: string;
      clearedCells: string;
      pageContent: string;
      syncThisSectionAcrossPages: string;
      syncAcrossPages: string;
      unlockSection: string;
      lockSection: string;
      gatingOnLaterTabsLockUntil: string;
      gateTabsWizard: string;
      gatingOnWizard: string;
      gateLockLaterTabsUntilEarlier: string;
      gatingOnLaterSectionsLockUntil: string;
      gateSectionsWizard: string;
      gateLockLaterSectionsUntilEarlier: string;
      markAsNotDone: string;
      markAsDone: string;
      syncedAcrossPagesAsName: string;
      syncedAcrossPagesAsNameHint: string;
      doneOfTotalComplete: string;
      countColumns: string;
      resizeColumnsFirstAndSecond: string;
      tabNumber: string;
      textColourHint: string;
      highlightColour: string;
    }} : {
      edit: {
        addABlockBelow: 'Add a block below',
        dragToMoveClickForActions: 'Drag to move, click for actions',
        turnInto: 'Turn into',
        textColour: 'Text colour',
        background: 'Background',
        selectBlock: 'Select block',
        section: 'Section',
        sectionName: 'Section name',
        complete: 'Complete',
        tabs: 'Tabs',
        tabLabel: 'Tab label',
        addTab: 'Add tab',
        thisBlockCouldnTBeDisplayed: 'This block couldn’t be displayed.',
        closedNotPrinted: 'Closed, so not printed. Open it and print again.',
        changeCalloutIcon: 'Change callout icon',
        speakerNote: 'Speaker note',
        resizeLastColumn: 'Resize last column',
        unsupportedCell: 'Unsupported cell',
        addRow: 'Add row',
        hideCode: 'Hide code',
        wrapCode: 'Wrap code',
        live: 'Live',
        chooseCodeLanguage: 'Choose code language',
        searchLanguages: 'Search languages…',
        noLanguagesFound: 'No languages found.',
        copyCode: 'Copy code',
        runCode: 'Run code',
        codeHiddenClickToShow: 'Code hidden — click to show',
        outputName: 'Output name',
        fileName: 'File name',
        theSymbolLaterBlocksChartsAnd: 'The symbol later blocks, charts and formulas reference.',
        nameItOpenbookJsonToMake: 'Name it openbook.json to make the page an exportable plugin.',
        evaluateOverTheDocumentSInputs: 'Evaluate over the document\'s inputs and publish the result.',
        loadingImage: 'Loading image…',
        loadingImageHint: 'Loading image',
        clickToUploadOrPasteDrop: 'Click to upload, or paste / drop an image',
        chooseAnImageFile: 'Choose an image file',
        imageActions: 'Image actions',
        dragToResize: 'Drag to resize',
        altTextDescribeTheImageFor: 'Alt text (describe the image for accessibility)',
        altText: 'Alt text',
        addACaption: 'Add a caption…',
        imageCaption: 'Image caption',
        image: 'Image',
        imageUnavailable: 'Image unavailable',
        imageFailedToLoadChooseAnother: 'Image failed to load — choose another',
        uploadAnImage: 'Upload an image',
        imageFailedToLoad: 'Image failed to load',
        addAnImage: 'Add an image',
        resizeImage: 'Resize image',
        resizeImageFromLeft: 'Resize image from left',
        thatFileIsnTAnImage: 'That file isn’t an image.',
        textFormatting: 'Text formatting',
        link: 'Link',
        addLink: 'Add link',
        colourHighlight: 'Colour & highlight',
        textColourAndHighlight: 'Text colour and highlight',
        colours: 'Colours',
        defaultTextColour: 'Default text colour',
        highlight: 'Highlight',
        noHighlight: 'No highlight',
        insertAMention: 'Insert a mention',
        insertABlock: 'Insert a block',
        formulaSource: 'Formula source',
        boldB: __OB_SAFE_EXPORT_VIEWER__ ? 'Bold (⌘B)' : 'Bold ({keys})',
        italicI: __OB_SAFE_EXPORT_VIEWER__ ? 'Italic (⌘I)' : 'Italic ({keys})',
        underlineU: __OB_SAFE_EXPORT_VIEWER__ ? 'Underline (⌘U)' : 'Underline ({keys})',
        strikethroughS: __OB_SAFE_EXPORT_VIEWER__ ? 'Strikethrough (⌘⇧S)' : 'Strikethrough ({keys})',
        codeE: __OB_SAFE_EXPORT_VIEWER__ ? 'Code (⌘E)' : 'Code ({keys})',
        movedIntoColumns: 'Moved into columns',
        movedAbove: 'Moved above',
        movedBelow: 'Moved below',
        pastedCells: 'Pasted cells',
        thatFileIsnTAnImageHint: 'That file isn’t an image or an HTML file.',
        deleted: 'Deleted',
        duplicated: 'Duplicated',
        movedUp: 'Moved up',
        movedDown: 'Moved down',
        cut: 'Cut',
        copied: 'Copied',
        clearedCells: 'Cleared cells',
        pageContent: 'Page content',
        syncThisSectionAcrossPages: 'Sync this section across pages',
        syncAcrossPages: 'Sync across pages',
        unlockSection: 'Unlock section',
        lockSection: 'Lock section',
        gatingOnLaterTabsLockUntil: 'Gating on — later tabs lock until earlier complete',
        gateTabsWizard: 'Gate tabs (wizard)',
        gatingOnWizard: 'Gating on (wizard)',
        gateLockLaterTabsUntilEarlier: 'Gate: lock later tabs until earlier complete',
        gatingOnLaterSectionsLockUntil: 'Gating on — later sections lock until earlier complete',
        gateSectionsWizard: 'Gate sections (wizard)',
        gateLockLaterSectionsUntilEarlier: 'Gate: lock later sections until earlier complete',
        markAsNotDone: 'Mark as not done',
        markAsDone: 'Mark as done',
        syncedAcrossPagesAsName: 'Synced across pages as {name}',
        syncedAcrossPagesAsNameHint: 'Synced across pages as “{name}”',
        doneOfTotalComplete: '{done} of {total} complete',
        countColumns: '{count} columns',
        resizeColumnsFirstAndSecond: 'Resize columns {first} and {second}',
        tabNumber: 'Tab {number}',
        textColourHint: 'Text {colour}',
        highlightColour: 'Highlight {colour}',
      },
    }),
    drag: {
      // Multi-block drag requires count > 1, so no singular form is needed.
      blockCount: '{count} blocks',
      movedBlocks: 'Moved {count} blocks',
    },
  },
  general: {
    title: 'General',
    description: 'Language and how the app behaves.',
    languageSection: 'Language',
    language: 'Language',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {languageLoadFailed: string; languageReload: string} : {languageReload: 'Could not load this language. Reopen OpenBook and try again.', languageLoadFailed: 'Could not load this language. OpenBook will retry when you reconnect or return to the app.'}),
    languageHint: 'Display language for the app.',
    behavior: 'Behavior',
    confirmTrash: 'Confirm before trashing pages',
    confirmTrashHint: 'Ask before moving a page to the trash.',
    spellcheck: 'Spellcheck while typing',
    spellcheckHint: 'Underline misspelled words in the editor.',
    // Local preference reset (SET2-9): lives in General, where these settings
    // are, not in the Backups & data (admin) tab where the keys used to sit.
    dangerZone: 'Danger zone',
    dangerZoneHint: 'These actions affect this device’s local data, not your pages.',
    resetPrefs: 'Reset preferences & layout',
    resetPrefsHint: 'Restore default appearance, language, and layout on this device. Your pages and libraries are kept.',
    resetPrefsButton: 'Reset',
    resetConfirmTitle: 'Reset preferences & layout?',
    resetConfirmBody: __OB_SAFE_EXPORT_VIEWER__
      ? 'Resets appearance, language, and layout on this device, then reloads. Your pages and libraries are kept.'
      : 'Resets appearance, language, and layout on this device, removes comments you haven’t sent, then reloads. Your pages and libraries are kept.',
    resetConfirmButton: 'Reset',
  },
  updates: {
    section: 'Updates',
    sectionHint: 'Keep OpenBook up to date on this device.',
    cadence: 'Check automatically',
    cadenceHint: 'How often OpenBook looks for a new version on its own.',
    cadenceDaily: 'Daily',
    cadenceWeekly: 'Weekly',
    cadenceNever: 'Never',
    cadenceNeverHint: __OB_SAFE_EXPORT_VIEWER__
      ? 'With automatic checks off, OpenBook never contacts the update server. You can still check any time with the button below.'
      : 'With automatic checks off, OpenBook contacts the update server only when you check for updates or install one.',
    securityOnly: 'Security updates only',
    securityOnlyHint:
      'Automatic checks download only updates that fix a security issue. Checking manually still shows every update.',
    checkNow: 'Check for updates',
    checking: 'Checking…',
    upToDate: 'Up to date',
    checkedWhen: 'checked {when}',
    updateAvailable: __OB_SAFE_EXPORT_VIEWER__ ? 'Update available: v{version}' : 'Update available: {version}',
    securityUpdateAvailable: __OB_SAFE_EXPORT_VIEWER__ ? 'Security update available: v{version}' : 'Security update available: {version}',
    checkError: __OB_SAFE_EXPORT_VIEWER__ ? 'Couldn’t check for updates. Try again.' : 'Couldn’t check for updates.',
    // One-click install action in Settings (offered when a check finds an
    // update): the idle label, then the two in-progress phases, then the error.
    installAction: __OB_SAFE_EXPORT_VIEWER__ ? 'Install & restart' : 'Update to OpenBook {version}',
    downloading: 'Downloading…',
    installing: 'Installing…',
    installError: 'Couldn’t install the update. Try again.',
    // The signed update channel had nothing to stage even though a check found
    // a newer version (e.g. no build for this platform/arch yet). We don't
    // relaunch — that would restart onto the same version — we say this instead.
    installNoop: 'This update isn’t available for your platform yet. Try again shortly.',
    version: 'Version {version}',
    lastChecked: 'Last checked {when}',
    neverChecked: 'Not checked yet',
    justNow: 'just now',
    minutesAgo: '{n}m ago',
    hoursAgo: '{n}h ago',
    daysAgo: '{n}d ago',
    readyToast: 'Update ready',
    securityReadyToast: 'Security update ready',
    restartAction: 'Restart to update',
    // Shared by the once-per-major toast and the durable Settings line.
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as Record<'upgradeAction' | 'upgradeNewer' | 'upgradeHint' | 'upgradeReady' | 'upgradeRestart' | 'upgradeUnchecked' | 'upgradeWithdrawn' | 'upgradeReplaced' | 'upgradeUnavailable' | 'upgradeError' | 'settingsSaveError' | 'inMainWindow' | 'upgradeAvailable' | 'updateHint' | 'offerChanged' | 'newestOfMajor' | 'whatsNew' | 'whatsNewIn' | 'show', string> : {
      upgradeAction: 'Upgrade to OpenBook {major}',
      upgradeNewer: 'It’s newer than OpenBook {major}, the version you chose. Upgrade to it instead?',
      upgradeHint: 'A new major version. The app restarts to upgrade, so it’s a good idea to back up first.',
      upgradeAvailable: 'Upgrade available: {version}',
      updateHint: 'You stay on OpenBook {major}. The app restarts to update.',
      offerChanged: 'OpenBook {version} is the update you can install now.',
      newestOfMajor: 'You have the latest OpenBook {major}',
      whatsNew: 'What’s new',
      whatsNewIn: 'What’s new in OpenBook {version}',
      show: 'Show',
      upgradeReady: 'OpenBook {major} is ready',
      upgradeRestart: 'Restart to finish the upgrade.',
      upgradeUnchecked: 'Couldn’t check that this upgrade is still offered. Check your connection, then restart.',
      upgradeReplaced: 'A newer version has come out since your download.',
      upgradeWithdrawn: 'The version you downloaded is no longer offered, so it wasn’t installed.',
      upgradeUnavailable: 'This upgrade isn’t available yet. Try again later.',
      inMainWindow: 'To install this update, open Settings → Updates in the main window.',
      settingsSaveError: 'OpenBook couldn’t save your settings. Try again in a minute from the main window.',
      upgradeError: 'Couldn’t upgrade OpenBook. Try again.',
    }),
    majorAvailable: 'OpenBook {major}.x is available',
    restartConfirmTitle: 'Restart now?',
    // Covers both anyPageSavePending states: a save mid-flight AND a failed
    // save — "haven't been saved yet" is true of either (L2).
    restartConfirmBody: 'Some changes haven’t been saved yet. Restarting now may lose them.',
    restartConfirmAction: 'Restart',
    advisory: {
      vulnerableTitle: 'Security warning',
      majorBugTitle: 'Critical update warning',
      currentVersionLabel: 'Current version',
      affectedRangeLabel: 'Affected range',
      minSafeVersionLabel: 'Minimum safe version',
      unknownVersion: 'Unknown',
      updateNowAction: 'Update now',
      snoozeAction: 'Snooze',
      dismissAction: 'Dismiss',
      ackLabel: 'Acknowledgement',
      ackPrompt: 'Type “{phrase}” to dismiss this warning.',
      acknowledgement: 'i understand',
    },
  },
  profile: {
    title: 'Profile',
    description: __OB_SAFE_EXPORT_VIEWER__ ? 'How you appear in OpenBook. Syncs with your account when you’re signed in.' : 'How you appear in OpenBook. Syncs with your OpenBook account when you’re signed in.',
    identity: 'Identity',
    name: 'Name',
    nameHint: 'Your full name.',
    namePlaceholder: 'Ada Lovelace',
    displayName: 'Display name',
    displayNameHint: 'A shorter name shown around the app.',
    displayNamePlaceholder: 'ada',
    avatar: 'Avatar',
    avatarHint: 'Your initials by default — or pick an emoji or upload a picture.',
    avatarEmoji: 'Choose emoji',
    avatarUpload: 'Upload image…',
    avatarReset: 'Use initials',
    editProfile: 'Edit profile',
    aboutApp: 'About OpenBook',
    bio: 'About',
    bioHint: 'A sentence or two about yourself.',
    bioPlaceholder: 'Mathematician and writer.',
    preview: 'Preview',
    anonymous: 'Anonymous',
  },
  customisation: {
    title: 'Shortcuts',
    description: 'Every keyboard shortcut in one place.',
    shortcuts: 'Keyboard shortcuts',
    shortcutsHint: 'Available anywhere in the app.',
    blockShortcuts: 'Block editing',
    blockShortcutsHint: 'While a block is selected in the editor (click its drag handle, or press Esc while typing).',
    shortcut: {
      commandPalette: 'Open the command palette',
      duplicateBlock: 'Duplicate the selected block',
      moveBlock: 'Move the selected block up / down',
      deleteBlock: 'Delete the selected block',
      extendSelection: 'Extend the block selection',
      inlineFormat: 'Bold · italic · underline',
      inlineCode: 'Inline code',
      newPage: 'Create a new page',
      toggleSidebar: 'Show or hide the sidebar',
      fullWidth: 'Toggle full-width view',
      theme: 'Switch between light and dark',
      back: 'Go back',
      forward: 'Go forward',
      openSettings: 'Open settings',
      trash: 'Open the trash',
      closeOverlay: 'Close a dialog or menu',
      slashMenu: 'Insert a block',
      mention: 'Link or mention a page',
    },
  },
  account: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {person: {you: Record<'mac' | 'browser' | 'device', string>; place: Record<'mac' | 'browser' | 'device', string>; openBookAccount: string; signIn: string; signedOut: string; signInAgain: string; accountSettings: string; signOutOf: string; signOutTitle: string; signOutSync: string; signOutHere: string; signOutNext: string; signOutWeb: string; webLibrary: {mac: string; computer: string}; removeFromWeb: {mac: string; computer: string}; keepsAddress: string; without: string; withoutWrite: string; withoutOffline: string; withoutFiles: string; with: string; withSync: string; withName: string; withAddress: string}} : {
      person: {
        you: {
          mac: 'You, on this Mac',
          browser: 'You, in this browser',
          device: 'You, on this device',
        },
        /** A place as a sentence's subject. */
        place: {mac: 'this Mac', browser: 'this browser', device: 'this device'},
        openBookAccount: 'OpenBook account',
        signIn: 'Sign in',
        signedOut: 'Signed out',
        signInAgain: 'Sign in to {account} again',
        accountSettings: 'Account settings',
        signOutOf: 'Sign out {account}',
        signOutTitle: 'Sign out {account}?',
        signOutSync: 'Your settings stop syncing here. No pages are deleted.',
        signOutHere: 'You’re then signed out of this library’s server. No pages are deleted.',
        signOutNext: 'OpenBook then uses {account}.',
        signOutWeb: 'Nobody can open {library} on the web until you sign in as {account} again. Shared links, forms, apps and your other devices stop too.',
        webLibrary: {mac: 'the library on this Mac', computer: 'the library on this computer'},
        removeFromWeb: {mac: 'This Mac then no longer knows {name}. No pages are deleted.', computer: 'This computer then no longer knows {name}. No pages are deleted.'},
        keepsAddress: 'If the account has a web address, {here} remembers it in case you add the account again.',
        without: 'Without an account',
        withoutWrite: 'Write, organise and search',
        withoutOffline: 'Work offline',
        withoutFiles: 'Files, exports and backups',
        with: 'With an account',
        withSync: 'Settings and library list on other devices',
        withName: 'Your confirmed name in shared libraries',
        withAddress: 'A web address, to share and to open your library elsewhere',
      },
    }),
    signin: {
      title: __OB_SAFE_EXPORT_VIEWER__ ? 'Account & sync' : 'Account',
      description: __OB_SAFE_EXPORT_VIEWER__ ? 'Sign in to account.book.pub to sync your preferences and libraries across devices. Local-first stays the default — this is opt-in.' : 'OpenBook works without an account. Sign in to have your settings and library list on other devices, and to share.',
      signInButton: __OB_SAFE_EXPORT_VIEWER__ ? 'Continue with account.book.pub' : 'Continue with GitHub',
      connecting: __OB_SAFE_EXPORT_VIEWER__ ? 'Waiting for sign-in in your browser…' : 'Finish signing in in your browser. You can keep working.',
      cancel: 'Cancel',
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {openAgain: string} : {openAgain: 'Open browser again'}),
      connectedTitle: 'Synced',
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {connectedAs: 'This device'} : {}),
      lastSynced: 'Last synced',
      never: 'not yet',
      syncing: 'Syncing…',
      syncNow: 'Sync now',
      signOut: 'Sign out',
      openDashboard: 'Manage devices',
      whatSyncs: __OB_SAFE_EXPORT_VIEWER__ ? 'Your profile, general preferences, feature visibility, and library list sync. Pages and documents are not synced here — they stay on your data server.' : 'Your profile, general preferences, visible features and library list sync. Pages don’t: they stay where the library is.',
      signOutHint: __OB_SAFE_EXPORT_VIEWER__ ? 'Signing out forgets the token on this device. To fully revoke it, remove the device in your account dashboard.' : 'Signing out deletes no pages. To make sure {here} can’t use the account any more, also remove it under “Manage devices”.',
      manualToggle: __OB_SAFE_EXPORT_VIEWER__ ? 'App didn’t open? Enter a code manually' : 'App didn’t open? Enter a code instead',
      manualHint: __OB_SAFE_EXPORT_VIEWER__ ? 'Dismiss the “open OpenBook?” prompt in your browser, copy the code (or the whole openbook:// link), and paste it here.' : 'Copy the code from your browser and paste it here. The whole link works too.',
      manualPlaceholder: __OB_SAFE_EXPORT_VIEWER__ ? 'Paste your code or openbook://auth-callback#token=… link' : 'Paste the code',
      manualSubmit: 'Sign in with code',
      able: {
        description: 'Sign in to OpenBook to use your verified identity on this library. Your pages stay on your data server.',
        signInButton: 'Sign in',
        connecting: 'Signing you in…',
        whatSyncs:
          'OpenBook uses your sign-in only to verify who you are on this library. Pages and documents stay on your data server.',
        signOutHint: __OB_SAFE_EXPORT_VIEWER__ ? 'Signing out removes this OpenBook sign-in from this device.' : 'After you sign out, {here} no longer has this sign-in. No pages are deleted.',
      },
    },
    switcher: {
      heading: 'Accounts',
      activeAccount: 'Active account',
      active: 'Active',
      syncing: 'Syncing…',
      error: 'Needs attention',
      dormant: 'Signed in',
      switchTo: 'Switch to {name}',
      addAnother: 'Add another account',
      removeAccount: __OB_SAFE_EXPORT_VIEWER__ ? 'Remove {name} from this device' : 'Remove {name}',
      removeConfirmTitle: 'Remove {name}?',
      removeConfirmBody:
        __OB_SAFE_EXPORT_VIEWER__ ? 'This forgets {name} on this device only — sign in again any time to restore it. Your other accounts and your local data are untouched.' : 'Until you sign in again, {here} no longer knows {name}. No pages are deleted.',
      signOutActiveHint: __OB_SAFE_EXPORT_VIEWER__ ? 'Sign out forgets the active account on this device; your other accounts stay signed in. To fully revoke a device, remove it in your account dashboard.' : 'Signing out affects only the account in use and deletes no pages. To make sure {here} can’t use the account any more, also remove it under “Manage devices”.',
      openBookIdentity: __OB_SAFE_EXPORT_VIEWER__ ? 'OpenBook identity' : 'Only on this server',
    },
    error: {
      rejected: 'That sign-in was rejected. Please try again.',
      rejectedReauth: 'That sign-in was rejected. Please sign in again.',
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {timedOut: string; unreachableNow: string} : {timedOut: 'Sign-in took too long, so OpenBook stopped waiting. Nothing has changed.', unreachableNow: 'This account can’t be reached right now. OpenBook will keep trying.'}),
      unreachable: __OB_SAFE_EXPORT_VIEWER__ ? 'Could not reach account.book.pub. Check your connection.' : 'Can’t reach your OpenBook account. Check your connection.',
      syncFailed: 'Sync failed — will retry on the next change.',
      invalidCode: __OB_SAFE_EXPORT_VIEWER__ ? 'That doesn’t look like a valid code. Paste the code (or the whole openbook:// link) from the browser.' : 'That doesn’t look like a valid code. Copy it from your browser again.',
    },
    reauth: {
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {again: string; againBody: string; signedOut: string} : {again: 'Sign in again', againBody: 'OpenBook can’t use this account until you sign in. Nothing was removed.', signedOut: '{account} is signed out'}),
      title: __OB_SAFE_EXPORT_VIEWER__ ? 'Reconnect your account' : 'Can’t confirm your sign-in',
      body: __OB_SAFE_EXPORT_VIEWER__ ? 'Your verified sign-in expired and couldn’t refresh, so pages on a connected server may not load. Reconnect to restore access.' : 'Your sign-in ran out and couldn’t be renewed, so pages on a connected server may not load.',
      reconnect: __OB_SAFE_EXPORT_VIEWER__ ? 'Reconnect' : 'Try again',
    },
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {returnPage: {working: string; done: string; doneNoName: string; doneBody: string; cancelled: string; cancelledBody: string; expired: string; expiredBody: string; unavailable: string; unavailableBody: string; failed: string; failedBody: string; noAnswer: string; noAnswerBody: string; unknown: string; unknownBody: string; back: string; close: string}} : {returnPage: {
      working: 'Signing you in…',
      done: 'Signed in as {name}',
      doneNoName: 'You’re signed in',
      doneBody: 'You can close this window.',
      cancelled: 'Sign-in cancelled',
      cancelledBody: 'You weren’t signed in. Nothing else changed.',
      expired: 'This sign-in has expired',
      expiredBody: 'Go back to OpenBook and sign in again.',
      unavailable: 'Sign-in isn’t available right now',
      unavailableBody: 'Try again in a few minutes.',
      failed: 'OpenBook couldn’t sign you in',
      failedBody: 'Go back to OpenBook and try again.',
      noAnswer: 'OpenBook didn’t answer',
      noAnswerBody: 'Go back to OpenBook. If you aren’t signed in there, try again.',
      unknown: 'Go back to OpenBook',
      unknownBody: 'If you aren’t signed in there, try again.',
      back: 'Back to OpenBook',
      close: 'Close window',
    }}),
    nudge: {
      title: __OB_SAFE_EXPORT_VIEWER__ ? 'Sync and publish' : 'Sync and share',
      body: __OB_SAFE_EXPORT_VIEWER__ ? 'Sign up free to sync your preferences and libraries across devices, then publish your work to the web. Local-first stays the default.' : 'Sign in to have your settings and library list on other devices, and to share. OpenBook also works without an account.',
      cta: __OB_SAFE_EXPORT_VIEWER__ ? 'Get started free' : 'Sign in',
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {line: string} : {line: 'Sign in to sync and share'}),
      dismiss: 'Dismiss',
    },
  },
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {sharingScreen: {
    title: 'Sharing & publishing',
    description: 'Who can reach this library: publish it to the web, set the default access level for guests, or give it local network access.',
    webDescription:
      'Who can reach this library. It lives only in this browser — publishing to the web or your local network happens from the OpenBook desktop app.',
    webPublishTitle: 'Publish to the web',
    webPublishBody:
      'This library runs entirely in your browser and isn’t hosted anywhere, so no one else can open it — links to it show other people their own library instead. To publish your library at a private ✦.book.cloud address or serve it on your local network, use the OpenBook desktop app.',
  }} : {}),
  forwarding: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {awake: string; awakeHint: string; waitsForAccount: string; waitsForOwner: string; waitsInstead: string; waitsSignIn: string; waitsAdd: string; waitsToSwitch: string; waitsSwitchTo: string; waitsNoAddress: string; waitsOther: string; ownedByOther: string; ownedSwitch: string; ownedSwitchOffOn: string; ownedConfirm: string; ownedOffOn: string; ownedMove: string; turnWith: string; checkAgain: string; moveTitle: string; moveTitleHere: {mac: string; computer: string}; hereOnly: {mac: string; computer: string}; visitorsHere: {mac: string; computer: string}; moveBody: string; move: string; own: Record<'no' | 'notAgain' | 'busy' | 'noSignIn' | 'changed' | 'unreachable' | 'accountChanged' | 'inApp', string>; waitsHere: {mac: string; computer: string}} : {
      awake: 'Keep this Mac awake while plugged in',
      awakeHint: 'So your web address keeps working, even while the screen is off. On battery or with the lid closed, this Mac sleeps as usual.',
      waitsForAccount: 'The web address is waiting for {account}. Sign in as {account} to turn it on again.',
      waitsForOwner: 'The web address is off. This library belongs to an account that isn’t signed in {here}. Sign in with it to turn the address on again.',
      waitsHere: {mac: 'on this Mac', computer: 'on this computer'},
      waitsInstead: 'To use {account} instead, turn “{toggle}” off and on again. The address then changes, and links you shared stop working.',
      waitsSignIn: 'Sign in as {account}',
      waitsAdd: 'Add account',
      waitsToSwitch: 'This library has no owner yet. Switch to {account}, so that it belongs to that account and the web address turns on again.',
      waitsSwitchTo: 'Switch to {account}',
      waitsNoAddress: '{account} is only used to confirm who you are, so it can’t have a web address.',
      waitsOther: 'To use another account, add it, then turn “{toggle}” off and on again.',
      ownedByOther: 'The web address is on and belongs to {account}. This library still belongs to another account.',
      ownedSwitch: 'Switch to {account}, and the library belongs to that account, like the address.',
      ownedSwitchOffOn: 'To change that, switch to {account}, then turn “{toggle}” off and on again.',
      ownedConfirm: 'OpenBook is checking your sign-in. After that the library belongs to {account}, like the address.',
      ownedOffOn: 'To move the library to {account}, turn “{toggle}” off and on again. The address stays the same. The library then belongs to {account} only, and stays linked to it when you turn the address off.',
      ownedMove: 'The web address is off, because this library belongs to another account. If that account is yours, use it instead. To move the library to {account}, turn “{toggle}” off and on again. It then belongs to {account} only, no longer to the other account.',
      turnWith: 'The web address is off. To turn it on with {account}, turn “{toggle}” off and on again. This links the library to {account}. It stays linked when you turn the address off.',
      checkAgain: 'Check again',
      moveTitle: 'Move this library to {account}?',
      moveTitleHere: {mac: 'Move the library on this Mac to {account}?', computer: 'Move the library on this computer to {account}?'},
      hereOnly: {mac: 'This Mac’s own library: web address and this network.', computer: 'This computer’s own library: web address and this network.'},
      visitorsHere: {mac: 'To change who can open this Mac’s library, open that library first.', computer: 'To change who can open this computer’s library, open that library first.'},
      moveBody: 'It belongs to another account now. After the move it belongs to {account} only.',
      move: 'Move',
      own: {
        no: 'Nothing changed.',
        notAgain: 'To be asked again, restart OpenBook.',
        busy: 'OpenBook is already asking. Check your other windows.',
        noSignIn: 'OpenBook couldn’t confirm your account. Sign in again or use another account.',
        changed: 'The library got a new owner in the meantime. Try again if you still want to change it.',
        unreachable: 'The library didn’t answer. Try again.',
        accountChanged: 'The library has its new owner. The web address is still off because you switched accounts.',
        inApp: 'Confirm this in the OpenBook app on the computer with the library.',
      },
    }),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {title: 'Publish to the web'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {description: 'Claim a private ✦.book.cloud address that opens this library in any browser — nothing to host, nothing to expose on your network.'} : {}),
    toggle: __OB_SAFE_EXPORT_VIEWER__ ? 'Publish this library' : 'Web address',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {signInHint: 'Sign in to your account first to claim an address.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {signInPending: 'Finish signing in — publishing will turn on automatically.'} : {}),
    resumedToast: __OB_SAFE_EXPORT_VIEWER__ ? 'Publishing is on — your address is {host}.' : 'The web address is on: {host}',
    stalledToast: __OB_SAFE_EXPORT_VIEWER__ ? 'Publishing can\'t reconnect — your library isn\'t reachable online right now.' : 'The web address can’t reconnect. Nobody can open your library there right now.',
    stalledAction: __OB_SAFE_EXPORT_VIEWER__ ? 'Open sharing settings' : 'Open Access',
    offlineToast: __OB_SAFE_EXPORT_VIEWER__ ? 'Publishing went offline.' : 'The web address went offline.',
    offlineToastDetail: __OB_SAFE_EXPORT_VIEWER__ ? 'Publishing went offline: {error}' : 'The web address went offline: {error}',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {signIn: 'Sign in'} : {}),
    registering: 'Connecting…',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {address: 'Your address'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {addressHint: 'Opens this library in any browser while it’s online.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {copy: 'Copy'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {copied: 'Copied'} : {}),
    failed: __OB_SAFE_EXPORT_VIEWER__ ? 'Couldn\'t connect to the publishing service. Try signing out and back in, or check Diagnostics.' : 'Couldn’t connect the web address. Try signing out and back in, or check Diagnostics.',
    reconnectFailed: __OB_SAFE_EXPORT_VIEWER__ ? 'Couldn\'t reconnect to the publishing service. Try signing out and back in, or check Diagnostics.' : 'Couldn’t reconnect the web address. Try signing out and back in, or check Diagnostics.',
    ipcFailed: 'The local service isn\'t running.',
    ipcHint: 'Check the local-service banner, or use Restart in Diagnostics.',
    authFailed: __OB_SAFE_EXPORT_VIEWER__ ? 'Couldn\'t authenticate with the publishing service. Try signing out and back in.' : 'Couldn’t confirm your account for the web address. Try signing out and back in.',
    networkFailed: __OB_SAFE_EXPORT_VIEWER__ ? 'The publishing service is temporarily unreachable. Publishing will retry automatically.' : 'The web address can’t be reached right now. OpenBook keeps trying.',
    partialUnscoped: __OB_SAFE_EXPORT_VIEWER__ ? 'Publishing is on, but your account did not issue a site-scoped owner token, so strict audience isolation stays off (a token minted for a different site is still rejected, and the tunnel works normally).' : 'The web address is on, but your account did not issue a site-scoped owner token, so strict audience isolation stays off (a token minted for a different site is still rejected, and the tunnel works normally).',
    ensureRescope: __OB_SAFE_EXPORT_VIEWER__ ? 'Publishing resumed, but this session could not scope your owner token to the site yet. Your existing access is unchanged; sign in again if a request is refused.' : 'The web address is on again, but this session could not scope your owner token to the site yet. Your existing access is unchanged; sign in again if a request is refused.',
    bindFailed: __OB_SAFE_EXPORT_VIEWER__ ? 'Publishing is on, but securing the site audience didn’t finish: {error}' : 'The web address is on, but securing the site audience didn’t finish: {error}',
    unbindHeld: __OB_SAFE_EXPORT_VIEWER__ ? 'Publishing is off. Detaching its audience is pending local-service recovery.' : 'The web address is off. Detaching its audience is pending local-service recovery.',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {claimWarning:
      'The first time you turn this on, this library is claimed to your account and made private — only you and people you invite can open it. This can’t be undone.'} : {}),
    claimRefusedUnverified: __OB_SAFE_EXPORT_VIEWER__ ? 'To publish, your account identity needs to be verified first.' : 'For a web address, your account identity needs to be verified first.',
    claimRefusedIssuanceDisabled: __OB_SAFE_EXPORT_VIEWER__ ? 'To publish, a verified identity is required — but the account server has identity issuance disabled, so it can’t be verified from here.' : 'A web address needs a verified identity, but the account server has identity issuance disabled, so it can’t be verified from here.',
    refreshIdentity: 'Refresh identity',
    claimFailed: __OB_SAFE_EXPORT_VIEWER__ ? 'Couldn’t claim this library for your account, so it wasn’t published. Try again.' : 'Couldn’t link this library to your account, so the web address stays off. Try again.',
    status: {
      live: __OB_SAFE_EXPORT_VIEWER__ ? 'Live' : 'On',
      connecting: 'Connecting',
      stalled: 'Connection stalled',
      offline: 'Offline',
    },
    // Address-level audience scope (SHR-8): the published *.book.cloud address is
    // Private by default; only a Public address opens for people who aren’t signed in.
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {visibility: {
      label: 'Who can open this address',
      public: 'Public',
      private: 'Private',
      // The recommended default for a new site: anonymous visitors reach only the
      // pages you publish; the rest opens only for people with access.
      publishedOption: 'Only published pages (Recommended)',
      authenticated: 'Anyone signed in',
      members: 'Members',
      publicHint: 'Anyone with the link can open every page in this library, even when not signed in.',
      publishedHint: 'Anyone with the link can open the pages you publish. Everything else stays private.',
      privateHint: 'Only library members and guests can open this library — the address stays closed to signed-out visitors.',
      // Honest, read-only rows for the two in-between account scopes this desktop
      // control doesn’t set (but the account/edge honor distinctly) — never mislabel
      // them as “Private”, which would under-state who can already read.
      authenticatedHint: 'Anyone signed in can see this library.',
      membersHint: 'Only library members can see this library.',
      guestOffCaveat:
        'Guest access is off, so published pages still won’t open for signed-out visitors. Under Guests & access, set Default access to “Only published pages”.',
      guestOffCaveatPublic:
        'Guest access is off, so this library still won’t open for signed-out visitors. Under Guests & access, set Default access to “Anyone can view”.',
      manageOnWeb: 'Manage on the web',
      error: 'Couldn’t update address access. Try again.',
    }} : {}),
  },
  sidecar: {
    bannerTitle: 'OpenBook’s local service is unavailable',
    dead: 'The local service stopped',
    respawning: 'The local service is restarting (attempt {attempts})',
    notReady: 'The local service started but is not responding',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {portTaken: string} : {
      portTaken: 'Another program is using port {port}, which OpenBook needs. Quit that program, then click “Restart”.',
    }),
    exitCode: 'Exit code {code}',
    restart: 'Restart',
    restarting: 'Restarting…',
    diagnosticsTitle: 'Local service unavailable',
    diagnosticsHint: 'OpenBook cannot reach its local service. Copy the latest error for support, or restart the service.',
    status: 'Local service status',
    copyError: 'Copy latest error',
    stderrLabel: 'Local service error details',
    copied: 'Copied',
    noError: 'No error details were reported.',
  },
  diagnostics: {
    title: 'Diagnostics',
    description: __OB_SAFE_EXPORT_VIEWER__ ? 'Check how this library sees you — identity, ownership, and publishing — and repair the common lockouts.' : 'Check how this library sees you: identity, ownership and web address. Repair the common lockouts.',
    checking: 'Checking…',
    rerun: 'Re-run checks',
    probeFailed: 'Couldn’t read the library’s multi-user state: {error}',
    identity: 'Identity',
    identityHint: 'Who the library resolves you to be on this device.',
    you: 'You are',
    verified: 'Verified identity',
    machineOwner: 'Machine owner (this device)',
    guest: 'Guest',
    issuance: 'Account identity issuance',
    issuanceOk: 'Available',
    issuanceUnknown: 'Not checked yet',
    issuanceDisabled: 'Disabled on the account server',
    refreshIdentity: 'Refresh identity',
    refreshing: 'Refreshing…',
    ownership: 'Ownership',
    ownershipHint: __OB_SAFE_EXPORT_VIEWER__ ? 'A published library is pinned to one owner identity; every owner-level action checks it.' : 'A library with a web address is linked to one owner identity; every owner-level action checks it.',
    claim: 'Library claim',
    unclaimed: 'Not claimed yet',
    claimedTo: 'Claimed',
    role: 'Your access',
    roleOwner: 'Owner',
    roleAdmin: 'Admin',
    roleViewer: 'Viewer',
    roleNone: 'No role',
    deviceAuthority: 'This device',
    deviceAuthorityYes: 'Machine-owner authority',
    deviceAuthorityNo: 'No machine-owner authority',
    drift: 'Ownership mismatch',
    driftExplain:
      'This library is claimed to a different identity than the one you’re signed in with, so owner-level actions fail. Repairing re-points ownership to your current identity.',
    repair: 'Repair ownership',
    repairing: 'Repairing…',
    repairNeedsDevice: 'Repair is only possible on the library’s own device, from this app.',
    repairConfirmTitle: 'Repair ownership?',
    repairConfirmBody: 'Ownership will be re-pointed to your current verified identity ({subject}). The previous owner identity loses owner access.',
    repaired: 'Ownership repaired — you are the owner again.',
    repairFailed: 'The repair didn’t land. Make sure you’re on the library’s own device and signed in, then try again.',
    publishing: __OB_SAFE_EXPORT_VIEWER__ ? 'Publishing' : 'Web address',
    publishingHint: __OB_SAFE_EXPORT_VIEWER__ ? 'The forwarding tunnel and the audience your identity tokens are scoped to.' : 'The connection to the web address, and the audience your identity tokens are scoped to.',
    forwardingRow: __OB_SAFE_EXPORT_VIEWER__ ? 'Web forwarding' : 'Connection',
    forwardingOff: 'Off',
    audience: 'Library audience',
    audienceNone: 'Not bound',
    audienceStrict: '{host} (strict)',
    localAudience: 'Token audience on this device',
    audienceMismatch: __OB_SAFE_EXPORT_VIEWER__ ? 'The library audience doesn’t match the forwarded address — turn forwarding off and on again to re-bind it.' : 'The library audience doesn’t match the web address. Turn the web address off and on again to re-bind it.',
    report: 'Report',
    reportHint: 'A snapshot of the checks above, for a bug report or a support thread.',
    copyReport: 'Copy diagnostics',
    copied: 'Copied',
  },
  connection: {
    title: 'Connection',
    description: 'Choose where this device reads and writes pages.',
    server: 'Server',
    usingLocal: 'Your library is stored in this app, on this device.',
    usingRemote: 'Currently using the remote server',
    remoteUrl: 'Remote server URL',
    remoteUrlPlaceholder: 'https://my-server.example:4319',
    mixedContentWarning: __OB_SAFE_EXPORT_VIEWER__ ? 'This is a secure (https) site, so it can’t reach a plain http:// address on your local network — the browser blocks it. Use the device’s https ✦.book.cloud forwarding address instead (turn on Forwarding in the OpenBook app on that device), or open OpenBook directly on the same machine.' : 'This app can’t open an address that starts with http://. Use the library’s https:// address, or open this one in a browser.',
    remoteTokenPlaceholder: 'Only if the server requires one',
    remoteTokenHint: __OB_SAFE_EXPORT_VIEWER__ ? 'A published or shared server requires its access token; leave blank for an open server.' : 'A shared server requires its access token; leave blank for an open server.',
    connect: 'Connect',
    useLocal: 'Use this app',
    localServer: 'Local server',
    running: 'Shared from',
    stopped: 'Stopped.',
    checking: 'Checking…',
    unmanaged: 'Managed by the dev environment — start/stop is unavailable here.',
    start: 'Start',
    stop: 'Stop',
    refresh: 'Refresh',
    publish: __OB_SAFE_EXPORT_VIEWER__
      ? 'Local network access (advanced)'
      : 'This network',
    publishDescription: __OB_SAFE_EXPORT_VIEWER__
      ? 'Spin up a shareable server so other devices on your network can open this library.'
      : 'Let other devices on this network view this library in a browser.',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {publishToggle: 'Turn on local network access'} : {}),
    publishWarning: __OB_SAFE_EXPORT_VIEWER__
      ? 'No login required: anyone on your network who can reach the address below gets in at your library’s Default access level (set above) — at Write, that means they can read and edit everything. Only turn this on for networks you trust.'
      : 'Only turn this on for networks you trust.',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {lanAddress: 'Network address'} : {}),
    openInBrowserHint: __OB_SAFE_EXPORT_VIEWER__ ? 'Open this address in any browser on your network to use OpenBook there — no install needed. It opens with the library’s guest access (see Default access above). Signing in to an account over a plain LAN address isn’t supported yet.' : 'They can only read. For anything else, use the web address.',
    accessToken: 'Access token',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {copy: 'Copy'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {copied: 'Copied'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {notPublished: 'Not shared — this device only.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {networkNeedsOwner: string; networkCheckFailed: string} : {
      networkNeedsOwner: 'Off until this library has an owner. Turning on the web address gives it one.',
      networkCheckFailed: 'Couldn’t check whether this library has an owner, so this network is still off. Try again in a moment.',
    }),
    bookFiles: 'Library folder',
    bookFilesDescription: 'The on-disk folder your library is mirrored to — a readable HTML page per document, for backup and external sync.',
    bookFolder: 'Folder',
    changeFolder: 'Change…',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {folderCopyOff: string} : {folderCopyOff: 'OpenBook can’t save a copy in this folder. Choose another one.'}),
    reveal: 'Reveal in Finder',
  },
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {sharing: {
    title: 'Guests & access',
    description: 'Control what people who haven’t signed in can do on this shared library. Your own access is never affected.',
    youUser: 'You’re acting as {name}.',
    youGuestNamed: 'You’re editing as guest “{name}”.',
    youGuestAnon: 'You’re editing as an anonymous guest.',
    defaultAccess: 'Default access',
    defaultAccessHint: 'What people who reach this library without signing in can do, and the default visibility for new pages. Your own access is never affected.',
    accessPrivate: 'Private (members only)',
    accessPublished: 'Only published pages',
    accessView: 'Anyone can view',
    accessEdit: 'Anyone can edit',
    accessPrivateHint: 'Visitors can’t open anything — this library is members-only.',
    accessPublishedHint: 'Visitors can open only the pages you explicitly publish. Everything else stays private.',
    accessViewHint: 'Visitors can read every page in this library, but can’t change anything.',
    accessEditHint: 'Visitors can read and change every page in this library.',
    accessEditHintClaimed: 'Visitors can read every page in this library. Only members can change pages.',
    accessUnclaimedCaveat: 'Until this library is claimed, anyone who can reach it can view every page.',
    accessAuthenticatedCaveat: 'Anyone signed in can also read unpublished pages.',
    ownerLocked: 'Only the library owner can change this.',
    saveError: 'Couldn’t update access — {error}',
  }} : {}),
  members: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {title: 'Members'} : {}),
    description: 'People with a role on this library. Invite by email, change who can manage, and remove access.',
    browserLocalNotice: __OB_SAFE_EXPORT_VIEWER__ ? 'This library lives only in this browser — no one else can reach it, so people you add here can’t open it yet. To share, publish a library from the OpenBook desktop app.' : 'This library lives only in this browser, so people you add here can’t open it yet. To share a library, use the OpenBook desktop app.',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {youUser: 'You’re signed in as {name}.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {youGuest: 'You’re browsing as a guest.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {loading: 'Loading members…'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {empty: 'No members yet. Invite someone above to get started.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {loadError: 'Couldn’t load members — {error}'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {retry: 'Try again'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {unavailable: 'This library’s server doesn’t support members yet.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {lockedTitle: 'Members are managed by admins'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {locked: 'Ask a library admin to invite you or change a role.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {lockedRoleOwner: 'You can’t change the owner’s role'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {lockedRoleSelf: 'You can’t change your own role here'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {lockedRemoveOwner: 'You can’t remove the owner'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {lockedRemoveSelf: 'You can’t remove yourself'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {inviteLabel: 'Invite a member'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {inviteHint: 'Enter an email address. An email invite is claimed when that person first signs in.'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {invitePlaceholder: 'name@example.com'} : {}),
    inviteRole: 'Role for the invite',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {invite: 'Invite'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {inviteError: 'Couldn’t invite — {error}'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {listLabel: 'Current members'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {roleAdmin: 'Admin'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {roleViewer: 'Viewer'} : {}),
    changeRole: 'Change role for {name}',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {statusActive: 'Active'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {statusInvited: 'Invited'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {statusSuspended: 'Suspended'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {you: 'You'} : {}),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {owner: 'Owner'} : {}),
    remove: 'Remove {name}',
    removeTitle: 'Remove {name}?',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {removeBody: 'They’ll lose their role on this library. An email invite can be re-sent later.'} : {}),
    removeConfirm: 'Remove',
    actionError: 'Couldn’t update member — {error}',
    // Delivery help (P0-2): inviting a member notifies no one. When the
    // library is published, give the owner the link to hand over and the
    // sign-in they must explain.
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {deliver: {
      hint: 'Invites aren’t emailed. Send people this library link — each opens it by signing in with the email you invited them as.',
      copy: 'Copy library link',
      copied: 'Copied',
    }} : {}),
  },
  provenance: {
    edited: 'Edited',
    editedBy: 'Edited by {name}',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {editedByVisitor: string} : {editedByVisitor: 'Edited by a visitor'}),
    justNow: 'just now',
    someone: 'someone',
    unverified: 'unverified identity',
  },
  admin: {
    title: 'Backups & data',
    description: 'Back up, restore, and export your library data.',
  },
  // Settings → Access. {device} is `mac` or `computer`.
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {visitors: Record<'question' | 'letChange' | 'opensComments' | 'opensForms' | 'dependLose' | 'dependOpen' | 'linkLater' | 'changeTitle' | 'nowExcept' | 'copyAddress' | 'nothing' | 'shared' | 'every' | 'nothingHint' | 'nothingAccounts' | 'nothingUnowned' | 'noLinks' | 'canRead' | 'now' | 'everyHint' | 'comment' | 'commentHint' | 'commentStill' | 'commentStillHint' | 'edit' | 'nothingAtAddress' | 'signInAt' | 'networkEvery' | 'networkShared' | 'accounts' | 'accountsHint' | 'checking' | 'unread' | 'elsewhere' | 'ownerOnly' | 'usual' | 'usualHint' | 'openTitle' | 'openAddress' | 'closeTitle' | 'closeLibrary' | 'linkAny' | 'linkOne' | 'linkMany' | 'followAny' | 'followOne' | 'followMany' | 'signedInAny' | 'signedInOne' | 'signedInMany' | 'thosePages' | 'everyAll' | 'everySome' | 'everyAny' | 'linkOpen' | 'addedOne' | 'addedMany' | 'addedAny' | 'membersReach' | 'appsReach' | 'accountsOpen' | 'allOpen' | 'allChange' | 'allLose' | 'lose' | 'loseToo' | 'loseComments' | 'accountsLose' | 'accountsLoseToo' | 'membersLose' | 'everybodyLoses' | 'membersOpen' | 'back' | 'saved' | 'changed' | 'notOffered' | 'stillClosed' | 'stillOpen' | 'gateUnknown' | 'gateBehind' | 'openLater' | 'failed' | 'signIn' | 'signInHint' | 'appsStopOne' | 'appsStopMany' | 'turnOn' | 'belongs' | 'addMember' | 'memberHint' | 'memberSend' | 'memberSendLater' | 'addFailed' | 'addFailedPlain' | 'removeBody' | 'removePages' | 'needsKnown', string> & {openHere: {mac: string; computer: string}; addressIs: {mac: string; computer: string}}} : {visitors: {
    question: 'People who aren’t signed in can open',
    nothing: 'Nothing',
    shared: 'Only pages shared by link',
    every: 'Every page',
    nothingHint: 'Members and people you added to a page can still sign in and open their pages.',
    nothingAccounts: 'So can anyone with an OpenBook account, for {pages}.',
    nothingUnowned: 'Until this library has an owner, anyone signed in can open and change every page.',
    noLinks: 'No page is shared by link yet.',
    canRead: 'They can read them and send forms on them.',
    now: '{pages} now.',
    everyHint: 'Except pages with a stricter setting of their own.',
    nowExcept: '{pages} now, except pages with a stricter setting of their own.',
    comment: 'They can also comment',
    commentHint: 'That includes suggesting changes.',
    commentStill: 'Comments without signing in are still on',
    commentStillHint: 'Nobody can use it at the web address while everyone signs in. It applies there again when the address is opened.',
    edit: 'They can also change pages',
    nothingAtAddress: 'Nothing at the web address',
    signInAt: 'Everyone signs in at {host}.',
    networkEvery: 'On this network, people who aren’t signed in can open every page.',
    networkShared: 'On this network, people who aren’t signed in can open the pages shared by link.',
    accounts: 'Nothing, but anyone with an OpenBook account opens every page',
    accountsHint: 'This comes from an older setting. Choose “Nothing” to close the pages to everyone but members.',
    checking: 'Checking who the web address lets in…',
    unread: 'OpenBook couldn’t check who the web address lets in. Until then, nothing can be opened here.',
    elsewhere: 'Its web address can ask everyone to sign in. That is set on the computer that keeps this library.',
    ownerOnly: 'Only the library’s owner can change this.',
    usual: 'New pages are open to',
    usualHint: 'Also applies to pages that follow the library.',
    openTitle: 'Let people reach {host} without signing in?',
    changeTitle: 'Let people change pages without signing in?',
    letChange: 'Let them change pages',
    opensComments: 'They can also comment there and suggest changes.',
    opensForms: 'Links to forms work there without signing in.',
    dependLose: 'Pages with a setting of their own can also follow this. People can lose those too.',
    dependOpen: 'Pages with a setting of their own can also follow this. Members can open those too.',
    openAddress: 'Open web address',
    closeTitle: 'Close this library to people who aren’t signed in?',
    closeLibrary: 'Close library',
    linkAny: 'the pages shared by link',
    linkOne: 'the 1 page shared by link',
    linkMany: 'the {pages} shared by link',
    followAny: 'the pages that follow the library',
    followOne: 'the 1 page that follows the library',
    followMany: 'the {pages} that follow the library',
    signedInAny: 'the pages set to “Anyone signed in”',
    signedInOne: 'the 1 page set to “Anyone signed in”',
    signedInMany: 'the {pages} set to “Anyone signed in”',
    thosePages: 'those pages',
    everyAll: 'Anyone can open all {pages}.',
    everySome: 'Anyone can open {pages} without signing in.',
    everyAny: 'Anyone can open every page without a stricter setting of its own, without signing in.',
    linkOpen: 'Anyone with the link can open {pages}.',
    linkLater: 'Pages you share by link later can be opened there without signing in.',
    addedOne: 'The 1 person you added to a page can open it at this address.',
    addedMany: 'The {n} people you added to pages can open them at this address.',
    addedAny: 'People you added to pages can open them at this address.',
    membersReach: 'Members of this library can open their pages at this address.',
    appsReach: 'Connected apps can use this address.',
    accountsOpen: 'Anyone with an OpenBook account can open {pages}.',
    allOpen: 'Anyone who can reach this library can open every page, without signing in.',
    allChange: 'Anyone who can reach this library can open and change every page, without signing in.',
    allLose: 'People who aren’t signed in can no longer open any page.',
    lose: 'People who aren’t signed in can no longer open {pages}.',
    loseToo: 'They can no longer open {pages}.',
    loseComments: 'They can no longer comment.',
    accountsLose: 'People with an OpenBook account who aren’t members can no longer open {pages}. Members and people you added keep them.',
    accountsLoseToo: 'People with an OpenBook account who aren’t members can no longer open {pages} either. Members and people you added keep them.',
    membersLose: 'Members can no longer open {pages}. Admins and people you added keep them.',
    everybodyLoses: 'Only admins and people you added can still open {pages}.',
    membersOpen: 'Members of this library can open {pages}.',
    back: 'The pages keep their own settings, so you can bring this back by choosing again.',
    saved: 'Saved.',
    changed: 'Something changed in the meantime. Check what holds now, then choose again.',
    notOffered: 'This can’t be chosen any more. What holds now is shown here.',
    stillClosed: 'The web address still asks everyone to sign in. Try again.',
    stillOpen: 'The web address still lets people in without signing in. Try again.',
    gateUnknown: 'OpenBook couldn’t check who the web address lets in now.',
    gateBehind: 'Nothing opens there without signing in. The web address hasn’t confirmed that it asks people to sign in, so they may see an error instead.',
    openLater: 'OpenBook can’t check the web address right now. Once it can, you can open more.',
    failed: 'OpenBook couldn’t save this. Check what holds now, then try again.',
    signIn: 'Everyone signs in at the web address',
    signInHint: 'Nobody reaches this library at {host} without signing in. Connected apps can’t use this address then.',
    appsStopOne: '1 connected app will stop working at this address.',
    appsStopMany: '{n} connected apps will stop working at this address.',
    turnOn: 'Turn on',
    belongs: 'This library belongs to {owner}.',
    addMember: 'Add a member',
    memberHint: 'Members can open every page that is open to members. Admins manage the library.',
    memberSend: 'Send {who} the library’s address. They sign in there with that email address.',
    memberSendLater: 'Once the web address is on, send it to {who}. They sign in there with that email address.',
    copyAddress: 'Copy address',
    addFailed: 'OpenBook couldn’t add them: {error}',
    addFailedPlain: 'OpenBook couldn’t add them. Try again in a moment.',
    removeBody: 'They can no longer open the pages that are open to members.',
    removePages: 'Pages you shared with them stay shared.',
    needsKnown: 'OpenBook couldn’t check who can open this library, so this network can’t be turned on now.',
    openHere: {mac: 'To turn this on, open this Mac’s library first.', computer: 'To turn this on, open this computer’s library first.'},
    addressIs: {mac: 'Open this library from other devices, and share pages. It works while this Mac is on.', computer: 'Open this library from other devices, and share pages. It works while this computer is on.'},
  }}),
  ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {access: Record<'title' | 'onlineUnread' | 'unchanged' | 'changeUnread' | 'failedAfter' | 'description' | 'mac' | 'computer' | 'manage' | 'manageGroup' | 'showAll' | 'off' | 'copy' | 'copied' | 'done' | 'tryAgain' | 'failed' | 'adminOnly' | 'signedOut' | 'outdated' | 'fromShare' | 'loading' | 'private' | 'privateNone' | 'privateOneApp' | 'privateApps' | 'online' | 'onlineHint' | 'connecting' | 'offline' | 'offlineNoInternet' | 'offlineRetry' | 'offlineSignIn' | 'browser' | 'browserHint' | 'openTo' | 'belongsTo' | 'belongsToHint' | 'belongsToOther' | 'addressWith' | 'addressWithOther' | 'you' | 'onePerson' | 'people' | 'everyone' | 'everyoneSignedIn' | 'oneForm' | 'forms' | 'oneApp' | 'apps' | 'peopleTitle' | 'youHere' | 'youLabel' | 'noAccount' | 'anyoneReaching' | 'owner' | 'wholeLibrary' | 'onePage' | 'pages' | 'canEditOnePage' | 'canEditPages' | 'canView' | 'canEdit' | 'canManage' | 'anyoneLink' | 'canAnswer' | 'formLink' | 'formPage' | 'formClosed' | 'inTrash' | 'appsTitle' | 'appsOff' | 'appsOffHint' | 'readOnly' | 'readWrite' | 'alsoWeb' | 'lastUsed' | 'justNow' | 'neverUsed' | 'editsWaitHint' | 'editsDirect' | 'directPages' | 'showPages' | 'webTitle' | 'webOff' | 'lanTitle' | 'lanDevices' | 'offlineStopped' | 'stillHere' | 'lanUnknownHint' | 'webIsOff' | 'webIsOffTitle' | 'elsewhereHint' | 'restElsewhere' | 'allReachingEdit' | 'allReachingView' | 'allSignedInEdit' | 'oneLink' | 'links' | 'noOwner' | 'commentSignedIn' | 'someInTrash' | 'someClosed' | 'suspended' | 'suspendedMember' | 'stillOnePage' | 'stillPages' | 'nothing' | 'onlyOpen' | 'anyoneSignedIn' | 'through' | 'anyoneFormLink' | 'anyoneFormPage' | 'linkedLibrary' | 'linkedLibraryHint' | 'webLater' | 'noApps' | 'editsWait' | 'editsDirectHint' | 'webOn' | 'webSignIn' | 'lanUnknown' | 'canComment' | 'memberPages' | 'defaultPages' | 'withAccount' | 'otherSignIns' | 'onlySignIns' | 'emailVia' | 'memberNoEmail' | 'personNoEmail' | 'inviteInvalid' | 'privateShared' | 'lanToo' | 'lanTitlePages' | 'lanTitleNone' | 'lanNone' | 'lanOpen', string>; computers: Record<'title' | 'yours' | 'every' | 'publicOnly' | 'active' | 'last' | 'never' | 'ownerAway' | 'removeBody' | 'withOne' | 'withMany' | 'too', string>} : {
    // Settings → Access → Computers: other computers that connect to this library directly.
    computers: {
      title: 'Computers',
      yours: 'Yours',
      every: 'Can open and change every page',
      publicOnly: 'Only public pages',
      active: 'Active now',
      last: 'Last connected {when}',
      never: 'Not connected yet',
      ownerAway: 'Can’t connect while the owner is signed out',
      removeBody: 'It can no longer open this library. To let it in again, connect it again.',
      withOne: 'On this {device} and 1 connected computer',
      withMany: 'On this {device} and {n} connected computers',
      too: 'Connected computers can open it too.',
    },
    access: {
      title: 'Access',
      description: 'Who and what can open this library.',
      mac: 'Mac',
      computer: 'computer',
      manage: 'Manage',
      manageGroup: 'Manage: {group}',
      showAll: 'Show all {n}',
      copy: 'Copy',
      copied: 'Copied',
      done: 'Done',
      tryAgain: 'Try again',
      failed: 'OpenBook couldn’t read who has access.',
      unchanged: 'You haven’t changed anything here.',
      adminOnly: 'Only the owner and admins can see who has access.',
      signedOut: 'You’re signed out, or your sign-in has ended. Sign in, then try again.',
      outdated: 'This library’s server is too old to show who has access. Update OpenBook there.',
      fromShare: 'See all access',
      loading: 'Checking who has access…',
      private: 'Only on this {device}',
      privateNone: 'Only you can open this library.',
      privateOneApp: 'You and 1 app can open this library.',
      privateApps: 'You and {n} apps can open this library.',
      online: 'On the web: {who}',
      onlineUnread: 'The web address is on',
      onlineHint: 'Works while OpenBook is open and this {device} is awake.',
      connecting: 'Connecting…',
      offline: 'Web address offline',
      offlineNoInternet: 'No internet connection. OpenBook reconnects by itself.',
      offlineRetry: 'OpenBook keeps trying to reconnect.',
      offlineSignIn: 'Sign in to your OpenBook account again to reconnect it.',
      changeUnread: 'OpenBook couldn’t check whether your change was made.',
      failedAfter: 'OpenBook couldn’t read who has access, so it can’t tell whether your change was made.',
      browser: 'Only in this browser',
      browserHint: 'Nobody else can open this library. To share it, use the OpenBook desktop app.',
      openTo: 'Open to: {who}',
      belongsTo: 'This library belongs to {owner}',
      belongsToHint: 'You’re using {me} right now. You can still open and manage the library on this {device}.',
      addressWith: 'Its web address stays with {owner}.',
      belongsToOther: 'This library belongs to another account',
      addressWithOther: 'Its web address stays with the other account.',
      you: 'you',
      onePerson: '1 person',
      people: '{n} people',
      everyone: 'everyone with the link',
      everyoneSignedIn: 'anyone signed in',
      oneForm: '1 form',
      forms: '{n} forms',
      oneApp: '1 app',
      apps: '{n} apps',
      peopleTitle: 'People',
      youHere: 'You, on this {device}',
      youLabel: 'You',
      noAccount: 'No account needed to use OpenBook here.',
      anyoneReaching: 'Everyone who can reach this server',
      owner: 'Owner',
      wholeLibrary: 'Whole library',
      onePage: '1 page',
      pages: '{n} pages',
      canEditOnePage: 'Can edit 1 page',
      canEditPages: 'Can edit {n} pages',
      canView: 'Can view',
      canEdit: 'Can edit',
      canManage: 'Can manage',
      anyoneLink: 'Anyone with the link',
      canAnswer: 'Can add answers',
      formLink: 'Anyone with the form’s link',
      formPage: 'Everyone who can open the page',
      formClosed: 'Closed for now',
      inTrash: 'In Trash',
      appsTitle: 'Connected apps',
      appsOff: 'App access is off',
      appsOffHint: 'These apps can open the library again when you turn it on.',
      readOnly: 'Read only',
      readWrite: 'Read & write',
      alsoWeb: 'Also over the web',
      lastUsed: 'Last used {when}',
      justNow: 'just now',
      neverUsed: 'Not used yet',
      editsWaitHint: 'Read & write apps create new pages and rows right away.',
      editsDirect: 'Changes to pages happen right away',
      directPages: 'Pages apps can change right away',
      showPages: 'Show',
      webTitle: 'Web address',
      webOff: 'Open this library from your other devices, and share it.',
      lanTitle: 'This network',
      offlineStopped: 'It isn’t reconnecting by itself. See “Web address” below.',
      stillHere: 'The library still opens on this {device}.',
      lanUnknownHint: 'Couldn’t check whether other devices on this network can connect.',
      webIsOff: 'The web address is off.',
      webIsOffTitle: 'Web address off',
      elsewhereHint: 'The web address and this network are set on the computer that keeps this library.',
      restElsewhere: 'Who else has access is shown only on the computer that keeps this library.',
      allReachingEdit: 'everyone who can reach this server (can edit)',
      allReachingView: 'everyone who can reach this server (can view)',
      allSignedInEdit: 'anyone signed in (can edit)',
      oneLink: '1 page shared by link',
      links: '{n} pages shared by link',
      noOwner: 'This library has no owner yet.',
      commentSignedIn: 'Can comment once signed in',
      someInTrash: '{n} in Trash',
      someClosed: '{n} closed',
      suspended: 'Suspended',
      suspendedMember: 'Suspended as a member',
      stillOnePage: 'still has 1 page',
      stillPages: 'still has {n} pages',
      nothing: 'Can’t open anything',
      onlyOpen: 'Only what’s open to everyone',
      anyoneSignedIn: 'Anyone signed in',
      through: 'With an account from {list}',
      anyoneFormLink: 'Anyone with a form’s link',
      anyoneFormPage: 'Anyone who can open a page with a form',
      linkedLibrary: 'Members also come from a linked library',
      linkedLibraryHint: 'People added or removed there change this list after the next sync.',
      webLater: 'Over the web once the address is on',
      noApps: 'No app is connected.',
      editsWait: 'Changes to existing pages wait for review',
      editsDirectHint: 'Read & write apps change pages without review, except pages set to wait for it.',
      privateShared: 'Others can open what you shared once the web address is on. This network shows only the pages that anyone with the link can open.',
      lanToo: 'Anyone on this network can open {pages}.',
      lanTitlePages: 'Anyone on this network can open {pages}',
      lanTitleNone: 'Open to this network, but no page opens there',
      lanNone: 'On, but no page is open to anyone with the link',
      canComment: 'Can comment',
      memberPages: 'Pages shared with all members',
      defaultPages: 'Every page, unless a page says otherwise',
      withAccount: 'With an OpenBook account',
      otherSignIns: 'Sign-ins from {list} also count.',
      onlySignIns: 'Only sign-ins from {list} count.',
      emailVia: '{service} confirms who can accept an email invitation.',
      memberNoEmail: 'Member without an email address',
      personNoEmail: 'Person without an email address',
      inviteInvalid: 'Invitation no longer valid',
    },
  }),
  agents: {
    title: 'Agent access',
    description: 'Personal access tokens give an AI agent or MCP client scoped, revocable access to this library over HTTP.',
    unavailable: 'Agent tokens run on the desktop app or a connected server — not in the browser.',
    // Shown when a confirmed non-admin reaches this admin-only tab (SET2-10).
    adminOnly: 'This tab is available to library admins.',
    enableTitle: 'Enable agent API',
    enableHint: 'Off by default — nothing is exposed until you turn it on. While off, agent tokens don’t authenticate and none can be created.',
    remoteTitle: 'Allow remote MCP',
    remoteHint: __OB_SAFE_EXPORT_VIEWER__
      ? 'Off by default. Remote tokens reach only the /api/mcp endpoint, over the public web: agents can read what the token’s user can read and file suggestions and comments — never share, export, administer, or edit directly. Turning this on doesn’t publish your site.'
      : 'Off by default. Remote tokens reach only the /api/mcp endpoint, over the public web. Agents can read what the token’s user can read. With write access they can also comment, suggest, create pages, and edit directly where “{edits}” allows it. They can never share, export, or administer. Turning this on doesn’t give your library a web address.',
    remoteBadge: 'Remote',
    remoteScopeLabel: 'Remote access',
    remoteScopeLocal: 'Local only',
    remoteScopeRemote: 'Remote (over the web)',
    remoteExpiryNote: 'Remote tokens must expire (30 days by default, 90 days maximum).',
    createTitle: 'Create a token',
    nameLabel: 'Name',
    namePlaceholder: 'e.g. Claude Desktop',
    scopeLabel: 'Scope',
    scopeRead: 'Read only',
    scopeWrite: __OB_SAFE_EXPORT_VIEWER__
      ? 'Read & write (writes become suggestions)'
      : 'Read & write',
    expiryLabel: 'Expires',
    expiry90: 'In 90 days',
    expiry30: 'In 30 days',
    expiryNever: 'Never',
    expiryNeverWarn: 'A token that never expires can only be shut off by revoking it. Prefer an expiry.',
    createButton: 'Create token',
    creating: 'Creating…',
    revealTitle: 'Copy your new token now',
    revealHint: 'This is the only time the full token is shown — store it securely.',
    copy: 'Copy', // unused in the app; exported pages keep their bytes
    copied: 'Copied',
    revealDone: 'Done',
    listTitle: 'Active tokens',
    empty: 'No agent tokens yet.',
    expiresOn: 'Expires {date}',
    neverExpires: 'No expiry',
    lastUsed: 'Last used {date}',
    neverUsed: 'Never used',
    revokedLabel: 'Revoked',
    revoke: 'Revoke',
    revokeConfirmTitle: 'Revoke this token?',
    revokeConfirmBody: 'Any agent using it will immediately lose access. This cannot be undone.',
    revokeConfirmButton: 'Revoke',
    capNote: 'Up to 25 tokens per library.',
    // Local MCP connector setup (STAB-5). Shown on the desktop app; the command is
    // available only while the agent API is on.
    localMcpTitle: 'Local MCP connector',
    localMcpHint: __OB_SAFE_EXPORT_VIEWER__
      ? 'Create a token below, then paste it into <token> in this command.'
      : 'OpenBook gives you one finished command with a token in it.',
    localMcpScopes: __OB_SAFE_EXPORT_VIEWER__
      ? 'Read-only tokens use read tools only. Writes need write scope and land as suggestions unless Agent edits (or a page\'s override) is Direct.'
      : 'Read only can’t change anything. Read & write creates new pages and rows right away. Changes to existing pages wait as suggestions, unless “{edits}” or the page itself is set to “{direct}”.',
    localMcpPortWarn: __OB_SAFE_EXPORT_VIEWER__
      ? 'Register this only while OpenBook is running — the token goes to whatever is answering on 127.0.0.1:4319.'
      : 'Keep OpenBook open while you use it: when OpenBook is closed, another program on this computer could receive the token. The command always connects to the library on this computer, even when you have another one open.',
    localMcpFollowsDefault: 'The connector always talks to your default local library, even if you switch libraries in the app.', // unused in the app, like the next line
    localMcpDisabled: 'Enable the agent API to use the connector.',
    localMcpCopy: 'Copy command',
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as Record<
      'setupTitle' | 'setupHint' | 'tokenHidden' | 'otherApp' | 'otherAppHint' | 'addressLabel' | 'copyAddress' | 'tokenLabel' | 'copyToken' | 'waiting' | 'waitingHint' | 'waitingHintOther' | 'firstRequest' | 'firstRequestHint' | 'noRequest' | 'noRequestSession' | 'noRequestMissing' | 'noRequestExists' | 'noRequestOther' | 'remoteAddress' | 'remoteNoAddress' | 'remoteOffline' | 'remoteClosed' | 'remoteUnread' | 'connectTitle' | 'connectOff' | 'createCommand' | 'tokenIsKey' | 'commandExists' | 'tokenExists' | 'canRead' | 'canWrite' | 'commandKeepsToken' | 'otherLibrary' | 'setupRevoked' | 'setupRevokedHint' | 'webPagesTitle' | 'webPagesRisk' | 'webPagesLimits' | 'webPagesNone' | 'webPagesServerOff' | 'webPagesUnread' | 'webPagesList' | 'webPagesListHint' | 'webPagesEmpty' | 'webPagesRedirected' | 'webPagesCut' | 'webPagesOn' | 'webPagesOff' | 'webPagesMore',
      string> : {
      // What to do with a token just created: the finished command, the wait for the first
      // request, and help when none arrives.
      setupTitle: 'Paste this in Terminal to connect Claude Code',
      setupHint: 'It’s complete and works from every folder. The token in it is shown only this once.',
      tokenHidden: 'The token is hidden now. You can still copy it until you click {done}.',
      otherApp: 'Another app',
      otherAppHint: 'For an app that supports MCP over HTTP with a token.',
      addressLabel: 'Address',
      copyAddress: 'Copy address',
      tokenLabel: 'Token',
      copyToken: 'Copy token',
      waiting: 'Waiting for the first request from {name}…',
      waitingHint: 'Start a new Claude Code session, then ask: “What’s in my OpenBook library?”',
      waitingHintOther: 'Restart the app, then ask it: “What’s in my OpenBook library?”',
      firstRequest: '{name} made its first request.',
      firstRequestHint: 'You can revoke its token below at any time.',
      noRequest: 'No request from {name} yet. OpenBook is still waiting.',
      noRequestSession: 'Start a new session. One that is already open doesn’t see OpenBook.',
      noRequestMissing: 'If Terminal says “command not found”, install Claude Code first, then run the command again.',
      noRequestExists: 'If it says that openbook already exists, run “{command}”, then the command again.',
      noRequestOther: 'Check the address and the token in the app, then restart it.',
      remoteAddress: 'Address for remote apps',
      remoteNoAddress: 'Remote apps need your library’s web address, and it’s off. Turn on “{toggle}” under “{tab}” first.',
      remoteClosed: 'Remote apps can’t use this address while “{setting}” is on. You can change that under “{tab}”.',
      remoteOffline: 'Your library’s web address is offline right now, so remote apps can’t reach it. You can check it under “{tab}”.',
      remoteUnread: 'OpenBook couldn’t check who this address lets in. Remote apps can use it only while “{setting}” under “{tab}” is off.',
      commandKeepsToken: 'The command contains the token. Claude Code keeps it in its settings, and Terminal may keep it in its history.',
      otherLibrary: 'This token works only for the library you have open, at {address}. OpenBook gives finished commands only for the library on this computer.',
      connectTitle: 'Connect Claude Code or another app',
      connectOff: 'Turn on “{toggle}” first.',
      createCommand: 'Create command',
      tokenIsKey: 'A token is a key that lets one app use this library.',
      commandExists: 'You already created a token for {name}. If Claude Code still has OpenBook set up, run “{command}” first. Otherwise the new command says that openbook already exists.',
      tokenExists: '{name} already has a token. Revoke it below if you no longer need it.',
      canRead: 'It can read your pages.',
      canWrite: 'It can read and change pages.',
      setupRevoked: 'The token for {name} was revoked.',
      setupRevokedHint: 'It no longer works. To connect, create a new one.',
      // Which apps may save web pages, and the addresses that they asked for.
      webPagesTitle: 'Save web pages',
      webPagesRisk: 'When this is on, an app that connects over the web can ask this library to open a web address and save the page. The address can contain text, so an app that was tricked, for example by something it read, can use this to send text from your library to any website.',
      webPagesLimits: 'Each app can ask for {hour} pages an hour and {day} a day. Tokens with “{local}” and “{write}” can save web pages without this switch.',
      webPagesNone: 'There is no token with “{remote}” and “{write}” yet.',
      webPagesServerOff: 'Saving web pages is turned off on this server. Switches that are on do nothing until it is turned on there.',
      webPagesUnread: 'The list couldn’t be loaded: {error}',
      webPagesList: 'Requested addresses',
      webPagesListHint: 'Addresses are listed even if nothing was saved. Pictures aren’t listed.',
      webPagesEmpty: 'No app has asked for a web page yet.',
      webPagesRedirected: 'Redirected here',
      webPagesCut: 'Shortened: the address was longer',
      webPagesOn: 'Turned on for {name}',
      webPagesOff: 'Turned off for {name}',
      webPagesMore: 'Show more',
    }),
  },
  agentEdits: {
    title: 'Agent edits',
    description: 'How agents change your pages — MCP clients and the built-in AI alike. This is the library-wide default; any page can override it in its Customise pane.',
    modeLabel: 'When an agent edits a page',
    // The honest tradeoff: Direct writes land immediately with no review step; every
    // edit is still attributed in the page’s history, and a page can override this.
    modeHint: __OB_SAFE_EXPORT_VIEWER__
      ? 'Suggest holds every agent change as a suggestion for you to accept or reject. Direct lets agents edit pages immediately — every edit is still attributed in the page’s history.'
      : 'Suggest holds every change to an existing page as a suggestion for you to accept or reject. Direct lets agents edit pages immediately — every edit is still attributed in the page’s history.',
    modeSuggest: 'Suggest edits for review',
    modeDirect: 'Edit pages directly',
    ownerLocked: 'Only the library owner can change how agents edit.',
    saveError: 'Couldn’t save the agent-edits setting: {error}',
  },
  ledgerAutoExport: {
    title: 'Ledger auto-export',
    description: 'Keep your books on disk, always: after every ledger change the server rewrites a canonical postings CSV at a file path you choose. Off by default — nothing is written until you turn it on.',
    toggleLabel: 'Write the books to a file after every change',
    toggleHint: 'Insurance for your ledger: the CSV is rewritten atomically (debounced) so a complete, tool-readable copy of the books always exists — even if this app never opens again. Enter a file path below first.',
    pathLabel: 'Export file path',
    pathHint: 'An absolute path on the SERVER, inside its allowed export folder — by default the “exports” folder in the server’s data directory. A path outside that fence is refused.',
    pathPlaceholder: '/path/to/data/exports/ledger.csv',
    save: 'Save path',
    ownerLocked: 'Only the library owner can change the auto-export target.',
    saveError: 'Couldn’t save the auto-export setting: {error}',
  },
  aiUsage: {
    usageTitle: 'AI usage',
    usageHint: 'Token and cost attribution for every hosted model call on this library. Visible to admins only.',
    empty: 'No AI usage recorded yet. Usage is logged the first time a hosted model runs.',
    totalCalls: 'Calls',
    totalInput: 'Input tokens',
    totalOutput: 'Output tokens',
    totalCost: 'Total cost',
    tableLabel: 'Recent AI usage',
    shownOfTotal: 'Showing the latest {shown} of {total} calls.',
    colTime: 'Time',
    colUser: 'User',
    colModel: 'Model',
    colInput: 'Input',
    colOutput: 'Output',
    colCost: 'Cost',
    pricingTitle: 'Model pricing',
    pricingHint: 'Price per million tokens used to compute cost. Edited values override the shipped defaults. Clear a price to fall back to its default.',
    inputPerMtok: 'Input $/Mtok',
    outputPerMtok: 'Output $/Mtok',
    inputPriceFor: 'Input price per million tokens for {model}',
    outputPriceFor: 'Output price per million tokens for {model}',
    overridden: 'overridden',
    savePricing: 'Save pricing',
    retentionTitle: 'Usage retention',
    retentionHint: 'How long usage rows are kept before the hourly sweep trashes them.',
    retentionLabel: 'Retention (days)',
    saveRetention: 'Save retention',
    saved: 'Saved',
  },
  database: {
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {table: {
      rowActions: string;
      expandChildren: string;
      collapseChildren: string;
      reorder: string;
      selectRow: string;
      addChild: string;
      openRow: string;
      openSplit: string;
      selected: string;
      setProperty: string;
      clearValue: string;
      clearSelection: string;
      selectAll: string;
      newerRequired: string;
      updateHint: string;
      searchRows: string;
      blankRow: string;
      deleteTemplate: string;
      oneRow: string;
      rows: string;
      visibleRows: string;
      exportCsv: string;
      importCsv: string;
      expiryMenu: string;
      expiryTitle: string;
      expiryHint: string;
      enableExpiry: string;
      expiryDays: string;
      expiryDaysLabel: string;
      measureFrom: string;
      lastEdited: string;
      untitled: string;
      total: string;
      configure: string;
      configureHint: string;
      showProperty: string;
      hideProperty: string;
      hiddenHint: string;
      shownHint: string;
      groupFor: string;
      noGroup: string;
      groups: string;
      showGroup: string;
      hideGroup: string;
      groupHidden: string;
      groupShown: string;
      groupStillInTables: string;
      groupName: string;
      deleteGroup: string;
      hide: string;
      hiddenCount: string;
    }} : {
      table: {
        rowActions: 'Row actions',
        expandChildren: 'Expand sub-items',
        collapseChildren: 'Collapse sub-items',
        reorder: 'Drag to reorder',
        selectRow: 'Select row',
        addChild: 'Add sub-item',
        openRow: 'Open row',
        openSplit: 'Open in split',
        selected: '{count} selected',
        setProperty: 'Set property',
        clearValue: 'Clear value',
        clearSelection: 'Clear',
        selectAll: 'Select all rows',
        newerRequired: 'A newer client is required to show this view.',
        updateHint: 'Update OpenBook to view or edit this database layout.',
        searchRows: 'Search rows',
        blankRow: 'Blank row',
        deleteTemplate: 'Delete template {name}',
        oneRow: '{count} row',
        rows: '{count} rows',
        visibleRows: '{count} of {total}',
        exportCsv: 'Export CSV',
        importCsv: 'Import CSV',
        expiryMenu: 'Auto-expiry…',
        expiryTitle: 'Auto-expiry',
        expiryHint: 'Automatically move rows in this database older than the chosen age to the trash, where they stay restorable until the trash is emptied. Applies to the whole database, not just this view. Checked about once an hour. Off by default.',
        enableExpiry: 'Enable auto-expiry',
        expiryDays: 'Expire rows older than (days)',
        expiryDaysLabel: 'Expire rows older than, in days',
        measureFrom: 'Measure age from',
        lastEdited: 'Last edited',
        untitled: 'Untitled database',
        total: 'Total {value}',
        configure: 'Configure properties',
        configureHint: 'Show, hide & group properties',
        showProperty: 'Show {name}',
        hideProperty: 'Hide {name}',
        hiddenHint: 'Hidden — click to show',
        shownHint: 'Shown — click to hide',
        groupFor: 'Group for {name}',
        noGroup: 'No group',
        groups: 'Groups',
        showGroup: 'Show group {name}',
        hideGroup: 'Hide group {name}',
        groupHidden: 'Group hidden — click to show',
        groupShown: 'Group shown — click to hide',
        groupStillInTables: 'Hidden groups still show in tables.',
        groupName: 'Group name',
        deleteGroup: 'Delete group {name}',
        hide: 'Hide',
        hiddenCount: '{count} hidden',
      },
    }),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {options: {
      shortBar: string;
      shortPie: string;
      relatedDatabase: string;
      pickADatabase: string;
      relationCardinality: string;
      addColumn: string;
      addAColumn: string;
      newProperty: string;
      propertyName: string;
      propertyType: string;
      optionsCommaSeparated: string;
      exportedCellName: string;
      numberFormat: string;
      endDate: string;
      description: string;
      addPropertyToGroup: string;
      addProperty: string;
      referenceOtherColumnsByName: string;
      orABareWordUse: string;
      optionColor: string;
      options: string;
      reorderOption: string;
      statusGroup: string;
      removeOption: string;
      newOption: string;
      addOption: string;
      rollup: string;
      relation: string;
      title: string;
      propertyOptions: string;
      twoWayLinkEditsSync: string;
      addATwoWay: string;
      exportedCellNameHint: string;
      includeTime: string;
      display: string;
      dateDisplay: string;
      absolute: string;
      relative: string;
      idPrefix: string;
      idPrefixHint: string;
      showNumberAs: string;
      showAs: string;
      barTarget: string;
      valueThatFillsTheBar: string;
      maxStars: string;
      twoWayEditsSyncTo: string;
      related: string;
      makeTwoWay: string;
      descriptionHint: string;
      left: string;
      right: string;
      value: string;
      removeCondition: string;
      removeGroup: string;
      condition: string;
      group: string;
      filter: string;
      sort: string;
      removeSort: string;
      addSort: string;
      ruleProperty: string;
      ruleOperator: string;
      ruleValue: string;
      ruleColour: string;
      removeRule: string;
      colorRules: string;
      addRule: string;
      customLabel: string;
      metricLabel: string;
      targetGoal: string;
      metricTarget: string;
      removeMetric: string;
      addMetric: string;
      removeFilter: string;
      advanced: string;
      clearAll: string;
      flipSortDirection: string;
      addView: string;
      subItems: string;
      groupBy: string;
      subGroupBy: string;
      fields: string;
      properties: string;
      viewOptions: string;
      viewName: string;
      layout: string;
      collapseEmptyGroups: string;
      locationProperty: string;
      geocodeAddress: string;
      none: string;
      letsYouLookUpCoordinates: string;
      clusterMarkers: string;
      measure: string;
      of: string;
      breakDownBy: string;
      stacked: string;
      endDateHint: string;
      sameAsStart: string;
      dependencies: string;
      cardCover: string;
      cardSize: string;
      small: string;
      medium: string;
      large: string;
      colorBy: string;
      addMetricCard: string;
      clearFiltersSorts: string;
      duplicate: string;
      any: string;
      ascending: string;
      descending: string;
      rows: string;
      name: string;
      and: string;
      or: string;
      subItemsHint: string;
      startDate: string;
      dateProperty: string;
      text: string;
      number: string;
      rating: string;
      select: string;
      multiSelect: string;
      status: string;
      checkbox: string;
      date: string;
      email: string;
      phone: string;
      location: string;
      filesMedia: string;
      relationHint: string;
      dependency: string;
      person: string;
      verification: string;
      createdTime: string;
      lastEditedTime: string;
      uniqueId: string;
      formula: string;
      expression: string;
      showOriginal: string;
      checked: string;
      percentChecked: string;
      plain: string;
      integer: string;
      decimal: string;
      percent: string;
      dollar: string;
      euro: string;
      pound: string;
      yen: string;
      rupee: string;
      bar: string;
      ring: string;
      table: string;
      board: string;
      gallery: string;
      list: string;
      calendar: string;
      timeline: string;
      map: string;
      graph: string;
      form: string;
      manyMany: string;
      oneMany: string;
      oneOne: string;
      countAll: string;
      countEmpty: string;
      countFilled: string;
      percentEmpty: string;
      percentFilled: string;
      is: string;
      isNot: string;
      contains: string;
      doesNotContain: string;
      startsWith: string;
      endsWith: string;
      isBefore: string;
      isAfter: string;
      isOnOrBefore: string;
      isOnOrAfter: string;
      isToday: string;
      isThisWeek: string;
      isInThePastWeek: string;
      isInTheNextWeek: string;
      isThisMonth: string;
      isEmpty: string;
      isNotEmpty: string;
      isChecked: string;
      isUnchecked: string;
      toDo: string;
      inProgress: string;
      complete: string;
      barChart: string;
      pieChart: string;
    }} : {
      options: {
        shortBar: 'Bar',
        shortPie: 'Pie',
        relatedDatabase: 'Related database',
        pickADatabase: 'Pick a database…',
        relationCardinality: 'Relation cardinality',
        addColumn: 'Add column',
        addAColumn: 'Add a column',
        newProperty: 'New property',
        propertyName: 'Property name',
        propertyType: 'Property type',
        optionsCommaSeparated: 'Options, comma separated',
        exportedCellName: 'Exported cell name (e.g. total)',
        numberFormat: 'Number format',
        endDate: 'End date (range)',
        description: 'Description (optional)',
        addPropertyToGroup: 'Add property to {group}',
        addProperty: 'Add property',
        referenceOtherColumnsByName: 'Reference other columns by name:',
        orABareWordUse: 'or a bare word. Use',
        optionColor: 'Option color',
        options: 'Options',
        reorderOption: 'Reorder option',
        statusGroup: 'Status group',
        removeOption: 'Remove option',
        newOption: 'New option…',
        addOption: 'Add option',
        rollup: 'Rollup',
        relation: 'Relation',
        title: 'Title',
        propertyOptions: 'Property options',
        twoWayLinkEditsSync: 'Two-way link — edits sync to the related database.',
        addATwoWay: 'Add a two-way (reverse) link',
        exportedCellNameHint: 'Exported cell name',
        includeTime: 'Include time',
        display: 'Display',
        dateDisplay: 'Date display',
        absolute: 'Absolute (Jun 12, 2026)',
        relative: 'Relative (In 3 days)',
        idPrefix: 'ID prefix (e.g. TASK)',
        idPrefixHint: 'ID prefix',
        showNumberAs: 'Show number as',
        showAs: 'Show as',
        barTarget: 'Bar target (100%)',
        valueThatFillsTheBar: 'Value that fills the bar',
        maxStars: 'Max stars',
        twoWayEditsSyncTo: 'Two-way · edits sync to',
        related: 'related',
        makeTwoWay: 'Make two-way',
        descriptionHint: 'Description',
        left: 'Left',
        right: 'Right',
        value: 'value',
        removeCondition: 'Remove condition',
        removeGroup: 'Remove group',
        condition: 'Condition',
        group: 'Group',
        filter: 'Filter',
        sort: 'Sort',
        removeSort: 'Remove sort',
        addSort: 'Add sort',
        ruleProperty: 'Rule property',
        ruleOperator: 'Rule operator',
        ruleValue: 'Rule value',
        ruleColour: 'Rule colour',
        removeRule: 'Remove rule',
        colorRules: 'Color rules',
        addRule: 'Add rule',
        customLabel: 'Custom label (optional)',
        metricLabel: 'Metric label',
        targetGoal: 'Target / goal (optional)',
        metricTarget: 'Metric target',
        removeMetric: 'Remove metric',
        addMetric: 'Add metric',
        removeFilter: 'Remove filter',
        advanced: 'advanced',
        clearAll: 'Clear all',
        flipSortDirection: 'Flip sort direction',
        addView: 'Add view',
        subItems: 'Sub-items (parent)',
        groupBy: 'Group by',
        subGroupBy: 'Sub-group by',
        fields: 'Fields',
        properties: 'Properties',
        viewOptions: 'View options',
        viewName: 'View name',
        layout: 'Layout',
        collapseEmptyGroups: 'Collapse empty groups',
        locationProperty: 'Location property',
        geocodeAddress: 'Geocode address (optional)',
        none: 'None',
        letsYouLookUpCoordinates: 'Lets you look up coordinates from an address column on demand (a network call).',
        clusterMarkers: 'Cluster markers',
        measure: 'Measure',
        of: 'Of',
        breakDownBy: 'Break down by',
        stacked: '100% stacked',
        endDateHint: 'End date',
        sameAsStart: 'Same as start (or range end)',
        dependencies: 'Dependencies',
        cardCover: 'Card cover',
        cardSize: 'Card size',
        small: 'Small',
        medium: 'Medium',
        large: 'Large',
        colorBy: 'Color by',
        addMetricCard: 'Add metric card',
        clearFiltersSorts: 'Clear filters & sorts',
        duplicate: 'Duplicate',
        any: 'Any',
        ascending: 'Ascending',
        descending: 'Descending',
        rows: 'Rows',
        name: 'Name',
        and: 'And',
        or: 'Or',
        subItemsHint: 'Sub-items',
        startDate: 'Start date',
        dateProperty: 'Date property',
        text: 'Text',
        number: 'Number',
        rating: 'Rating',
        select: 'Select',
        multiSelect: 'Multi-select',
        status: 'Status',
        checkbox: 'Checkbox',
        date: 'Date',
        email: 'Email',
        phone: 'Phone',
        location: 'Location',
        filesMedia: 'Files & media',
        relationHint: 'Relation (link pages)',
        dependency: 'Dependency (link rows)',
        person: 'Person',
        verification: 'Verification',
        createdTime: 'Created time',
        lastEditedTime: 'Last edited time',
        uniqueId: 'Unique ID',
        formula: 'Formula',
        expression: 'Expression (exported cell)',
        showOriginal: 'Show original',
        checked: 'Checked',
        percentChecked: 'Percent checked',
        plain: 'Plain',
        integer: 'Integer (1,234)',
        decimal: 'Decimal (1,234.00)',
        percent: 'Percent (12%)',
        dollar: 'Dollar ($)',
        euro: 'Euro (€)',
        pound: 'Pound (£)',
        yen: 'Yen (¥)',
        rupee: 'Rupee (₹)',
        bar: 'Bar',
        ring: 'Ring',
        table: 'Table',
        board: 'Board',
        gallery: 'Gallery',
        list: 'List',
        calendar: 'Calendar',
        timeline: 'Timeline',
        map: 'Map',
        graph: 'Graph',
        form: 'Form',
        manyMany: 'Many ↔ many (n:n)',
        oneMany: 'One ↔ many (1:n)',
        oneOne: 'One ↔ one (1:1)',
        countAll: 'Count all',
        countEmpty: 'Count empty',
        countFilled: 'Count filled',
        percentEmpty: 'Percent empty',
        percentFilled: 'Percent filled',
        is: 'is',
        isNot: 'is not',
        contains: 'contains',
        doesNotContain: 'does not contain',
        startsWith: 'starts with',
        endsWith: 'ends with',
        isBefore: 'is before',
        isAfter: 'is after',
        isOnOrBefore: 'is on or before',
        isOnOrAfter: 'is on or after',
        isToday: 'is today',
        isThisWeek: 'is this week',
        isInThePastWeek: 'Today and the previous 7 days',
        isInTheNextWeek: 'Next 7 days starting tomorrow',
        isThisMonth: 'is this month',
        isEmpty: 'is empty',
        isNotEmpty: 'is not empty',
        isChecked: 'is checked',
        isUnchecked: 'is unchecked',
        toDo: 'To-do',
        inProgress: 'In progress',
        complete: 'Complete',
        barChart: 'Bar chart',
        pieChart: 'Pie chart',
      },
    }),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {views: {
      empty: string;
      matches: string;
      back: string;
      link: string;
      linkTitle: string;
      add: string;
      unlinked: string;
      none: string;
      noData: string;
      close: string;
      noRows: string;
      bar: string;
      pie: string;
      sunburst: string;
      measure: string;
      depends: string;
      dependsOne: string;
      coordinates: string;
      loadingMap: string;
      unplaced: string;
      placed: string;
      noAddresses: string;
      lookUp: string;
      geocode: string;
      geocoding: string;
      scale: string;
      day: string;
      week: string;
      month: string;
      quarter: string;
      year: string;
      reorder: string;
      expand: string;
      collapse: string;
      move: string;
      place: string;
      addItem: string;
      undated: string;
      reschedule: string;
    }} : {
      views: {
        empty: 'No databases yet — create one first.',
        matches: 'No matching databases.',
        back: '← Back',
        link: 'Link existing database',
        linkTitle: 'Link an existing database',
        add: 'Add a database',
        unlinked: 'No database linked',
        none: 'No properties',
        noData: 'No data to chart.',
        close: 'Close drill-down',
        noRows: 'No rows.',
        bar: 'Bar chart',
        pie: 'Pie chart',
        sunburst: 'Sunburst chart',
        measure: '{verb} of {name}',
        depends: 'depends on {count} rows',
        dependsOne: 'depends on {count} row',
        coordinates: 'No rows have coordinates yet. Set the {name} property on a row (or geocode an address below) to place it on the map.',
        loadingMap: 'Loading map',
        unplaced: 'Unplaced ({count})',
        placed: 'Placed {placed} of {count}.',
        noAddresses: 'No addresses could be resolved.',
        lookUp: 'Look up coordinates from {name} (a network call)',
        geocode: 'Geocode {name}',
        geocoding: 'Geocoding…',
        scale: 'Timeline scale',
        day: 'Daily',
        week: 'Weekly',
        month: 'Monthly',
        quarter: 'Quarterly',
        year: 'Yearly',
        reorder: 'Reorder {name} band',
        expand: 'Expand {name} band',
        collapse: 'Collapse {name} band',
        move: 'Drag {name} to another band',
        place: 'Click to schedule',
        addItem: 'Click to add a new item here',
        undated: 'No rows have a date yet — click anywhere on the timeline to add one.',
        reschedule: '{name} — drag to reschedule',
      },
    }),
    ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {board: {
      name: string;
      rename: string;
      empty: string;
      noParent: string;
      all: string;
      renameHint: string;
      pageHint: string;
      renamePage: string;
      noColour: string;
      colourHint: string;
      colour: string;
      expand: string;
      collapse: string;
      collapseAll: string;
      expandAll: string;
      delete: string;
      row: string;
      add: string;
      newGroup: string;
      newName: string;
      count: string;
      values: string;
      unique: string;
      sum: string;
      average: string;
      min: string;
      max: string;
      range: string;
      median: string;
      property: string;
      summaryProperty: string;
      rows: string;
      calculate: string;
      calculation: string;
      expandColumn: string;
      collapseColumn: string;
      reorderLane: string;
      expandLane: string;
      collapseLane: string;
      today: string;
      previous: string;
      next: string;
      addOn: string;
    }} : {
      board: {
        name: 'Group name…',
        rename: 'Rename group',
        empty: 'No value',
        noParent: 'No parent',
        all: 'All',
        renameHint: 'Only option or linked-page groups can be renamed',
        pageHint: 'Renames the linked page everywhere',
        renamePage: 'Rename page',
        noColour: 'Linked page groups have no colour',
        colourHint: 'Only option groups have a colour',
        colour: 'Change colour',
        expand: 'Expand group',
        collapse: 'Collapse group',
        collapseAll: 'Collapse all',
        expandAll: 'Expand all',
        delete: 'Delete group',
        row: 'New row',
        add: 'New',
        newGroup: 'New group',
        newName: 'New group name',
        count: 'Count',
        values: 'Count values',
        unique: 'Count unique',
        sum: 'Sum',
        average: 'Average',
        min: 'Min',
        max: 'Max',
        range: 'Range',
        median: 'Median',
        property: 'Property',
        summaryProperty: 'Summary property',
        rows: 'Rows (count)',
        calculate: 'Calculate',
        calculation: 'Summary calculation',
        expandColumn: 'Expand {name} column',
        collapseColumn: 'Collapse {name} column',
        reorderLane: 'Reorder {name} lane',
        expandLane: 'Expand {name} lane',
        collapseLane: 'Collapse {name} lane',
        today: 'Today',
        previous: 'Previous month',
        next: 'Next month',
        addOn: 'Add on {date}',
      },
    }),
    empty: {
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {noRows: string; addRow: string; noMatches: string; hiddenBySearch: string; hiddenByFilters: string; hiddenByBoth: string; clearSearch: string; clearFilters: string; clearBoth: string; filtersCleared: string} : {
        noRows: 'No rows yet',
        addRow: 'New row',
        noMatches: 'No rows match',
        hiddenBySearch: 'Rows hidden by search: {count}',
        hiddenByFilters: 'Rows hidden by filters: {count}',
        hiddenByBoth: 'Rows hidden by search and filters: {count}',
        clearSearch: 'Clear search',
        clearFilters: 'Clear filters',
        clearBoth: 'Clear search and filters',
        filtersCleared: 'Filters cleared',
      }),
      noGroups: 'No groups yet.',
      noConditions: 'No conditions yet.',
      noSorts: 'No sorts yet.',
    },
    autoExpiry: {
      saveError: 'Couldn’t save auto-expiry settings. Try again.',
    },
    timeline: {
      scheduleRow: 'Schedule {name} on the timeline',
      placeItem: 'Click to place this item on the timeline',
      linkDependency: 'Link dependency',
      addDependency: 'Drag onto another row to add a dependency',
    },
    cells: {
      exported: 'From exported cell',
    },
    toolbar: {
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {wrapCells: string; allViews: string} : {wrapCells: 'Wrap cells', allViews: 'All views'}),
      group: 'Group',
      fields: 'Fields',
      removeGrouping: 'Remove grouping',
    },
    viewMenu: {
      rename: 'Rename view',
      duplicate: 'Duplicate view',
      changeType: 'Change type',
      delete: 'Delete view',
    },
    chipMenu: {
      edit: 'Edit…',
      remove: 'Remove',
    },
    rowMenu: {
      open: 'Open',
      openTab: 'Open in new tab',
      openWindow: 'Open in new window',
      copyLink: 'Copy link',
      insertAbove: 'Insert above',
      insertBelow: 'Insert below',
      duplicate: 'Duplicate',
      saveTemplate: 'Save as template',
      delete: 'Delete',
      bulkDuplicate: 'Duplicate {count} rows',
      bulkDelete: 'Delete {count} rows',
    },
    columnMenu: {
      ...(__OB_SAFE_EXPORT_VIEWER__ ? {} as {propertyGroup: string; noPropertyGroup: string; newPropertyGroup: string; deletePropertyGroup: string; propertyGroupOptions: string} : {
        propertyGroup: 'Property group',
        noPropertyGroup: 'No group',
        newPropertyGroup: 'New group…',
        deletePropertyGroup: 'Delete group, keep properties',
        propertyGroupOptions: 'Group options',
      }),
      sortAsc: 'Sort ascending',
      sortDesc: 'Sort descending',
      filterBy: 'Filter by {name}',
      groupBy: 'Group by {name}',
      ungroup: 'Ungroup',
      hide: 'Hide in view',
      insertLeft: 'Insert left',
      insertRight: 'Insert right',
      duplicate: 'Duplicate property',
      edit: 'Edit property…',
      delete: 'Delete property',
    },
    cellMenu: {
      filterValue: 'Filter: {name} {phrase}',
      filterByDate: 'Filter by date',
      phrases: {
        is: 'is {value}',
        isQuoted: 'is "{value}"',
        has: 'has {value}',
        isEmpty: 'is empty',
        isChecked: 'is checked',
        isUnchecked: 'is unchecked',
      },
      datePresets: {
        today: 'Today',
        thisWeek: 'This week',
        thisMonth: 'This month',
        pastWeek: __OB_SAFE_EXPORT_VIEWER__ ? 'Past week' : 'Today and the previous 7 days',
        nextWeek: __OB_SAFE_EXPORT_VIEWER__ ? 'Next week' : 'Next 7 days starting tomorrow',
      },
    },
    addView: {
      hints: {
        table: 'Rows and columns — the classic grid',
        board: 'Kanban columns grouped by a property',
        gallery: 'Visual cards in a grid',
        list: 'A compact single-column list',
        calendar: 'Rows placed on a month grid by date',
        timeline: 'Gantt-style bars across time',
        map: 'Markers placed by a location property',
        graph: 'How rows depend on each other',
        form: 'Collect responses directly into database rows',
        bar: 'Rows aggregated into bars per group',
        pie: 'Rows aggregated into slices per group',
      },
      needs: {
        date: 'Needs a date property',
        location: 'Needs a location property',
        dependency: 'Needs a dependency property',
        group: 'Needs a property to group by',
        form: 'Configure fields in the builder',
      },
    },
    formView: {
      choose: 'Select…',
      builder: 'Build',
      fill: 'Fill',
      builderIntro: 'Fields project the live database schema. Rename or change a column and this form updates automatically. Removing a field from the form keeps its database column and existing values.',
      fields: 'Form fields',
      rowTitle: 'Row title',
      addField: 'Add field',
      existingFields: 'Existing columns',
      newField: 'New field',
      noAvailableColumns: 'Every writable column is already in this form.',
      emptyFields: 'No fields yet. Add an existing column or create a new field.',
      fieldType: 'Column type: {type}',
      unsupported: 'This column type cannot be submitted by forms. Change its type or remove it from this form.',
      label: 'Label override',
      labelPlaceholder: 'Uses the live column name: {name}',
      help: 'Help text',
      helpPlaceholder: 'Optional guidance shown below the label',
      placeholder: 'Placeholder',
      placeholderHint: 'Optional hint shown inside text inputs',
      required: 'Required',
      multiline: 'Multi-line response',
      validation: 'Validation',
      minimum: 'Minimum value',
      maximum: 'Maximum value',
      minimumLength: 'Minimum length',
      maximumLength: 'Maximum length',
      pattern: 'Pattern',
      patternPlaceholder: 'Regular expression',
      patternInvalid: 'Enter a valid, safe regular expression.',
      publishTitle: 'Public form',
      published: 'Published',
      notPublished: 'Not published',
      responseCount: '{count} of {max} responses',
      publishIndependent: 'Form publishing is independent of page and database visibility. Only revoking this form disables its link.',
      publish: 'Publish form',
      rotate: 'Rotate link',
      revoke: 'Revoke',
      fillUrl: 'Public fill URL',
      copyFillUrl: 'Copy public fill URL',
      copiedFillUrl: 'Copied',
      openFillUrl: 'Open public fill URL',
      revealTitle: 'Copy your public fill URL now',
      revealHint: 'This is the only time the full link is shown — store it securely before closing.',
      revealDone: 'Done',
      rotateForUrl: 'This form is published. Rotate its link to receive a new fill URL; the previous link will stop working.',
      publishError: 'The form publication could not be changed. Review the form and try again.',
      reviewTitle: 'Review public fields',
      reviewDescription: 'Anyone with the link can write the fields listed below into new database rows.',
      reviewNoFields: 'No writable fields are mapped. Submissions would create empty rows.',
      reviewChoiceField: 'Public choice',
      reviewChoiceWarning: 'Select, multi-select, status, and checkbox fields are publicly writable. Confirm their choices and meaning before publishing.',
      reviewMoreOptions: '+{count} more',
      reviewInvalidPattern: 'Fix every invalid or unsafe validation pattern before publishing.',
      untitledWarning: 'Responses will be untitled',
      untitledAcknowledgement: 'I understand that this form has no mapped row-title field.',
      publishConfirm: 'Publish form',
      rotateWarning: 'Replacing the link immediately disables every copy of the existing link.',
      rotateConfirm: 'Replace public link',
      revokeTitle: 'Revoke this public form?',
      revokeDescription: 'Every distributed copy of this public fill link will stop working immediately.',
      revokeConfirm: 'Revoke public form',
      remove: 'Remove from form',
      removeHint: 'The database column and its existing values are kept.',
      deletedFieldNotice: 'Deleted database fields were removed from this form: {fields}. Existing row values remain archived.',
      newFieldTitle: 'Create a form field',
      newFieldDescription: 'Creates a new column in this database and adds it to this form.',
      newFieldError: 'This field could not be added because this view is no longer a form.',
      name: 'Field name',
      namePlaceholder: 'Question or field name',
      type: 'Field type',
      formOnly: 'Hide on row pages',
      formOnlyHint: 'Creates an ordinary page-hidden column. It is still visible in database table views.',
      create: 'Create field',
      settings: 'Form settings',
      title: 'Title',
      titlePlaceholder: 'Uses the view name: {name}',
      description: 'Description',
      descriptionPlaceholder: 'Tell respondents what this form is for',
      submitLabel: 'Submit button label',
      submitLabelPlaceholder: 'Submit',
      confirmationType: 'After submission',
      confirmationMessageOption: 'Show a message',
      confirmationRedirectOption: 'Open a link',
      confirmationMessage: 'Confirmation message',
      confirmationPlaceholder: 'Thanks — your response has been recorded.',
      confirmationRedirectUrl: 'Redirect URL',
      confirmationRedirectPlaceholder: 'https://example.com/thanks',
      closedMessage: 'Closed-form message',
      closedMessagePlaceholder: 'This form is not accepting responses.',
      maxResponses: 'Maximum responses',
      maxResponsesPlaceholder: '10,000',
      acceptingResponses: 'Accept responses',
      submit: 'Submit',
      submitting: 'Submitting…',
      closed: 'This form is not accepting responses.',
      noSubmitAccess: 'You don\'t have access to submit this form.',
      defaultConfirmation: 'Thanks — your response has been recorded.',
      continue: 'Continue',
      submitAnother: 'Submit another response',
      submitError: 'Your response could not be submitted. Try again.',
      validationSummary: 'Review the highlighted fields and try again.',
      errors: {
        viewType: 'This form configuration is not supported.',
        unknownField: 'This field is no longer accepted.',
        required: 'This field is required.',
        type: 'Enter a valid value.',
        min: 'Enter a value at or above the minimum.',
        max: 'Enter a value at or below the maximum.',
        minLength: 'Enter a longer response.',
        maxLength: 'Enter a shorter response.',
        pattern: 'Enter a value in the required format.',
        option: 'Choose one of the available options.',
        range: 'Enter a value within the allowed range.',
        tooLarge: 'This response is too large.',
        dateFormat: 'Enter a valid date.',
        emailFormat: 'Enter a valid email address.',
        urlFormat: 'Enter a valid HTTP or HTTPS URL.',
        phoneFormat: 'Enter a valid phone number.',
      },
      types: {
        text: 'Text',
        number: 'Number',
        rating: 'Rating',
        select: 'Select',
        multiSelect: 'Multi-select',
        status: 'Status',
        checkbox: 'Checkbox',
        date: 'Date',
        url: 'URL',
        email: 'Email',
        phone: 'Phone',
        location: 'Location',
        files: 'Files & media',
      },
    },
    publicForm: {
      loading: 'Loading form…',
      notFoundTitle: 'Form not found',
      notFoundDescription: 'This link is invalid, expired, or has been revoked.',
      unavailableTitle: 'Form unavailable',
      unavailableDescription: 'The form could not be loaded. Try again later.',
      responseLimitTitle: 'Response limit reached',
      responseLimitDescription: 'This form has received the maximum number of responses.',
      rating: 'Rating: {rating}',
      choose: 'Choose an option',
      checkboxLabel: 'Yes',
      endDate: '{label}: end date',
      latitude: 'Latitude',
      longitude: 'Longitude',
      locationLabel: 'Location label',
      address: 'Address',
      filesSelected: 'Selected files: {count}',
      rateLimited: 'Too many requests. Wait a moment and try again.',
      tooLarge: 'This response is too large to submit.',
      submitError: 'Your response could not be submitted. Try again.',
      submitting: 'Submitting…',
    },
    setup: {
      pickPlaceholder: 'Choose a property…',
      timeline: {
        missing: 'A timeline lays rows out by date, and this database has no date property yet. Create one to start placing items.',
        pick: 'A timeline lays rows out by date. Choose the date property to place items by.',
        create: 'Create a Date property and use it',
        pickLabel: 'Timeline date property',
      },
      calendar: {
        missing: 'A calendar places rows by date, and this database has no date property yet. Create one to start placing items.',
        pick: 'A calendar places rows by date. Choose the date property to place items by.',
        create: 'Create a Date property and use it',
        pickLabel: 'Calendar date property',
      },
      map: {
        missing: 'A map places rows by a location property, and this database has none yet. Create one to start placing items.',
        pick: 'A map places rows by a location property. Choose the one to place items by.',
        create: 'Create a Location property and use it',
        pickLabel: 'Map location property',
      },
      graph: {
        missing: 'The graph draws how rows depend on each other, and this database has no dependency property yet. Create one to start linking rows.',
        pick: 'The graph draws how rows depend on each other. Choose the dependency property to link rows by.',
        create: 'Create a Dependency property and use it',
        pickLabel: 'Graph dependency property',
      },
      chart: {
        missing: 'A chart groups rows by a property, and this database has no properties yet. Create one to start charting.',
        pick: 'A chart groups rows by a property. Choose the one to group by.',
        create: 'Create a Category property and use it',
        pickLabel: 'Chart group-by property',
      },
      newProperty: {
        date: '+ New date property',
        location: '+ New location property',
        dependency: '+ New dependency property',
        select: '+ New category property',
      },
      names: {
        date: 'Date',
        endDate: 'End date',
        location: 'Location',
        dependency: 'Dependencies',
        category: 'Category',
      },
    },
  },
} as const;

export type Messages = typeof en;

// Leaf string literals widen to `string` so translations can differ from English.
type DeepPartial<T> = {[K in keyof T]?: T[K] extends string ? string : DeepPartial<T[K]>};
/** Shape of a non-source locale: same tree, every key optional (falls back to en). */
export type PartialMessages = DeepPartial<Messages>;
