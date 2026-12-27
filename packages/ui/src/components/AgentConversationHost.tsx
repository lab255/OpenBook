import {useEffect, useRef} from 'react';
import {useData} from '@/data';
import {agentConversation} from '@/lib/agentConversation';
import {watchPerson} from '@/lib/person';
import {useOptionalAccount} from '@/providers';

/** Clears the assistant's conversation, and stops its reply, when the person signs out or
 *  switches account, or the library changes. Renders nothing. A lapsed sign-in that comes
 *  back is the same person, so it keeps the conversation. */
export function AgentConversationHost() {
  const client = useData();
  const accountId = useOptionalAccount()?.activeAccountId ?? null;

  useEffect(() => {
    const chat = agentConversation(client);
    const unwatch = watchPerson((changed) => { if (changed) chat.clear(); });
    return () => {
      unwatch();
      chat.clear();
    };
  }, [client]);

  // An account whose service issues no identity never reaches watchPerson.
  const lastAccount = useRef(accountId);
  useEffect(() => {
    if (lastAccount.current && lastAccount.current !== accountId) agentConversation(client).clear();
    lastAccount.current = accountId;
  }, [accountId, client]);

  return null;
}

export default AgentConversationHost;
