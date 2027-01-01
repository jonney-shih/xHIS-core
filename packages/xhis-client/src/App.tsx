import { useMemo, useRef, useState } from 'react';
import { createApiClient } from './api/client.js';
import type { Whoami } from './api/types.js';
import { EncounterDetail } from './components/EncounterDetail.js';
import { EncounterList } from './components/EncounterList.js';
import { TokenGate } from './components/TokenGate.js';
import { describeFailure } from './failureMessages.js';

interface Props {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

interface Session {
  readonly token: string;
  readonly who: Whoami;
}

export function App({ baseUrl = '/api', fetchImpl }: Props) {
  const [session, setSession] = useState<Session | undefined>(undefined);
  const [connecting, setConnecting] = useState(false);
  const [gateError, setGateError] = useState<string | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);

  // The token is read through a ref on every request so the client object stays stable.
  const tokenRef = useRef<string | undefined>(undefined);
  tokenRef.current = session?.token;

  const api = useMemo(
    () =>
      createApiClient({
        baseUrl,
        getToken: () => tokenRef.current,
        ...(fetchImpl !== undefined && { fetchImpl }),
      }),
    [baseUrl, fetchImpl],
  );

  async function connect(token: string) {
    setConnecting(true);
    setGateError(undefined);
    // Verify with a client that carries the candidate token; nothing is kept unless it checks out.
    const probe = createApiClient({ baseUrl, getToken: () => token, ...(fetchImpl !== undefined && { fetchImpl }) });
    const result = await probe.whoami();
    setConnecting(false);
    if (result.ok) {
      setSession({ token, who: result.value });
    } else {
      setGateError(describeFailure(result.failure).title);
    }
  }

  function endSession(message?: string) {
    setSession(undefined);
    setSelectedId(undefined);
    setGateError(message);
  }

  if (session === undefined) {
    return (
      <main>
        <h1>xHIS 醫令（CPOE）</h1>
        <TokenGate busy={connecting} error={gateError} onConnect={(token) => void connect(token)} />
      </main>
    );
  }

  const { who } = session;
  return (
    <main>
      <h1>xHIS 醫令（CPOE）</h1>
      <p>
        {who.displayName ?? who.actorId}（{who.roles.length > 0 ? who.roles.join('、') : '沒有任何角色'}）
        <button type="button" onClick={() => endSession()}>
          登出
        </button>
      </p>
      {who.roles.length === 0 && <p role="alert">這個帳號沒有任何角色，伺服器會拒絕讀取與開單。</p>}

      <EncounterList
        api={api}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onSessionEnded={() => endSession('登入已失效，請重新登入。')}
      />
      {selectedId !== undefined && (
        <EncounterDetail
          api={api}
          encounterId={selectedId}
          onSessionEnded={() => endSession('登入已失效，請重新登入。')}
        />
      )}
    </main>
  );
}
