/** Names and text that others wrote, made safe to read inside a sentence that asks for
 *  permission: they can't hide characters, reorder the sentence or leave their place. */

// A real joiner sits between two emoji, or two letters of a script that uses it.
const JOINS = ['Extended_Pictographic', 'Emoji_Modifier', ...[
  'Arabic', 'Syriac', 'Mongolian', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada',
  'Malayalam', 'Sinhala', 'Khmer',
].map((script) => `Script=${script}`)].map((name) => `\\p{${name}}`).join('');
const BEFORE_JOINER = new RegExp(`[${JOINS}\\uFE0F\\u064B-\\u065F]$`, 'u');
const JOINER = `[\\u200C\\u200D](?=[${JOINS}])`;
// The flags of England, Scotland and Wales are spelt with invisible letters.
const FLAG = '\\u{1F3F4}[\\u{E0020}-\\u{E007F}]+';
const HIDDEN = '[\\p{Cc}\\u034F\\u115F\\u1160\\u180E\\u200B-\\u200D\\u2028-\\u202E\\u2060-\\u206F\\u3164\\uFEFF\\uFFA0\\uFFF9-\\uFFFB\\u{E0000}-\\u{E007F}]';
const SPECIAL = new RegExp(`(${JOINER})|(${FLAG})|${HIDDEN}`, 'gu');

/** One line of text, with every character that would hide or reorder something shown as �. */
export const visibleText = (text: string): string => text
  .replace(/[\u00AD\u061C\u200E\u200F]/g, '') // hyphenation and direction hints that real text has
  .replace(/\t/g, ' ')
  .replace(SPECIAL, (_, joiner: string | undefined, flag: string | undefined, at: number, all: string) =>
    flag ?? (joiner && BEFORE_JOINER.test(all.slice(Math.max(0, at - 2), at)) ? joiner : '\uFFFD'))
  .replace(/(\p{M}{4})\p{M}+/gu, '$1');

/** A name to put into a sentence. The marks around it keep its direction to itself. */
export const shownName = (name: string): string =>
  `\u2068${visibleText(name.replace(/[\r\n]+/g, ' ')).replace(/\s{2,}/g, ' ')}\u2069`;
