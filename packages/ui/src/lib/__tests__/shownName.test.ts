import {expect, it} from 'vitest';
import {shownName, visibleText} from '../shownName';

it.each([
  ['Arabic', 'خطة العمل'], ['Persian with a non-joiner', 'می\u200Cخواهم'], ['Hebrew', 'רשימת קניות'], ['Hindi', 'क्\u200Dष'],
  ['Japanese', '会議　メモ 葛\u{E0100}'], ['emoji', '👩🏽\u200D💻 ❤\uFE0F\u200D🔥 🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}'], ['accents', 'Cafe\u0301 Việt'],
])('leaves %s as it is', (_, name) => {
  expect(shownName(name)).toBe(`\u2068${name}\u2069`);
});

it('shows what would hide or reorder, and stays in its place', () => {
  expect(visibleText('a\u202Eb\u200Bc\u0000d\u2069e\uFEFF')).toBe('a�b�c�d�e�');
  expect(visibleText('Ta\u200Dsks\u{E0041}')).toBe('Ta�sks�');
  expect(shownName('One\nTwo      Three')).toBe('\u2068One Two Three\u2069');
  expect(visibleText(`a${'\u0301'.repeat(50)}`)).toHaveLength(5);
});
