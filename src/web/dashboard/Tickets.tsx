import { useEffect, useState } from 'react';
import type { Job, Ticket } from '../../shared/contracts.js';
import type { EligibilityView } from '../../shared/eligibility.js';
import type { OutreachView } from '../../shared/outreach.js';
import { api } from '../api.js';
import { ApplicationTicket } from '../settings/ApplicationTicket.js';
import {
  age,
  jobIdentity,
  plainLabel,
  ticketHref,
  ticketLane,
  type EligibilityLedger,
} from './ledger.js';

function Evidence({
  decision,
  job,
}: {
  decision: EligibilityView;
  job: Job | undefined;
}) {
  const quote = decision.evidence;
  if (!quote) return null;
  const text = (decision.source === 'posting' && job?.postingText) || '';
  const start = text.indexOf(quote);
  const end = start + quote.length;
  const before = start >= 0 ? text.slice(Math.max(0, start - 180), start) : '';
  const after = start >= 0 ? text.slice(end, end + 180) : '';
  return (
    <figure className="source-evidence">
      <figcaption className="eyebrow">
        <span>
          {decision.source === 'posting' ? 'Posting text' : 'Form text'}
          {start >= 0 &&
            ` · source span ${(start + 1).toLocaleString()}–${end.toLocaleString()}`}
        </span>
        <span>verbatim</span>
      </figcaption>
      <blockquote>
        {start > before.length && '…'}
        {before}
        <mark>{quote}</mark>
        {after}
        {start >= 0 && end + after.length < text.length && '…'}
      </blockquote>
    </figure>
  );
}

function Reasoning({ decision }: { decision: EligibilityView }) {
  const model = decision.provenance === 'sol';
  return (
    <>
      <section className="ticket-reasoning" aria-labelledby="reasoning-title">
        <h2 id="reasoning-title">How it got here</h2>
        <ol>
          {model && (
            <li>
              <strong>1 · rule</strong>
              <span>The rules found wording for Sol to review.</span>
              <span className="muted">inconclusive</span>
            </li>
          )}
          <li>
            <strong>{model ? '2 · sol' : `1 · ${decision.provenance}`}</strong>
            <span>
              {decision.rationale || plainLabel(decision.reason)}
              {decision.ruleId && (
                <span className="muted"> · {decision.ruleId}</span>
              )}
            </span>
            <span className="muted">
              {decision.decision === 'review'
                ? 'needs review'
                : decision.decision}
            </span>
          </li>
          <li className="your-decision">
            <strong>{model ? '3' : '2'} · you</strong>
            <span>
              Your decision is recorded with your review as its provenance.
            </span>
            <span>waiting</span>
          </li>
        </ol>
      </section>
      {(decision.model || decision.promptVersion) && (
        <p className="mono muted ticket-model">
          {decision.model && `model ${decision.model}`}
          {decision.model && decision.promptVersion && ' · '}
          {decision.promptVersion && `prompt ${decision.promptVersion}`}
          {decision.inputTokens !== null && ` · ${decision.inputTokens} in`}
          {decision.outputTokens !== null && ` / ${decision.outputTokens} out`}
          {(decision.inputTokens !== null || decision.outputTokens !== null) &&
            ' tokens'}
        </p>
      )}
    </>
  );
}

function ScreeningProfile() {
  return (
    <section className="ticket-aside-section">
      <h2>Pilot screening assumptions</h2>
      <dl className="ticket-profile">
        <dt>Status</dt>
        <dd>F-1 OPT</dd>
        <dt>Authorized now</dt>
        <dd>Yes</dd>
        <dt>Future sponsorship</dt>
        <dd>H-1B needed</dd>
      </dl>
    </section>
  );
}

