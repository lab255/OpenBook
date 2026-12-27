import {useEffect, useRef} from 'react';
import {useData} from '@/data';
import {agentConversation} from '@/lib/agentConversation';
import {isSignedOut, watchPerson} from '@/lib/person';
import {useOptionalAccount} from '@/providers';

/** Clears the assistant's conversation, and stops its reply, when the person signs out or
 *  switches account, or the library changes. Signing in keeps the text, but nothing allowed
 *  or started before it. Renders nothing. A lapsed sign-in that comes back is the same
 *  person, so it changes nothing. */
export function AgentConversationHost() {
  const client = useData();
  const accountId = useOptionalAccount()?.activeAccountId ?? null;

  const lastAccount = useRef(accountId);
  useEffect(() => {
    const chat = agentConversation(client);
    let signedOut = isSignedOut();
    const unwatch = watchPerson((changed) => {
      const signedIn = signedOut && !isSignedOut();
      signedOut = isSignedOut();
      if (changed) chat.clear();
      // With an account already here, this is only its identity arriving as the app opens.
      else if (signedIn && !lastAccount.current) chat.signedIn();
    });
    return () => {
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
