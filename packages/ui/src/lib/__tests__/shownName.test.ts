import {expect, it} from 'vitest';
import {isBlank, shownName, visibleText} from '../shownName';

it.each([
  ['Arabic', 'خطة العمل'], ['Persian with a non-joiner', 'می\u200Cخواهم'], ['Hebrew', 'רשימת קניות'], ['Hindi', 'क्\u200Dष'],
  ['Japanese', '会議　メモ 葛\u{E0100}'], ['accents', 'Cafe\u0301 Việt'],
  ['every skin tone', ['\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'].map((tone) => `👩${tone}\u200D💻`).join(' ')],
  ['joined emoji', '👨\u200D👩\u200D👧 ❤\uFE0F\u200D🔥 🧑🏿\u200D🤝\u200D🧑🏻 👁\uFE0F\u200D🗨\uFE0F 🏃\u200D♀\uFE0F'],
  ['flags', '🇩🇪 🏳\uFE0F\u200D🌈 🏴\u200D☠\uFE0F 🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}'],
])('leaves %s as it is', (_, name) => {
  expect(shownName(name)).toBe(`\u2068${name}\u2069`);
});

it('shows what would hide or reorder, and stays in its place', () => {
  expect(visibleText('a\u202Eb\u200Bc\u0000d\u2069e\uFEFF')).toBe('a�b�c�d�e�');
  expect(visibleText('a\u17B4b\u17B5c\u{1D173}d\u{1D17A}')).toBe('a�b�c�d�');
  expect(visibleText('Ta\u200Dsks\u{E0041}')).toBe('Ta�sks�');
  expect(shownName('One\nTwo      Three')).toBe('\u2068One Two Three\u2069');
  expect(visibleText(`a${'\u0301'.repeat(50)}`)).toHaveLength(5);
});

it('knows a name with nothing to see, and shortens a very long one', () => {
  expect(['', '   ', '\u00AD\u00AD', '\u2800\u2800 '].every(isBlank)).toBe(true);
  expect(isBlank('⠓⠊')).toBe(false);
  const name = shownName(`Start ${'long '.repeat(100)}end`);
  expect(name).toMatch(/^\u2068Start long.*…long.* end\u2069$/);
  expect([...name].length).toBeLessThanOrEqual(82);
});
