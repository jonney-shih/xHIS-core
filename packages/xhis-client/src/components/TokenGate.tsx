import { useState } from 'react';

interface Props {
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly onConnect: (token: string) => void;
}

/**
 * Development sign-in: paste a token minted by `@xhis/api`'s `mint-token`.
 * This is the stub the API's auth is today, not a login design -- it goes
 * away when real SSO lands. The token lives in this component's and `App`'s
 * memory only; it is never written to storage, so closing the tab ends the
 * session.
 */
export function TokenGate({ busy, error, onConnect }: Props) {
  const [token, setToken] = useState('');

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && token.trim() !== '') onConnect(token.trim());
      }}
    >
      <h2>登入（開發用憑證）</h2>
      <label>
        憑證
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
      </label>
      <button type="submit" disabled={busy || token.trim() === ''}>
        {busy ? '連線中…' : '連線'}
      </button>
      {error !== undefined && <p role="alert">{error}</p>}
    </form>
  );
}