export function TicketPage({
  tickets,
  jobs,
  selectedId,
  now,
  updatedAt,
  onChanged,
}: {
  tickets: Ticket[];
  jobs: Job[] | null;
  selectedId: string | undefined;
  now: number;
  updatedAt: number;
  onChanged: () => Promise<void>;
}) {
  const [eligibility, setEligibility] = useState<EligibilityLedger | null>(
    null,
  );
  const [outreach, setOutreach] = useState<OutreachView | null>(null);
  const [loading, setLoading] = useState(true);
  const [dataError, setDataError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (updatedAt === 0) return;
    let active = true;
    setDataError('');
    void Promise.allSettled([
      api<EligibilityLedger>('/api/eligibility'),
      api<OutreachView>('/api/outreach'),
    ]).then(([decisions, outreach]) => {
      if (!active) return;
      if (decisions.status === 'fulfilled') setEligibility(decisions.value);
      if (outreach.status === 'fulfilled') setOutreach(outreach.value);
      if (decisions.status === 'rejected' || outreach.status === 'rejected') {
        setDataError('Some review details could not be loaded.');
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [updatedAt]);

  const ordered = tickets.toReversed();
  const index = Math.max(
    0,
    ordered.findIndex((item) => item.id === selectedId),
  );
  const ticket = ordered[index];
  const decision = eligibility?.decisions.find(
    (item) => item.ticketId === ticket?.id && item.ticketOpen,
  );
  const job = jobs?.find((item) => item.id === ticket?.jobId);
  const outreachTicket =
    outreach?.positions.some((item) => item.ticket?.id === ticket?.id) ?? false;
  const lane = ticket
    ? ticketLane(
        ticket,
        outreachTicket ||
          ['review_outreach', 'reconcile_email'].includes(ticket.resolveAction),
      )
    : null;
  const eligibilityTicket = !!(
    decision || ticket?.resolveAction === 'decide_eligibility'
  );
  const previous = ordered[index - 1];
  const next = ordered[index + 1];

  async function act(action: 'pass' | 'exclude' | 'retry' | 'defer') {
    if (!ticket || busy) return;
    setBusy(true);
    setError('');
    const root = `/api/eligibility/tickets/${ticket.id}`;
    const request =
      action === 'defer'
        ? {
            url: `/api/tickets/${ticket.id}/resolve`,
            body: { outcome: 'deferred', value: 'Deferred from dashboard' },
          }
        : action === 'retry'
          ? { url: `${root}/retry`, body: {} }
          : {
              url: `${root}/decide`,
              body: { decision: action === 'pass' ? 'passed' : 'excluded' },
            };
    try {
      await api(request.url, {
        method: 'POST',
        body: JSON.stringify(request.body),
      });
      await onChanged();
      if (window.location.hash === ticketHref(ticket.id))
        window.location.hash =
          (next ?? previous) ? ticketHref((next ?? previous)!.id) : '#tickets';
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!ticket) {
    return (
      <main id="main-content" className="lane-page">
        <h1>Tickets</h1>
        <p className="muted">
          {jobs ? 'No open tickets.' : 'Loading tickets…'}
        </p>
        <a className="mono" href="#eligibility">
          eligibility history →
        </a>
      </main>
    );
  }
  return (
    <main className="ledger-layout ticket-layout" id="main-content">
      <section
        className="ledger-content ticket-content"
        aria-labelledby="ticket-title"
      >
        <div>
          <div className="eyebrow accent">{ticket.cause}</div>
          <h1 id="ticket-title">
            {decision?.evidence && ticket.cause === 'eligibility_ambiguity'
              ? 'Does this wording exclude you?'
              : ticket.question}
          </h1>
          <div className="muted">
            {ticket.role} · {ticket.employer}
            {job && (
              <>
                {' '}
                · <span className="mono">{jobIdentity(job)}</span>
              </>
            )}
          </div>
        </div>
        {decision && <Evidence decision={decision} job={job} />}
        {decision && <Reasoning decision={decision} />}
        {!eligibilityTicket && ticket.choices.length > 0 && (
          <section
            className="ticket-choices"
            aria-labelledby="ticket-choices-title"
          >
            <h2 id="ticket-choices-title">Options</h2>
            <ul>
              {ticket.choices.map((choice, index) => (
                <li key={index}>{choice}</li>
              ))}
            </ul>
          </section>
        )}
        {job && (
          <details className="ticket-posting">
            <summary>Original posting</summary>
            <p className="job-links">
              <a href={job.discoveryUrl} target="_blank" rel="noreferrer">
                Discovery ↗
              </a>
              <a href={job.applicationUrl} target="_blank" rel="noreferrer">
                Application ↗
              </a>
            </p>
            <p className="posting-text">{job.postingText}</p>
          </details>
        )}
        {dataError && <p role="alert">{dataError}</p>}
      </section>
      <aside
        className="ledger-rail ticket-rail"
        aria-labelledby="ticket-decide-title"
      >
        <section>
          <h2 id="ticket-decide-title">Decide</h2>
          <div className="ticket-actions">
            {[
              'required_file',
              'uncertain_submission',
              'unsupported_form',
            ].includes(ticket.cause) && (
              <ApplicationTicket
                key={ticket.id}
                ticket={ticket}
                onChanged={onChanged}
              />
            )}
            {eligibilityTicket && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act('pass')}
                >
                  pass · continue
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void act('exclude')}
                >
                  exclude · stop this position
                </button>
              </>
            )}
            {decision?.ticketCause === 'provider_limit' && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void act('retry')}
              >
                retry Sol
              </button>
            )}
            {lane &&
              (!loading || ticket.resolveAction.startsWith('answer_')) && (
                <a className="button-link" href={`#${lane.page}/${ticket.id}`}>
                  {lane.label} →
                </a>
              )}
            {ticket.cause !== 'uncertain_submission' && (
              <button
                type="button"
                className="quiet-button"
                disabled={busy}
                onClick={() => void act('defer')}
              >
                defer · stop for now
              </button>
            )}
          </div>
          {error && <p role="alert">{error}</p>}
        </section>
        {eligibilityTicket && <ScreeningProfile />}
        <section className="ticket-aside-section">
          <h2>While this waits</h2>
          <p className="muted">
            {eligibilityTicket
              ? 'Screening is paused pending your decision. Cap and hold checks run again when the position resumes.'
              : `This ticket has been open for ${age(ticket.openedAt, now)}.`}
          </p>
        </section>
        <section className="ticket-aside-section">
          <details open={ordered.length > 1 ? undefined : false}>
            <summary>Open tickets ({ordered.length})</summary>
            <ul className="ticket-index">
              {ordered.map((item) => (
                <li key={item.id}>
                  <a
                    href={ticketHref(item.id)}
                    aria-current={item.id === ticket.id ? 'page' : undefined}
                  >
                    {item.employer} · {item.role}
                  </a>
                </li>
              ))}
            </ul>
          </details>
          <a className="mono history-link" href="#eligibility">
            eligibility history →
          </a>
        </section>
        {(previous || next) && (
          <nav
            className="ticket-pagination mono"
            aria-label="Browse open tickets"
          >
            {previous && <a href={ticketHref(previous.id)}>← prev ticket</a>}
            {next && (
              <a className="next-ticket" href={ticketHref(next.id)}>
                next ticket →
              </a>
            )}
          </nav>
        )}
      </aside>
    </main>
  );
}
