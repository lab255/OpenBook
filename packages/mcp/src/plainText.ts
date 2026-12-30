/**
 * Text as a person sees it. Characters that show nothing can carry a message for the next
 * agent that reads a page, so they stay only where ordinary writing needs them: joiners in
 * Persian and Indian scripts and in emoji, and direction marks beside right-to-left text.
 */

const RTL = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;
/** Scripts whose letters join, where a joiner or non-joiner changes what is seen. */
const JOINING = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u;
/** Written without spaces: a zero-width space says where a line may end. */
const UNSPACED = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u;
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}]/u;
/** The flags of England, Scotland and Wales, the only ones spelled with invisible letters. */
const FLAG = /^\u{E0067}\u{E0062}(\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}/u;
const OPENING = /[\u202a\u202b\u2066-\u2068]/;
const CLOSING = /[\u202c\u2069]/;

/** Direction controls that open and close in turn, and never force letters into another order. */
function isBalanced(text: string): boolean {
  if (/[\u202d\u202e]/.test(text)) return false;
  let open = 0;
  for (const character of text) {
    if (OPENING.test(character)) open += 1;
    else if (CLOSING.test(character)) open -= 1;
    if (open < 0) return false;
  }
  return open === 0;
}

/** Whether an invisible character does something for the visible ones beside it. */
function isNeeded(character: string, before: string, after: string, directed: boolean): boolean {
  const code = character.codePointAt(0)!;
  if (code === 0x200d) return JOINING.test(before) || (EMOJI.test(before) && EMOJI.test(after));
  if (code === 0x200c) return JOINING.test(before);
  if (code === 0x200b) return UNSPACED.test(before) && UNSPACED.test(after);
  if (code === 0x200e || code === 0x200f || code === 0x061c) return true;
  if (code >= 0xfe00 && code <= 0xfe0f) return /\S/.test(before);
  if (code >= 0xe0100 && code <= 0xe01ef) return /\p{Script=Han}/u.test(before);
  if (code >= 0x180b && code <= 0x180f && code !== 0x180e) return /\p{Script=Mongolian}/u.test(before);
  if (code === 0x115f || code === 0x1160) return /\p{Script=Hangul}/u.test(before + after); // old Korean
  return directed && (OPENING.test(character) || CLOSING.test(character));
}

/** Text without the characters nobody can see, except where they belong to the writing. */
export function plainText(value: string): string {
  if (!/\p{DI}/u.test(value)) return value;
  const directed = RTL.test(value) && isBalanced(value);
  return value.replace(/\p{DI}+/gu, (run, at: number) => {
    const before = [...value.slice(Math.max(0, at - 2), at)].at(-1) ?? '';
    const flag = before === '\u{1F3F4}' ? FLAG.exec(run)?.[0] : undefined;
    if (flag) return flag;
    const [after = ''] = value.slice(at + run.length, at + run.length + 2);
    // A few in a row are enough for any writing. More of them, or two alike, spell something.
    return [...new Set(run)].filter((character) => isNeeded(character, before, after, directed)).slice(0, 3).join('');
  });
}
