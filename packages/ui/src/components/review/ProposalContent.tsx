import type {ProjectedBlock, ProposalShown} from '@book.dev/sdk';
import {COLUMN_TYPE} from '@/components/AgentApproval';
import {blockTypeLabel} from '@/components/history/VersionDiff';
import {visibleText} from '@/lib/shownName';
import {useTranslation} from '@/providers';

/** Settings that only change how a block looks. Everything else is shown, whatever it is. */
const LOOKS: Readonly<Record<string, readonly string[]>> = {
  heading: ['level'], list: ['kind'], callout: ['variant'], togglelist: ['collapsed'], column: ['span'], row: ['header'], accordionsection: ['collapsed'], code: ['collapsed', 'wrap'], image: ['width'],
};
const onlyLooks = (type: string, name: string, value: unknown): boolean =>
  (name === 'bg' || !!LOOKS[type]?.includes(name)) && (typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && /^[\w#-]{1,24}$/.test(value)));

/** Text that an app wrote, line by line, with nothing hidden in it. */
const lines = (text: string): string => text.split(/\r\n|\r|\n/).map(visibleText).join('\n');
const LINE = 'whitespace-pre-wrap break-words';

const settingText = (value: unknown): string => typeof value === 'string' ? value : JSON.stringify(value) ?? '';

/** Everything in a block as text: its kind, its settings, its words and where its links lead. */
function BlockText({block, sameList}: {block: ProjectedBlock; /** The item before it has said that this is a list. */ sameList: boolean}) {
  const settings = Object.entries(block.props ?? {}).filter(([name, value]) => !onlyLooks(block.type, name, value));
  const labelled = block.type !== 'paragraph' && !sameList;
  const text = (block.text ?? []).map(({t, a}) => a?.a ? `${t} (${a.a})` : t).join('');
  return (
    <li className="flex min-w-0 flex-col gap-1">
      {(labelled || settings.length > 0) && (
        <div className="text-[11px] text-muted-foreground">
          {(labelled || block.type === 'paragraph') && <p className={LINE}>{lines(blockTypeLabel(block.type))}</p>}
          {settings.map(([name, value]) => <p key={name} className={`${LINE} font-mono`} dir="auto">{lines(`${name}: ${settingText(value)}`)}</p>)}
        </div>
      )}
      {text && <p className={`${LINE} text-sm`} dir="auto">{lines(text)}</p>}
      {!!block.children?.length && <BlockTexts blocks={block.children} nested />}
    </li>
  );
}

const BlockTexts = ({blocks, nested}: {blocks: ProjectedBlock[]; nested?: boolean}) => (
  <ul className={`flex min-w-0 flex-col gap-3 ${nested ? 'mt-1 border-l border-border pl-3' : ''}`}>
    {blocks.map((block, i) => <BlockText key={block.id} block={block} sameList={block.type === 'list' && blocks[i - 1]?.type === 'list'} />)}
  </ul>
);

/** All that accepting would make. Nothing in it runs or loads. */
export function ProposalContent({shown: {blocks = [], values = [], columns = []}}: {shown: ProposalShown}) {
  const {t} = useTranslation();
  const typeName = (type: string): string => {
    const key = COLUMN_TYPE[type as keyof typeof COLUMN_TYPE];
    return key ? t(key) : type;
  };
  const facts = [
    ...values.map(({name, value}) => ({name, value})),
    ...columns.map(({name, type, options}) => ({name, value: options?.length ? `${typeName(type)}: ${options.join(', ')}` : typeName(type)})),
  ];
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {facts.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">{t('review.columns')}</h3>
          <dl className="flex flex-col gap-2 text-sm">
            {facts.map(({name, value}, i) => (
              <div key={i} className="min-w-0">
                <dt className={`${LINE} text-xs text-muted-foreground`} dir="auto">{lines(name)}</dt>
                <dd className={LINE} dir="auto">{lines(value)}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {blocks.length > 0 ? <BlockTexts blocks={blocks} /> : facts.length === 0 && <p className="text-sm text-muted-foreground">{t('review.noText')}</p>}
    </div>
  );
}
