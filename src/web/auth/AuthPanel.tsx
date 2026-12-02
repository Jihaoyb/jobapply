import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { startGoogle } from '../settings/IntegrationsPanel.js';
import './auth.css';

export type AuthRoute = {
  mode:
    'signin' | 'signup' | 'forgot-password' | 'verify-email' | 'reset-password';
  token?: string;
};
function readRoute(): AuthRoute {
  const [path, token] = location.hash.slice(1).split('/');
  if (
    ['signup', 'forgot-password', 'verify-email', 'reset-password'].includes(
      path,
    )
  )
    return { mode: path as AuthRoute['mode'], token };
  return { mode: 'signin' };
}
export function useAuthRoute() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const change = () => setRoute(readRoute());
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  useEffect(() => {
    if (
      route.token &&
      ['verify-email', 'reset-password'].includes(route.mode)
    ) {
      // Keep one-use credentials out of browser history, copied URLs and referrers.
      history.replaceState(
        null,
        '',
        `${location.pathname}${location.search}#${route.mode}`,
      );
    }
  }, [route]);
  return route;
}
export function AuthPanel({
  route,
  onLogin,
  onReset,
}: {
  route: AuthRoute;
  onLogin: () => void;
  onReset: () => void;
}) {
  const [providers, setProviders] = useState<{
      google: boolean;
      email: boolean;
    } | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [email, setEmail] = useState<string | null>(null),
    [tokenChecked, setTokenChecked] = useState(false);
  const linkMode =
    route.mode === 'verify-email' || route.mode === 'reset-password';
  useEffect(() => {
    let active = true;
    void api<{ google: boolean; email: boolean }>('/api/auth/providers')
      .then((r) => {
        if (active) setProviders(r);
      })
      .catch(() => {
        if (active)
          setError('Could not load sign-in options. Refresh to try again.');
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!linkMode) return;
    if (!route.token) {
      setError('This link is incomplete. Request a new email.');
      setTokenChecked(true);
      return;
    }
    let active = true;
    void api<{ email: string }>('/api/auth/token', {
      method: 'POST',
      body: JSON.stringify({
        token: route.token,
        purpose: route.mode === 'verify-email' ? 'signup' : 'reset',
      }),
    })
      .then((r) => {
        if (active) {
          setEmail(r.email);
          setTokenChecked(true);
        }
      })
      .catch((e) => {
        if (active) {
          setError(e.message);
          setTokenChecked(true);
        }
      });
    return () => {
      active = false;
    };
  }, [linkMode, route.mode, route.token]);
  const title =
    route.mode === 'signin'
      ? 'Your job ledger'
      : route.mode === 'signup'
        ? 'Create your account'
        : route.mode === 'forgot-password'
          ? 'Forgot your password?'
          : route.mode === 'verify-email'
            ? 'Choose your password'
            : 'Reset your password';
  const canEmail = providers?.email ?? false;
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    const values = Object.fromEntries(new FormData(event.currentTarget));
    try {
      if (route.mode === 'signin') {
        await api('/api/login', {
          method: 'POST',
          body: JSON.stringify({
            email: values.email,
            password: values.password,
          }),
        });
        onLogin();
      } else if (route.mode === 'signup' || route.mode === 'forgot-password') {
        const result = await api<{ message: string }>(
          `/api/auth/${route.mode === 'signup' ? 'signup' : 'forgot-password'}`,
          { method: 'POST', body: JSON.stringify({ email: values.email }) },
        );
        setNotice(result.message);
      } else {
        if (values.password !== values.confirmPassword)
          throw new Error('Passwords do not match.');
        await api(
          `/api/auth/${route.mode === 'verify-email' ? 'verify-email' : 'reset-password'}`,
          {
            method: 'POST',
            body: JSON.stringify({
              token: route.token,
              password: values.password,
            }),
          },
        );
        if (route.mode === 'verify-email') {
          window.location.hash = 'queue';
          onLogin();
        } else {
          setNotice(
            'Password updated. Sign in with your new password. Your other sessions and paired devices have been signed out.',
          );
          onReset();
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login auth-panel" id="main-content">
      <div className="eyebrow">Jobapply</div>
      <h1>{title}</h1>
      {route.mode === 'signin' && (
        <p className="muted">
          Sign in to your applications, answers and outreach.
        </p>
      )}
      {route.mode === 'signup' && (
        <p className="muted">
          We’ll email a verification link. Open it to choose a password and
          start your ledger.
        </p>
      )}
      {route.mode === 'forgot-password' && (
        <p className="muted">
          Enter your account email to receive a password-reset link.
        </p>
      )}
      {linkMode && !tokenChecked && <p role="status">Checking your link…</p>}
      {email && <p className="muted">{email}</p>}
      {!notice && (!linkMode || email) && (
        <form onSubmit={submit}>
          {!linkMode && (
            <label>
              Email
              <input
                name="email"
                type="email"
                autoComplete="username"
                required
                maxLength={320}
              />
            </label>
          )}
          {(route.mode === 'signin' || linkMode) && (
            <label>
              Password
              <input
                name="password"
                type="password"
                autoComplete={linkMode ? 'new-password' : 'current-password'}
                minLength={linkMode ? 12 : undefined}
                maxLength={1000}
                required
              />
            </label>
          )}
          {linkMode && (
            <>
              <p className="muted auth-hint">Use at least 12 characters.</p>
              <label>
                Confirm password
                <input
                  name="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={1000}
                  required
                />
              </label>
            </>
          )}
          <button
            disabled={
              busy ||
              ((route.mode === 'signup' || route.mode === 'forgot-password') &&
                !canEmail)
            }
          >
            {busy
              ? 'Please wait…'
              : route.mode === 'signin'
                ? 'Sign in'
                : route.mode === 'signup'
                  ? 'Email me a sign-up link'
                  : route.mode === 'forgot-password'
                    ? 'Send reset link'
                    : route.mode === 'verify-email'
                      ? 'Create account'
                      : 'Save new password'}
          </button>
        </form>
      )}
      {notice && (
        <div className="auth-notice" role="status">
          {notice}
          <p className="muted">
            {route.mode === 'reset-password'
              ? ''
              : 'Check your inbox and spam folder. Links expire after 30 minutes.'}
          </p>
        </div>
      )}
      {providers &&
        !canEmail &&
        ['signup', 'forgot-password'].includes(route.mode) && (
          <p className="notice">
            Account emails are currently unavailable.
            {providers.google && route.mode === 'signup'
              ? ' You can continue with Google.'
              : ' Please try again later.'}
          </p>
        )}
      {providers?.google && ['signin', 'signup'].includes(route.mode) && (
        <>
          <div className="auth-divider">or</div>
          <button
            className="secondary google-signin"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void startGoogle('login').catch((e) => {
                setError(e.message);
                setBusy(false);
              });
            }}
          >
            Continue with Google
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {route.mode === 'signin' &&
        new URLSearchParams(location.search).get('connection') ===
          'link-required' && (
          <p role="alert">
            An account already uses this email. Sign in with its password, then
            link Google in Settings. You can reset the password if needed.
          </p>
        )}
      <nav className="auth-links" aria-label="Account access">
        {route.mode === 'signin' ? (
          <>
            <a href="#signup">Create an account</a>
            <a href="#forgot-password">Forgot password?</a>
          </>
        ) : (
          <a href="#signin">Back to sign in</a>
        )}
        {route.mode === 'verify-email' && error && (
          <a href="#signup">Request a new sign-up link</a>
        )}
        {route.mode === 'reset-password' && error && (
          <a href="#forgot-password">Request a new reset link</a>
        )}
        {notice && ['signup', 'forgot-password'].includes(route.mode) && (
          <button className="text-button" onClick={() => setNotice('')}>
            Send another link
          </button>
        )}
      </nav>
    </main>
  );
}
