import { useEffect, useState } from 'react';
import type { Job, LedgerEvent, Ticket } from '../../shared/contracts.js';
import type { EligibilityView } from '../../shared/eligibility.js';
import type { EmployerView, QueueItemView } from '../../shared/identity.js';
import type { OutreachView } from '../../shared/outreach.js';
import { api } from '../api.js';
import {
  age,
  jobIdentity,
  plainLabel,
  ticketAction,
  ticketHref,
} from './ledger.js';

const metrics = [
  ['selected', 'selected'],
  ['duplicate', 'duplicate'],
  ['capped', 'capped'],
  ['eligibility_excluded', 'excluded'],
  ['ready', 'ready'],
  ['paused', 'paused'],
  ['confirmed', 'confirmed'],
] as const;

const jobStates: Record<Job['status'], { mark: string; label: string }> = {
  captured: { mark: '·', label: 'captured' },
  duplicate: { mark: '=', label: 'duplicate' },
  capped: { mark: '◷', label: 'capped' },
  eligibility_pending: { mark: '◷', label: 'screening pending' },
  eligibility_excluded: { mark: '×', label: 'excluded' },
  ready: { mark: '■', label: 'ready' },
  paused: { mark: '□', label: 'paused' },
  submitting: { mark: '→', label: 'submitting' },
  uncertain: { mark: '?', label: 'uncertain' },
  confirmed: { mark: '✓', label: 'confirmed' },
  deferred: { mark: '–', label: 'deferred' },
};

interface QueueData {
  employers?: EmployerView[];
  items?: QueueItemView[];
  settings?: { limit: number; windowMonths: number };
  decisions?: EligibilityView[];
  events?: LedgerEvent[];
  outreach?: OutreachView;
}

function useQueueData(updatedAt: number) {
  const [data, setData] = useState<QueueData>({});
  const [error, setError] = useState('');
  useEffect(() => {
    if (updatedAt === 0) return;
    let active = true;
    async function read<K extends keyof QueueData>(
      key: K,
      request: Promise<QueueData[K]>,
    ) {
      try {
        const value = await request;
        if (active) setData((previous) => ({ ...previous, [key]: value }));
      } catch {
        if (active) setError('Some position details could not be loaded.');
      }
    }
    setError('');
    void read(
      'employers',
      api<{ employers: EmployerView[] }>('/api/identity/employers').then(
        (result) => result.employers,
      ),
    );
    void read(
      'items',
      api<{ items: QueueItemView[] }>('/api/identity/queue').then(
        (result) => result.items,
      ),
    );
    void read(
      'settings',
      api<{ limit: number; windowMonths: number }>(
        '/api/identity/cap-settings',
      ),
    );
    void read(
      'decisions',
      api<{ decisions: EligibilityView[] }>('/api/eligibility').then(
        (result) => result.decisions,
      ),
    );
    void read(
      'events',
      api<{ events: LedgerEvent[] }>('/api/events').then(
        (result) => result.events,
      ),
    );
    void read('outreach', api<OutreachView>('/api/outreach'));
    return () => {
      active = false;
    };
  }, [updatedAt]);
  return { data, error };
}

