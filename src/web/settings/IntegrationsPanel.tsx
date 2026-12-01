import { useEffect, useState } from 'react';
import { api } from '../api.js';
import './settings.css';

type Provider = 'manual' | 'apollo' | 'hunter';
interface State {
  contactProvider: Provider;
  connections: { provider: string; label: string; verifiedAt: string | null }[];
  googleSignIn: string | null;
  googleAvailable: boolean;
  apiConnectionsAvailable: boolean;
}
interface Contact {
  id: string;
  domain: string;
  name: string;
  title: string;
  email: string | null;
  linkedinUrl: string | null;
}
const names = { manual: 'Manual contacts', apollo: 'Apollo', hunter: 'Hunter' };
export async function startGoogle(purpose: 'gmail' | 'link' | 'login') {
  const result = await api<{ url: string }>(`/api/oauth/google/${purpose}`, {
    method: 'POST',
    body: '{}',
  });
  window.location.assign(result.url);
}
export function IntegrationsPanel() {
  const [state, setState] = useState<State | null>(null),
    [contacts, setContacts] = useState<Contact[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const load = async () => {
    const [s, c] = await Promise.all([
      api<State>('/api/integrations'),
      api<{ contacts: Contact[] }>('/api/integrations/contacts'),
    ]);
    setState(s);
    setContacts(c.contacts);
  };
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, []);
  async function act(fn: () => Promise<unknown>, message = 'Saved.') {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
      await load();
      setNotice(message);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const request = (path: string, method = 'POST', body: unknown = {}) =>
    api(path, {
      method,
      ...(method === 'DELETE' ? {} : { body: JSON.stringify(body) }),
    });
  if (!state)
    return (
      <section>
        <h2>Integrations</h2>
        <p role={error ? 'alert' : 'status'}>
          {error || 'Loading connections…'}
        </p>
      </section>
    );
  return (
    <section
      className="integration-settings"
      aria-labelledby="integrations-title"
    >
      <h2 id="integrations-title">Integrations</h2>
      <p className="muted">
        Connect your accounts, then choose where new contact searches run.
        Existing shortlists retain their original provider.
      </p>
      <div className="settings-grid">
        <section className="connection-card">
          <h3>Gmail</h3>
          <p>
            {state.connections.find((c) => c.provider === 'gmail')?.label ??
              'Not connected'}
          </p>
          <p className="muted">
            Send approved outreach from your Gmail account. Sending permission
            only.
          </p>
          <div className="settings-actions">
            <button
              disabled={busy || !state.googleAvailable}
              onClick={() =>
                void act(() => startGoogle('gmail'), 'Connecting…')
              }
            >
              {state.connections.some((c) => c.provider === 'gmail')
                ? 'Reconnect Gmail'
                : 'Connect Gmail'}
            </button>
            {state.connections.some((c) => c.provider === 'gmail') && (
              <>
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const r = (await request(
                        '/api/integrations/gmail/verify',
                      )) as { ok: boolean };
                      if (!r.ok)
                        throw new Error('Reconnect Gmail to restore access');
                    }, 'Gmail connection verified. No email sent.')
                  }
                >
                  Verify
                </button>
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const r = (await request(
                        '/api/integrations/gmail',
                        'DELETE',
                      )) as { revoked: boolean };
                      if (!r.revoked)
                        setError(
                          'Disconnected here. Remove Jobapply from your Google account permissions to finish revoking access.',
                        );
                    }, 'Gmail disconnected.')
                  }
                >
                  Disconnect
                </button>
              </>
            )}
          </div>
          {!state.googleAvailable && (
            <p className="muted">
              Google connections will be available once this deployment is
              configured.
            </p>
          )}
        </section>
        <section className="connection-card">
          <h3>Google sign-in</h3>
          <p>{state.googleSignIn ?? 'Not linked'}</p>
          <p className="muted">
            Link a Google account to sign in to this ledger. You can also set a
            password through Forgot password on the sign-in screen.
          </p>
          <div className="settings-actions">
            <button
              disabled={busy || !state.googleAvailable}
              onClick={() => void act(() => startGoogle('link'), 'Connecting…')}
            >
              {state.googleSignIn
                ? 'Change Google account'
                : 'Link Google account'}
            </button>
            {state.googleSignIn && (
              <button
                disabled={busy}
                className="text-button"
                onClick={() =>
                  void act(
                    () => request('/api/integrations/google-sign-in', 'DELETE'),
                    'Google sign-in unlinked.',
                  )
                }
              >
                Unlink
              </button>
            )}
          </div>
        </section>
      </div>
      <fieldset className="provider-picker">
        <legend>Contact provider for new searches</legend>
        {(['manual', 'apollo', 'hunter'] as const).map((provider) => (
          <label key={provider}>
            <input
              type="radio"
              name="contact-provider"
              value={provider}
              checked={state.contactProvider === provider}
              disabled={
                busy ||
                (provider !== 'manual' &&
                  !state.connections.some((c) => c.provider === provider))
              }
              onChange={() => {
                const previous = state;
                setState({ ...state, contactProvider: provider });
                void act(async () => {
                  try {
                    await request('/api/integrations/provider', 'PUT', {
                      provider,
                    });
                  } catch (e) {
                    setState(previous);
                    throw e;
                  }
                }, `${names[provider]} selected for new searches.`);
              }}
            />
            {names[provider]}
          </label>
        ))}
      </fieldset>
      <div className="settings-grid">
        {(['apollo', 'hunter'] as const).map((provider) => {
          const c = state.connections.find((c) => c.provider === provider);
          return (
            <section key={provider} className="connection-card">
              <h3>{names[provider]}</h3>
              <p>{c ? `Connected · ${c.label}` : 'Not connected'}</p>
              <p className="muted">
                {provider === 'apollo'
                  ? 'Search contacts and enrich the selected recipient. Approved contacts are saved to your Apollo Job Search list.'
                  : 'Search company contacts, reveal the selected recipient, and verify their business email. Contacts are saved in your ledger.'}{' '}
                Uses your provider account and credits.
              </p>
              {c && (
                <div className="settings-actions">
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        const r = (await request(
                          `/api/integrations/${provider}/verify`,
                        )) as { ok: boolean; checks: { detail: string }[] };
                        if (!r.ok)
                          throw new Error(
                            r.checks.map((c) => c.detail).join(' '),
                          );
                      }, `${names[provider]} verified.`)
                    }
                  >
                    Verify connection
                  </button>
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () =>
                          request(`/api/integrations/${provider}`, 'DELETE'),
                        `${names[provider]} disconnected. Active selection falls back to manual contacts.`,
                      )
                    }
                  >
                    Disconnect
                  </button>
                </div>
              )}
              <details>
                <summary>
                  {c ? 'Replace account key' : 'Connect account'}
                </summary>
                <form
                  className="settings-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = e.currentTarget,
                      body = Object.fromEntries(new FormData(form));
                    void act(async () => {
                      const r = (await request(
                        `/api/integrations/${provider}/connect`,
                        'POST',
                        body,
                      )) as {
                        connected: boolean;
                        report: { checks: { detail: string }[] };
                      };
                      if (!r.connected)
                        throw new Error(
                          r.report.checks.map((c) => c.detail).join(' '),
                        );
                      form.reset();
                    }, `${names[provider]} connected. Select it above when you want to use it.`);
                  }}
                >
                  <label>
                    Account label
                    <input
                      name="label"
                      required
                      maxLength={200}
                      placeholder="e.g. Personal account"
                    />
                  </label>
                  <label>
                    {provider === 'apollo' ? 'Master API key' : 'API key'}
                    <input
                      type="password"
                      name="apiKey"
                      required
                      autoComplete="new-password"
                      minLength={8}
                      maxLength={2000}
                    />
                  </label>
                  <button disabled={busy || !state.apiConnectionsAvailable}>
                    Connect and verify
                  </button>
                </form>
              </details>
              {!state.apiConnectionsAvailable && (
                <p className="muted">
                  Account connections will be available once this deployment is
                  configured.
                </p>
              )}
            </section>
          );
        })}
      </div>
      <details className="manual-contacts">
        <summary>Manage manual contacts ({contacts.length})</summary>
        <p className="muted">
          Add a contact you already know. Manual email addresses remain
          unverified; use the LinkedIn note for these contacts.
        </p>
        <form
          className="settings-form contact-form"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget,
              body = Object.fromEntries(new FormData(form));
            void act(async () => {
              await request('/api/integrations/contacts', 'POST', body);
              form.reset();
            }, 'Contact added.');
          }}
        >
          <label>
            Company domain
            <input
              name="domain"
              required
              placeholder="company.com"
              maxLength={255}
            />
          </label>
          <label>
            Name
            <input name="name" required maxLength={200} />
          </label>
          <label>
            Title
            <input name="title" required maxLength={300} />
          </label>
          <label>
            Business email (optional)
            <input type="email" name="email" maxLength={320} />
          </label>
          <label>
            LinkedIn profile (optional)
            <input type="url" name="linkedinUrl" maxLength={2000} />
          </label>
          <button disabled={busy}>Add contact</button>
        </form>
        <ul className="device-list">
          {contacts.map((c) => (
            <li key={c.id}>
              <span>
                {c.name} · {c.title}
                <br />
                <span className="muted">{c.domain}</span>
              </span>
              <button
                className="text-button"
                disabled={busy}
                onClick={() =>
                  void act(
                    () =>
                      request(`/api/integrations/contacts/${c.id}`, 'DELETE'),
                    'Contact removed.',
                  )
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      </details>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
