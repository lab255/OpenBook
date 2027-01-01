import type {InstanceInfo} from '@book.dev/sdk';

/**
 * Shared admin-gate helpers for the settings admin surfaces (MCP, AI usage,
 * agent tokens). These used to be triplicated verbatim across
 * `McpSettings` / `AiUsageSettings` / `AgentTokensSettings`; they now live here
 * so the panels AND the settings rail agree on who counts as an admin.
 */

/** `true` when the SDK's wrapped error reads as a 401/403 (an admin refusal). */
export function isForbidden(e: unknown): boolean {
  const raw = e instanceof Error ? e.message : String(e);
  return /\b40[13]\b|forbidden|unauthor/i.test(raw);
}

/** `true` for a 401 alone: the server doesn't know who is asking, so it said nothing about their role. */
export function isSignedOut(e: unknown): boolean {
  return /\b401\b/.test(e instanceof Error ? e.message : String(e));
}

/** `true` for a 403 alone: the server knows who is asking, and they may not do this. */
export function isRefused(e: unknown): boolean {
  return /\(403\b/.test(e instanceof Error ? e.message : String(e));
}

/** Strip the SDK transport wrapper while preserving useful server detail. */
export function cleanError(e: unknown, generic: string): string {
  const raw = e instanceof Error ? e.message : String(e);
  const match = raw.match(/OpenBook request failed \([^)]*\)(?::\s*([\s\S]*))?$/);
  if (match) return match[1]?.trim() || generic;
  return raw.trim() || generic;
}

/** Best-effort: is the current principal an instance admin (owner/admin/local)? */
export function isAdminRole(info: InstanceInfo): boolean {
  const you = info.you;
  if (info.device) return false;
  if (info.localOwner === true) return true;
  if (you.verifiedVia === 'local') return true;
  if (info.ownerSubject && you.verifiedVia === 'jws' && you.subject === info.ownerSubject) return true;
  return info.youRole === 'owner' || info.youRole === 'admin';
}

/**
 * Whether this principal may write owner-only instance policy.
 *
 * `claimed` is the decisive guest-safe signal: `ownerSubject` is redacted to
 * `null` for anonymous callers on a claimed instance, while an explicitly
 * unclaimed instance allows its first caller to write policy. A legacy response
 * without either signal keeps the old single-user allowance.
 */
export function isInstanceOwner(info: InstanceInfo): boolean {
  if (info.device) return false; // not even on the owner's own other computers
  return (
    info.claimed === false ||
    (info.claimed === undefined && !info.ownerSubject) ||
    info.localOwner === true ||
    info.you.verifiedVia === 'local' ||
    info.youRole === 'owner' ||
    (info.ownerSubject != null && info.ownerSubject === info.you.subject)
  );
}