function Counts({
  jobs,
  events,
}: {
  jobs: Job[] | null;
  events?: LedgerEvent[];
}) {
  const totals = new Map<Job['status'], number>();
  const positionIds = new Set<string>();
  for (const job of jobs ?? []) {
    totals.set(job.status, (totals.get(job.status) ?? 0) + 1);
    positionIds.add(job.id);
  }
  const selected =
    jobs && events
      ? new Set(
          events
            .filter(
              (event) =>
                event.name === 'job.selected' &&
                event.jobId &&
                positionIds.has(event.jobId),
            )
            .map((event) => event.jobId),
        ).size
      : null;
  const limitedSelection =
    jobs &&
    events?.length === 1000 &&
    jobs.some((job) => job.createdAt < events[0].occurredAt);
  return (
    <dl className="ledger-counts" aria-label="Counts for recent positions">
      {metrics.map(([key, label]) => (
        <div key={key}>
          <dt>{label}</dt>
          <dd>
            {key === 'selected'
              ? selected === null
                ? '—'
                : `${selected}${limitedSelection ? '+' : ''}`
              : jobs
                ? (totals.get(key) ?? 0)
                : '—'}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function jobNote(
  job: Job,
  ticket: Ticket | undefined,
  item: QueueItemView | undefined,
  decision: EligibilityView | undefined,
  outreach: OutreachView['positions'][number] | undefined,
  queuePosition: number | undefined,
  primary: Job | undefined,
) {
  if (job.status === 'paused') {
    if (ticket?.resolveAction === 'decide_eligibility')
      return 'eligibility review';
    if (ticket?.resolveAction === 'review_outreach') return 'outreach review';
    if (ticket) return plainLabel(ticket.cause);
  }
  if (job.status === 'eligibility_excluded' && decision?.evidence) {
    const quote =
      decision.evidence.length > 110
        ? `${decision.evidence.slice(0, 107)}…`
        : decision.evidence;
    return `${decision.provenance}: “${quote}”`;
  }
  if (job.status === 'duplicate' && primary)
    return `linked to ${primary.title}`;
  if (job.status === 'capped' && item?.nextAvailableDate)
    return `next available ${item.nextAvailableDate}`;
  if (outreach?.review?.status === 'ready') return 'outreach drafted';
  if (outreach?.delivery?.status === 'accepted') return 'email accepted';
  if (item?.holdReason) return plainLabel(item.holdReason);
  if (item?.state === 'active') return 'active in queue';
  if (queuePosition) return `queued, position ${queuePosition}`;
  if (!job.supportedHost && job.status === 'captured')
    return 'unsupported application host';
  return null;
}

function Positions({
  jobs,
  tickets,
  data,
  now,
  onJob,
}: {
  jobs: Job[] | null;
  tickets: Ticket[];
  data: QueueData;
  now: number;
  onJob: (job: Job) => void;
}) {
  const employers = new Map(
    data.employers?.map((employer) => [employer.id, employer]),
  );
  const queue = new Map(data.items?.map((item) => [item.jobId, item]));
  const queuePositions = new Map(
    data.items
      ?.filter((item) => item.state === 'queued')
      .map((item, index) => [item.jobId, index + 1]),
  );
  const decisions = new Map(
    data.decisions?.map((decision) => [decision.jobId, decision]),
  );
  const openTickets = new Map(tickets.map((ticket) => [ticket.jobId, ticket]));
  const outreachPositions = new Map(
    data.outreach?.positions.map((position) => [position.jobId, position]),
  );
  const jobsById = new Map(jobs?.map((job) => [job.id, job]));
  const duplicateJobs = new Map<string, string>();
  for (const event of data.events ?? []) {
    if (
      event.name === 'job.duplicate' &&
      event.jobId &&
      'existingJobId' in event.payload
    ) {
      duplicateJobs.set(event.jobId, event.payload.existingJobId);
    }
  }
  return (
    <div
      className="positions-scroll"
      tabIndex={0}
      role="region"
      aria-label="Positions table"
    >
      <table className="positions-table">
        <colgroup>
          <col />
          <col />
          <col />
          <col />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Role</th>
            <th scope="col">Employer · identity key</th>
            <th scope="col">State</th>
            <th scope="col">Cap</th>
            <th scope="col">Age</th>
          </tr>
        </thead>
        <tbody>
          {!jobs ? (
            <tr>
              <td colSpan={5}>
                <p className="muted" role="status">
                  Loading positions…
                </p>
              </td>
            </tr>
          ) : jobs.length === 0 ? (
            <tr>
              <td colSpan={5}>
                <p className="muted">
                  No jobs captured yet. Add a posting or save one with the
                  extension.
                </p>
              </td>
            </tr>
          ) : (
            jobs.map((job) => {
              const employer = job.canonicalEmployerId
                ? employers.get(job.canonicalEmployerId)
                : undefined;
              const state = jobStates[job.status];
              const ticket = openTickets.get(job.id);
              const note = jobNote(
                job,
                ticket,
                queue.get(job.id),
                decisions.get(job.id),
                outreachPositions.get(job.id),
                queuePositions.get(job.id),
                jobsById.get(duplicateJobs.get(job.id) ?? ''),
              );
              return (
                <tr key={job.id}>
                  <th scope="row">
                    <button
                      type="button"
                      className="title-button"
                      onClick={() => onJob(job)}
                    >
                      {job.title}
                    </button>
                  </th>
                  <td>
                    {employer?.name ?? job.employer}
                    <span className="position-key">{jobIdentity(job)}</span>
                  </td>
                  <td className="position-state">
                    {ticket ? (
                      <a href={ticketHref(ticket.id)}>
                        <span aria-hidden="true">{state.mark} </span>
                        {state.label}
                      </a>
                    ) : (
                      <strong>
                        <span aria-hidden="true">{state.mark} </span>
                        {state.label}
                      </strong>
                    )}
                    {note && <span className="muted"> · {note}</span>}
                  </td>
                  <td className="mono">
                    {employer
                      ? `${employer.cap.count}/${employer.cap.limit}`
                      : '—'}
                  </td>
                  <td className="mono muted">
                    <time
                      dateTime={job.createdAt}
                      title={new Date(job.createdAt).toLocaleString()}
                    >
                      {age(job.createdAt, now)}
                    </time>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

function NeedsYou({
  tickets,
  data,
  now,
}: {
  tickets: Ticket[];
  data: QueueData;
  now: number;
}) {
  const latest = tickets.toReversed();
  const decisions = new Map(
    data.decisions?.map((decision) => [decision.ticketId, decision]),
  );
  const active = data.items?.find((item) => item.state === 'active');
  const next = data.items?.find(
    (item) => item.state === 'queued' && !item.holdReason,
  );
  const paused = data.items?.filter((item) => item.state === 'paused').length;
  return (
    <aside className="needs-you ledger-rail" aria-labelledby="needs-you-title">
      <h2 id="needs-you-title">
        Needs you <span className="mono accent">{tickets.length}</span>
      </h2>
      {latest.length === 0 ? (
        <p className="muted">No open tickets.</p>
      ) : (
        <ul className="needs-you-list">
          {latest.slice(0, 3).map((ticket) => {
            const decision = decisions.get(ticket.id);
            const question = decision?.evidence
              ? `“${decision.evidence}”`
              : ticket.question;
            return (
              <li key={ticket.id}>
                <div className="eyebrow">
                  {ticket.cause} ·{' '}
                  <time dateTime={ticket.openedAt}>
                    {age(ticket.openedAt, now)}
                  </time>
                </div>
                <div className="needs-you-question">{question}</div>
                <div className="muted">
                  {ticket.employer} · {ticket.role}
                </div>
                <a className="mono" href={ticketHref(ticket.id)}>
                  {ticketAction(ticket)} →
                  <span className="sr-only">
                    {' '}
                    {ticket.role} at {ticket.employer}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
      {latest.length > 3 && (
        <a className="mono" href="#tickets">
          all {latest.length} tickets →
        </a>
      )}
      <div className="worker-summary">
        <strong>worker</strong>
        <div>
          {active
            ? `active: ${active.employer} · ${active.title}`
            : data.items
              ? 'no active position'
              : 'queue state unavailable'}
        </div>
        {paused ? (
          <div>
            {paused} paused {paused === 1 ? 'position' : 'positions'}
          </div>
        ) : null}
        {next && (
          <div>next: {next.employer} · rechecks cap and hold on dequeue</div>
        )}
      </div>
    </aside>
  );
}

export function Queue({
  jobs,
  tickets,
  updatedAt,
  now,
  onAdd,
  onJob,
  onRefresh,
}: {
  jobs: Job[] | null;
  tickets: Ticket[];
  updatedAt: number;
  now: number;
  onAdd: () => void;
  onJob: (job: Job) => void;
  onRefresh: () => void;
}) {
  const { data, error } = useQueueData(updatedAt);
  return (
    <>
      <Counts jobs={jobs} events={data.events} />
      <main className="ledger-layout queue-layout" id="main-content">
        <section className="ledger-content">
          <div className="positions-heading">
            <h1>Positions</h1>
            {data.settings && (
              <span className="mono muted">
                one worker, one tab · cap {data.settings.limit} per employer per{' '}
                {data.settings.windowMonths}{' '}
                {data.settings.windowMonths === 1 ? 'month' : 'months'}
              </span>
            )}
            <button type="button" className="add-button" onClick={onAdd}>
              + add posting
            </button>
          </div>
          <Positions
            jobs={jobs}
            tickets={tickets}
            data={data}
            now={now}
            onJob={onJob}
          />
          {error && <p role="alert">{error}</p>}
          <div className="queue-footer mono muted">
            {jobs?.length === 200 && (
              <span>Showing the 200 most recent positions.</span>
            )}
            <button type="button" className="text-button" onClick={onRefresh}>
              Refresh ledger
            </button>
          </div>
        </section>
        <NeedsYou tickets={tickets} data={data} now={now} />
      </main>
    </>
  );
}
