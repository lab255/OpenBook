/** The only module that imports Able. choice-controls.tsx loads it on demand, so its
 *  cost stays out of the first load and out of exported documents. */
import {useInsertionEffect, type ReactNode} from 'react';
import {createKit, kitRootProps, renderTokens} from '@able.online/design';
import {Checkbox, Radio, RadioGroup, Segment, SegmentedControl} from '@able.online/design/react';
import type {CheckboxProps, RadioCardsProps, SegmentedProps} from '../choice-controls';
import styles from './controls.css?inline';

/** Shape, type and motion. The colours come from controls.css. */
const kit = createKit({
  language: 'friendly',
  purpose: 'product',
  relief: 'flat',
  press: 'none',
  typeScale: {base: 14, ratio: 1.2},
  controlText: {small: 'body'},
  radius: {small: 4, control: 6, large: 8, xl: 12},
  controlHeight: {small: 28, regular: 36, large: 44},
  motion: {short: 80, medium: 160, long: 240},
  focusRing: {width: 2},
  web: {emphasis: 'crisp'},
});

/** Written on each control instead of mounting Able's provider around it: a backup can
 *  list hundreds of checkboxes. These three controls need the variables, not its context. */
const root = kitRootProps(kit, {scope: 'tokens', scheme: 'class'});
let styled = false;

/** One stylesheet for every control, in <head> like the theme's sheets. It stays. */
function useStyles() {
  useInsertionEffect(() => {
    if (styled) return;
    styled = true;
    const sheet = document.createElement('style');
    sheet.textContent = styles + renderTokens(kit, {scheme: 'class'});
    document.head.append(sheet);
  }, []);
}

function Scope({children, className}: {children: ReactNode; className?: string}) {
  useStyles();
  return (
    <div {...root} className={className ? `ob-able ${className}` : 'ob-able'}>{children}</div>
  );
}

export function AbleSegmented<T extends string | number>({label, options, value, onChange, className}: SegmentedProps<T>) {
  return (
    <Scope className={className}>
      <SegmentedControl
        size="small"
        fullWidth
        aria-label={label}
        value={String(value)}
        onChange={(next) => {
          const option = options.find((o) => String(o.value) === next);
          if (option) onChange(option.value);
        }}
      >
        {options.map(({value: v, label: text, icon: Icon}) => (
          <Segment key={String(v)} value={String(v)} icon={Icon && <Icon className="h-4 w-4 shrink-0" />}>
            <span title={text}>{text}</span>
          </Segment>
        ))}
      </SegmentedControl>
    </Scope>
  );
}

export function AbleRadioCards<T extends string>({label, options, value, onChange, busy}: RadioCardsProps<T>) {
  return (
    <Scope>
      <RadioGroup
        variant="card"
        aria-label={label}
        aria-busy={busy}
        value={value}
        onChange={(next) => onChange(next as T)}
      >
        {options.map((o) => (
          <Radio key={o.value} value={o.value} description={o.hint} controlPosition="end">{o.label}</Radio>
        ))}
      </RadioGroup>
    </Scope>
  );
}

export function AbleCheckbox({checked, onChange, children, description, row}: CheckboxProps) {
  return (
    <Scope>
      <Checkbox isSelected={checked} onChange={onChange} description={description} className={row ? 'ob-check-row' : ''}>
        {children}
      </Checkbox>
    </Scope>
  );
}
