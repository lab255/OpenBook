import {DATA_CHIP_CLASS} from '@/lib/dataColorVars';
import React from 'react';
import {User} from 'lucide-react';
import {PERSON_FIGURE} from '@/components/ui/menu-app-classes';
import {cn} from '@/lib/utils';
import type {ProfilePreferences} from '@/providers';

/**
 * The user's avatar, everywhere it appears: an uploaded image if there is
 * one, else the chosen emoji, else a lettered monogram derived from the
 * name, or a plain figure while there is none — tinted with a hue that is stable for that name, so "Ada" is always
 * the same color without anyone picking it.
 */

/** First letters of the first and last word, uppercased — "Ada Lovelace" → "AL".
 *  A name in kanji or hanzi reads better as one character. */
export function initialsOf(name: string): string {
  const letters = name.trim().split(/\s+/).filter(Boolean).map((word) => [...word][0]!);
  if (letters.length < 2 || /\p{Script=Han}/u.test(letters[0])) return (letters[0] ?? '').toUpperCase();
  return (letters[0] + letters[letters.length - 1]).toUpperCase();
}

/** Preserve each name's hue slot across data-colour schemes. */
const MONOGRAM_TOKENS = ['red', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'] as const;

/** A stable hue for a given name (same input → same color, every session). */
export function monogramHue(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  // The eighth slot was grey, which reads as switched off. Its names share the other
  // seven; everybody else keeps their colour.
  const slot = h % 8;
  return DATA_CHIP_CLASS[MONOGRAM_TOKENS[slot < 7 ? slot : (h >>> 3) % 7]];
}

export const ProfileAvatar: React.FC<{
  profile: ProfilePreferences;
  /** Size + type scale, e.g. "h-6 w-6 text-[10px]". */
  className?: string;
  /** What the initials' colour follows, when the name isn't enough: two accounts can share one. */
  seed?: string;
}> = ({profile, className, seed}) => {
  if (profile.avatarImage) {
    return (
      <img
        src={profile.avatarImage}
        alt=""
        data-avatar-kind="image"
        className={cn('shrink-0 rounded-full object-cover', className)}
      />
    );
  }
  if (profile.avatar) {
    return (
      <span
        data-avatar-kind="emoji"
        className={cn('flex shrink-0 items-center justify-center rounded-full bg-muted leading-none', className)}
        aria-hidden
      >
        {profile.avatar}
      </span>
    );
  }
  return <Monogram name={profile.displayName.trim() || profile.name.trim()} seed={seed} className={className} />;
};

/** Initials on a colour that stays the same for `seed`, or a plain figure without a name. */
export function Monogram({name, seed, className}: {name: string; seed?: string; className?: string}) {
  return (
    <span
      data-avatar-kind={name ? 'initials' : 'none'}
      className={cn(
        'flex shrink-0 select-none items-center justify-center rounded-full font-semibold leading-none',
        name ? monogramHue(seed || name) : 'bg-muted text-muted-foreground',
        className,
      )}
      aria-hidden
    >
      {name ? initialsOf(name) : <User className={PERSON_FIGURE} />}
    </span>
  );
}
