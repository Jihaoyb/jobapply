import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createRoot } from 'react-dom/client';
import type { Job, Ticket } from '../shared/contracts.js';
import { api } from './api.js';
import { AnswersPanel } from './answers/AnswersPanel.js';
import { ReportPanel } from './report/ReportPanel.js';
import { EligibilityPanel } from './eligibility/EligibilityPanel.js';
import { OutreachPanel } from './outreach/OutreachPanel.js';
import { IdentityPanel } from './identity/IdentityPanel.js';
import { Queue } from './dashboard/Queue.js';
import { TicketPage } from './dashboard/Tickets.js';
import {
  age,
  sections,
  useLedgerRoute,
  type Pairing,
} from './dashboard/ledger.js';
import type { PilotReport } from '../shared/report.js';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/latin-600.css';
import './style.css';
import {
  IntegrationsPanel,
  startGoogle,
} from './settings/IntegrationsPanel.js';
import { ApplicationSettings } from './settings/ApplicationSettings.js';
import { ReceiptDetails } from './settings/ReceiptDetails.js';

function Login({ onLogin }: { onLogin: () => void }) {
  const [googleAvailable, setGoogleAvailable] = useState(false);
  useEffect(() => {
    void api<{ google: boolean }>('/api/auth/providers')
      .then((r) => setGoogleAvailable(r.google))
      .catch(() => undefined);
  }, []);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      await api('/api/login', {
        method: 'POST',
        body: JSON.stringify(Object.fromEntries(form)),
      });
      onLogin();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login" id="main-content">
      <h1>Your job ledger</h1>
      <p>Sign in to capture postings and manage your paired extension.</p>
      <form onSubmit={submit}>
        <label>
          Email
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </label>
        <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {error && <p role="alert">{error}</p>}
      </form>
      {googleAvailable && (
        <button
          className="secondary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void startGoogle('login').catch((e) => {
              setError(e.message);
              setBusy(false);
            });
          }}
        >
          Sign in with Google
        </button>
      )}
      {new URLSearchParams(window.location.search).get('connection') ===
        'link-required' && (
        <p role="alert">
          Sign in with your password, then link your Google account in Settings.
        </p>
      )}
    </main>
  );
}
function Pairings({
  pairings,
  refresh,
}: {
  pairings: Pairing[] | null;
  refresh: () => Promise<void>;
}) {
  const [workerChoice, setWorkerChoice] = useState<{
    id: string;
    enabled: boolean;
  } | null>(null);
  const [bundle, setBundle] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function pair(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setBundle('');
    const label = new FormData(event.currentTarget).get('label');
    try {
      const data = await api('/api/pairings', {
        method: 'POST',
        body: JSON.stringify({ label }),
      });
      setBundle(JSON.stringify(data));
      await refresh();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function revoke(pairingId: string) {
    setBusy(true);
    setError('');
    try {
      await api(`/api/pairings/${pairingId}`, { method: 'DELETE' });
      setBundle('');
      await refresh();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function workerAccess(pairingId: string, workerEnabled: boolean) {
    setWorkerChoice({ id: pairingId, enabled: workerEnabled });
    setBusy(true);
    setError('');
    try {
      await api(`/api/pairings/${pairingId}`, {
        method: 'PATCH',
        body: JSON.stringify({ workerEnabled }),
      });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setWorkerChoice(null);
    }
  }
  return (
    <section className="pairings">
      <h2>Pair your extension</h2>
      <form onSubmit={pair}>
        <input
          name="label"
          aria-label="Device name"
          placeholder="Device name (e.g., Work Laptop)"
          maxLength={100}
          required
        />
        <button disabled={busy}>Create pairing token</button>
      </form>
      <p className="muted">Tokens can be revoked at any time.</p>
      {bundle && (
        <label className="token">
          Paste this once into the extension’s pairing field.
          <textarea
            readOnly
            value={bundle}
            rows={5}
            onFocus={(event) => event.currentTarget.select()}
          />
          <button
            type="button"
            className="text-button"
            onClick={() => setBundle('')}
          >
            Hide token
          </button>
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {pairings?.length === 0 && (
        <p className="muted">No pairing tokens yet.</p>
      )}
      <ul className="device-list">
        {pairings?.map((pairing) => (
          <li key={pairing.id}>
            <span>{pairing.label}</span>
            {!pairing.revokedAt && (
              <label className="worker-access">
                <input
                  type="checkbox"
                  checked={
                    workerChoice?.id === pairing.id
                      ? workerChoice.enabled
                      : (pairing.workerEnabled ?? false)
                  }
                  disabled={busy}
                  onChange={(e) =>
                    void workerAccess(pairing.id, e.target.checked)
                  }
                />
                Application access
              </label>
            )}
            {pairing.revokedAt ? (
              <span className="muted">Revoked</span>
            ) : (
              <button
                className="text-button"
                disabled={busy}
                onClick={() => void revoke(pairing.id)}
              >
                Revoke
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
function PostingForm({ onSaved }: { onSaved: () => Promise<void> }) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  // Retain the id after network failures, so a retry cannot duplicate a capture.
  const [captureId, setCaptureId] = useState(() => crypto.randomUUID());
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = event.currentTarget;
    try {
      await api('/api/jobs', {
        method: 'POST',
        body: JSON.stringify({
          ...Object.fromEntries(new FormData(form)),
          clientCaptureId: captureId,
        }),
      });
      form.reset();
      setCaptureId(crypto.randomUUID());
      await onSaved();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="add-posting">
      <form className="posting-form" onSubmit={submit}>
        <label>
          Role
          <input
            name="title"
            placeholder="e.g., Software Engineer"
            maxLength={300}
            required
          />
        </label>
        <label>
          Employer
          <input
            name="employer"
            placeholder="e.g., Acme Inc."
            maxLength={300}
            required
          />
        </label>
        <label>
          Discovery URL
          <input
            name="discoveryUrl"
            type="url"
            placeholder="e.g., https://www.example.com/jobs/123"
            maxLength={4000}
            required
          />
        </label>
        <label>
          Application URL
          <input
            name="applicationUrl"
            type="url"
            placeholder="e.g., https://apply.example.com/123"
            maxLength={4000}
            required
          />
        </label>
        <label>
          Posting text
          <textarea
            name="postingText"
            placeholder="Paste the job posting text here…"
            rows={5}
            maxLength={150000}
            required
          />
        </label>
        <button disabled={busy}>{busy ? 'Saving…' : 'Save posting'}</button>
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  );
}
function Wordmark() {
  return (
    <a className="wordmark" href="#queue" aria-label="Jobapply queue">
      jobapply<span className="accent">_</span>
    </a>
  );
}

function Modal({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="ledger-dialog"
      aria-label={title}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="dialog-content">
        <div className="dialog-heading">
          <h2>{title}</h2>
          <button type="button" className="text-button" onClick={onClose}>
            close <span aria-hidden="true">×</span>
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function PostingDetails({ job }: { job: Job }) {
  return (
    <div className="posting-details">
      <p className="muted">
        {job.employer} · {job.applicationHost} ·{' '}
        {new Date(job.createdAt).toLocaleString()}
      </p>
      {!job.supportedHost && (
        <p className="notice">Unsupported application host recorded.</p>
      )}
      <p className="job-links">
        <a href={job.discoveryUrl} target="_blank" rel="noreferrer">
          Discovery ↗
        </a>
        <a href={job.applicationUrl} target="_blank" rel="noreferrer">
          Application ↗
        </a>
      </p>
      <div className="source-evidence">
        <div className="eyebrow">Posting text</div>
        <p className="posting-text">{job.postingText}</p>
      </div>
      <ReceiptDetails jobId={job.id} />
    </div>
  );
}

const reportDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function Dashboard({ onLogout }: { onLogout: () => Promise<void> }) {
  const { section, selectedId } = useLedgerRoute();
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [pairings, setPairings] = useState<Pairing[] | null>(null);
  const [report, setReport] = useState<PilotReport | null>(null);
  const [error, setError] = useState('');
  const [pairingError, setPairingError] = useState('');
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(Date.now);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [postingOpen, setPostingOpen] = useState(false);
  const [jobDetails, setJobDetails] = useState<Job | null>(null);
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const requestId = ++request.current;
    const [jobs, tickets] = await Promise.all([
      api<{ jobs: Job[] }>('/api/jobs'),
      api<{ tickets: Ticket[] }>('/api/tickets'),
    ]);
    if (requestId !== request.current) return;
    setJobs(jobs.jobs);
    setTickets(tickets.tickets);
    setUpdatedAt((count) => count + 1);
    setNow(Date.now());
    setError('');
  }, []);
  const refreshPairings = useCallback(async () => {
    setPairings((await api<{ pairings: Pairing[] }>('/api/pairings')).pairings);
    setPairingError('');
  }, []);
  const refreshDashboard = useCallback(() => {
    void refresh().catch((error: Error) => setError(error.message));
    void refreshPairings().catch((error: Error) =>
      setPairingError(error.message),
    );
  }, [refresh, refreshPairings]);
  useEffect(refreshDashboard, [refreshDashboard]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [section, selectedId]);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(interval);
  }, []);
  const closePosting = useCallback(() => setPostingOpen(false), []);
  const closeDetails = useCallback(() => setJobDetails(null), []);
  const activePairing = pairings?.find((pairing) => pairing.revokedAt === null);
  const orderedTickets = tickets.toReversed();
  const ticketIndex = Math.max(
    0,
    orderedTickets.findIndex((ticket) => ticket.id === selectedId),
  );
  const ticket = orderedTickets[ticketIndex];
  return (
    <div className="ledger-app">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          const main = document.getElementById('main-content');
          main?.setAttribute('tabindex', '-1');
          main?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="ledger-header">
        <Wordmark />
        <nav aria-label="Sections" className="ledger-nav">
          {sections.map((item) => (
            <a
              key={item}
              href={`#${item}`}
              aria-current={
                section === item ||
                (section === 'eligibility' && item === 'tickets')
                  ? 'page'
                  : undefined
              }
            >
              {item}
              {item === 'tickets' && tickets.length > 0 && (
                <>
                  {' '}
                  <span className="accent">{tickets.length}</span>
                </>
              )}
            </a>
          ))}
        </nav>
        <div className="ledger-status">
          {section === 'tickets' && ticket && (
            <span>
              ticket {ticketIndex + 1} of {tickets.length} · open{' '}
              <time dateTime={ticket.openedAt}>
                {age(ticket.openedAt, now)}
              </time>
            </span>
          )}
          {section === 'report' && report && (
            <span>
              window {reportDate.format(new Date(report.coverage.clockStart))} →{' '}
              {reportDate.format(new Date(report.coverage.cutoff))} ·
              America/Los_Angeles
            </span>
          )}
          <a
            href="#setup"
            aria-label="Extension setup and account"
            aria-current={section === 'setup' ? 'page' : undefined}
          >
            {section === 'queue'
              ? activePairing
                ? `ext token active · ${activePairing.label}`
                : pairings
                  ? 'pair extension →'
                  : 'setup'
              : 'settings'}
          </a>
        </div>
      </header>
      {error && (
        <div className="ledger-feedback" role="alert">
          {error}
        </div>
      )}
      {section === 'queue' && notice && (
        <div className="ledger-feedback" role="status">
          {notice}
        </div>
      )}
      {section === 'queue' && (
        <Queue
          jobs={jobs}
          tickets={tickets}
          now={now}
          updatedAt={updatedAt}
          onAdd={() => {
            setNotice('');
            setPostingOpen(true);
          }}
          onJob={setJobDetails}
          onRefresh={refreshDashboard}
        />
      )}
      {section === 'tickets' && (
        <TicketPage
          tickets={tickets}
          jobs={jobs}
          selectedId={selectedId}
          now={now}
          updatedAt={updatedAt}
          onChanged={refresh}
        />
      )}
      {section === 'employers' && (
        <main className="lane-page" id="main-content">
          <IdentityPanel ticketId={selectedId} onChanged={refresh} />
        </main>
      )}
      {section === 'answers' && (
        <main className="lane-page" id="main-content">
          <AnswersPanel ticketId={selectedId} onChanged={refresh} />
        </main>
      )}
      {section === 'outreach' && (
        <main className="lane-page" id="main-content">
          <OutreachPanel ticketId={selectedId} onChanged={refresh} />
        </main>
      )}
      {section === 'report' && (
        <main className="report-page" id="main-content">
          <ReportPanel onReport={setReport} />
        </main>
      )}
      {section === 'eligibility' && (
        <main className="lane-page" id="main-content">
          <a className="mono" href="#tickets">
            ← tickets
          </a>
          <EligibilityPanel onChanged={refresh} />
        </main>
      )}
      {section === 'setup' && (
        <main className="lane-page setup-page" id="main-content">
          <h1>Settings</h1>
          {new URLSearchParams(window.location.search).get('connection') ===
            'connected' && <p role="status">Account connected.</p>}
          {new URLSearchParams(window.location.search).get('connection') ===
            'cancelled' && (
            <p role="status">
              Connection cancelled. You can try again whenever you’re ready.
            </p>
          )}
          <IntegrationsPanel />
          <ApplicationSettings />
          {pairingError && <p role="alert">{pairingError}</p>}
          <Pairings pairings={pairings} refresh={refreshPairings} />
          <p className="muted">
            Application access lets this device read assigned form answers and
            documents and run Greenhouse applications. In the extension, open
            the next application, fill and review it, then submit when ready.
          </p>
          <section className="account-section">
            <h2>Account</h2>
            <button
              className="secondary"
              type="button"
              onClick={() => void onLogout()}
            >
              Sign out
            </button>
          </section>
        </main>
      )}
      <Modal open={postingOpen} title="Add a posting" onClose={closePosting}>
        <PostingForm
          onSaved={async () => {
            closePosting();
            setNotice('Posting saved.');
            await refresh().catch((error: Error) => setError(error.message));
          }}
        />
      </Modal>
      <Modal
        open={jobDetails !== null}
        title={jobDetails?.title ?? 'Posting details'}
        onClose={closeDetails}
      >
        {jobDetails && <PostingDetails job={jobDetails} />}
      </Modal>
    </div>
  );
}

function App() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    void api('/api/me')
      .then(() => setSignedIn(true))
      .catch(() => setSignedIn(false));
  }, []);
  async function logout() {
    setError('');
    try {
      await api('/api/logout', { method: 'POST', body: '{}' });
      setSignedIn(false);
    } catch (error) {
      setError((error as Error).message);
    }
  }
  return (
    <>
      {error && (
        <div className="ledger-feedback" role="alert">
          {error}
        </div>
      )}
      {signedIn ? (
        <Dashboard onLogout={logout} />
      ) : (
        <>
          <header className="ledger-header signed-out-header">
            <Wordmark />
          </header>
          {signedIn === null ? (
            <main className="lane-page" id="main-content">
              <p role="status">Loading ledger…</p>
            </main>
          ) : (
            <Login onLogin={() => setSignedIn(true)} />
          )}
        </>
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
