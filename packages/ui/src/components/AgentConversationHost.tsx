import {useEffect, useRef} from 'react';
import {useData} from '@/data';
import {agentConversation} from '@/lib/agentConversation';
import {beforeSignOut, isSignedOut, present, watchPerson} from '@/lib/person';
import {useOptionalAccount} from '@/providers';

/** Clears the assistant's conversation, and stops its reply, when the person signs out or
 *  switches account, or the library changes. Signing in keeps the text, but nothing allowed
 *  or started before it. Renders nothing. A lapsed sign-in that comes back is the same
 *  person, so it changes nothing. */
export function AgentConversationHost() {
  const client = useData();
  const account = useOptionalAccount();
  const accountId = account?.activeAccountId ?? null;
  const subject = useRef<string | null>(null);
  subject.current = account?.accounts.find((a) => a.id === accountId)?.subject ?? null;

  const lastAccount = useRef(accountId);
  useEffect(() => {
    const chat = agentConversation(client);
    const stop = () => chat.stop();
    const unsubscribe = beforeSignOut(stop);
    window.addEventListener('pagehide', stop);
    let signedOut = isSignedOut();
    const unwatch = watchPerson((changed) => {
      const signedIn = signedOut && !isSignedOut();
      signedOut = isSignedOut();
      if (changed) chat.clear();
      // The identity of the account already here only arrives late, as the app opens. Any
      // other is someone signing in, which reaches the account itself a moment later.
      else if (signedIn && present() !== subject.current) chat.signedIn();
    });
    return () => {
      unsubscribe();
      window.removeEventListener('pagehide', stop);
      unwatch();
      chat.clear();
    };
  }, [client]);

  // An account whose service issues no identity never reaches watchPerson.
  useEffect(() => {
    const before = lastAccount.current;
    lastAccount.current = accountId;
    if (before === accountId) return;
    if (before) agentConversation(client).clear();
    else agentConversation(client).signedIn();
  }, [accountId, client]);

  return null;
}

export default AgentConversationHost;
