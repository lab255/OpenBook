/** Names and text that others wrote, made safe to read inside a sentence, also one that asks for
 *  permission: they can't hide characters, reorder the sentence or leave their place. */

// Written out, because engines disagree on Unicode's emoji properties.
const EMOJI: Array<[number, number]> = [[0xA9, 0xA9], [0xAE, 0xAE], [0x2190, 0x2BFF], [0x3030, 0x303D], [0x3297, 0x3299], [0xFE0F, 0xFE0F], [0x1F000, 0x1FAFF]];
// Arabic to Tibetan, Myanmar, Khmer and Mongolian: joiners change how these letters look.
const JOINED_SCRIPTS: Array<[number, number]> = [[0x600, 0x109F], [0x1780, 0x18AF], [0xFB50, 0xFDFF], [0xFE70, 0xFEFC]];
const joins = (char: string | undefined): boolean => {
  const code = char?.codePointAt(0) ?? 0;
  return [...EMOJI, ...JOINED_SCRIPTS].some(([from, to]) => code >= from && code <= to);
};
const JOINER = /^[\u200C\u200D]$/;
// The flags of England, Scotland and Wales are a black flag and invisible letters.
const FLAG_LETTER = /^[\u{E0020}-\u{E007F}]$/u;
const HIDDEN = /^[\u0000-\u001F\u007F-\u009F\u034F\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200D\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E007F}]$/u; // eslint-disable-line no-control-regex, no-misleading-character-class

/** One line of text, with every character that would hide or reorder something shown as �. */
export function visibleText(text: string): string {
  // Hyphenation and direction hints that real text has.
  const chars = [...text.replace(/[\u00AD\u061C\u200E\u200F]/g, '').replace(/\t/g, ' ')];
  let flag = false;
  return chars.map((char, i) => {
    flag = char === '\u{1F3F4}' || (flag && FLAG_LETTER.test(char));
    if (flag || (JOINER.test(char) && joins(chars[i - 1]) && joins(chars[i + 1]))) return char;
    return HIDDEN.test(char) ? '\uFFFD' : char;
  }).join('').replace(/(\p{M}{4})\p{M}+/gu, '$1');
}

/** Whether there is anything to see in a name. */
export const isBlank = (name: string): boolean => /^[\s\u00AD\u061C\u200B-\u200F\u2060\u2800\u3164\uFFA0]*$/.test(name);

const LONGEST = 80;

/** A name in one line that hides nothing. A very long one loses its middle, so that what
 *  follows stays near. */
export function plainName(name: string, longest = LONGEST): string {
  const text = visibleText(name.replace(/[\r\n]+/g, ' ')).replace(/[\s\u2800]{2,}/g, ' ');
  const chars = [...text];
  return chars.length <= longest ? text : [
    chars.slice(0, longest - 25).join('').replace(/[\s\u200C\u200D]+$/, ''), chars.slice(-24).join('').replace(/^[\s\p{M}\u200C\u200D]+/u, ''),
  ].join('…');
}

/** {@link plainName}, to put into a sentence. The marks around it keep its direction to itself. */
export const shownName = (name: string, longest = LONGEST): string => `\u2068${plainName(name, longest)}\u2069`;

/** The name of somebody who isn't signed in and gave none. */
export const VISITOR_NAME = 'Visitor';
/** The name of somebody signed in whose account has none. */
export const UNNAMED_AUTHOR = 'Someone';

/** Somebody who isn't signed in, by the name they gave (`''` for none). It is never shown
 *  without the mark: anybody can give any name. */
export const visitorText = (name: string): string => (name ? `${plainName(name)} (visitor)` : VISITOR_NAME);

const ENCODED = 'UTF-8\'\'';

/** The name a visitor gives, as a request header. A header has only Western European letters, so
 *  any other name is sent encoded; the rest stay as they are, for older servers. */
export function guestNameHeader(name: string): string {
  if (/^[ -~\u00A0-\u00FF]*$/.test(name) && !name.startsWith(ENCODED)) return name;
  return ENCODED + encodeURIComponent(name.replace(/\p{Surrogate}/gu, '\uFFFD'));
}

/** The name in such a header. No database stores a zero character. */
export function guestNameFrom(header: string): string {
  if (!header.startsWith(ENCODED)) return header;
  try {
    return decodeURIComponent(header.slice(ENCODED.length)).replace(/\0/g, '\uFFFD');
  } catch {
    return header;
  }
}
