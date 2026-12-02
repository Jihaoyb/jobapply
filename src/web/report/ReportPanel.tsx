import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../api.js';
import { ticketHref } from '../dashboard/ledger.js';
import {
  funnelHosts,
  pauseCategoryLabel,
  sampleOutcomes,
  type Count,
  type FunnelHost,
  type FunnelStageKey,
  type PilotReport,
  type ReportResponse,
  type ReviewSample,
} from '../../shared/report.js';
import './report.css';

const hostName: Record<FunnelHost, string> = {
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  other: 'Other hosts',
};
const primaryStages: readonly FunnelStageKey[] = [
  'selected',
  'duplicate',
  'capped',
  'eligibilityExcluded',
  'confirmed',
  'outreachReviewed',
  'emailAccepted',
  'linkedinRecorded',
];
const compactStage: Partial<Record<FunnelStageKey, string>> = {
  eligibilityExcluded: 'eligibility-excluded',
  emailAccepted: 'email accepted',
  linkedinRecorded: 'linkedin recorded',
};
const correctionLabels = {
  edited_draft: 'edited drafts',
  changed_ranking: 'changed rankings',
  missed_restriction: 'missed restrictions',
  reversed_exclusion: 'reversed exclusions',
} as const;
const correctionOrder = Object.keys(correctionLabels);
const show = (value: Count) => (value === null ? 'absent' : String(value));
const label = (value: string) => value.replaceAll('_', ' ');
const lowerFirst = (value: string) =>
  value.slice(0, 1).toLowerCase() + value.slice(1);

function duration(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

interface Bar {
  key: string;
  label: string;
  value: number | null;
  text: ReactNode;
}

function Bars({ rows, max, name }: { rows: Bar[]; max: number; name: string }) {
  return (
    <ul className="bars" aria-label={name}>
      {rows.map((row) => (
        <li key={row.key} className={row.value === null ? 'absent' : undefined}>
          <span className="bar-label">{row.label}</span>
          <svg
            className="bar-track"
            viewBox="0 0 100 10"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {row.value === null ? (
              <rect className="bar-gap" x="0.5" y="0.5" width="99" height="9" />
            ) : (
              <rect
                className="bar-fill"
                width={max ? Math.min(100, (row.value / max) * 100) : 0}
                height="10"
              />
            )}
          </svg>
          <span className="bar-value">{row.text}</span>
        </li>
      ))}
    </ul>
  );
}

function Funnel({ report }: { report: PilotReport }) {
  const { stages } = report.funnel;
  const summary = stages.filter((stage) => primaryStages.includes(stage.key));
  return (
    <section className="chart chart-funnel" aria-labelledby="funnel-title">
      <h2 id="funnel-title">1 · Application funnel</h2>
      <p className="chart-unit">distinct jobs</p>
      <Bars
        name="Funnel stages"
        max={stages[0]?.total ?? 0}
        rows={summary.map((stage) => ({
          key: stage.key,
          label: compactStage[stage.key] ?? lowerFirst(stage.label),
          value: stage.total,
          text:
            stage.total === null ? 'absent' : <strong>{stage.total}</strong>,
        }))}
      />
      <p className="chart-footnote">
        Email acceptance and manual LinkedIn invitations are counted separately.
      </p>
    </section>
  );
}

function Pauses({ report }: { report: PilotReport }) {
  const causes = report.pauses.causes.toSorted(
    (a, b) => (b.waitingMs ?? -1) - (a.waitingMs ?? -1),
  );
  return (
    <section className="chart chart-pauses" aria-labelledby="pauses-title">
      <h2 id="pauses-title">2 · Pauses by cause</h2>
      <p className="chart-unit">jobs affected · waiting time</p>
      <Bars
        name="Waiting time by pause cause"
        max={causes[0]?.waitingMs ?? 0}
        rows={causes.slice(0, 6).map((cause) => ({
          key: cause.cause,
          label: lowerFirst(cause.label),
          value: cause.waitingMs,
          text:
            cause.waitingMs === null ? (
              'absent'
            ) : (
              <>
                <strong>{cause.distinctJobs}</strong>{' '}
                <span className="muted">· {duration(cause.waitingMs)}</span>
              </>
            ),
        }))}
      />
      <p className="chart-footnote">
        Bars show waiting time. Open pauses accrue until the report cutoff.
      </p>
    </section>
  );
}

function Corrections({ report }: { report: PilotReport }) {
  const { rows, samples } = report.corrections;
  const ordered = rows.toSorted(
    (a, b) => correctionOrder.indexOf(a.key) - correctionOrder.indexOf(b.key),
  );
  return (
    <section
      className="chart chart-corrections"
      aria-labelledby="corrections-title"
    >
      <h2 id="corrections-title">3 · Corrections</h2>
      <p className="chart-unit">corrected of reviewed</p>
      <Bars
        name="Correction rates"
        max={1}
        rows={ordered.map((row) => ({
          key: row.key,
          label: correctionLabels[row.key],
          value: row.rate,
          text:
            row.reviewed === null ? (
              'absent'
            ) : row.rate === null ? (
              <span title="No completed reviews">no reviews</span>
            ) : (
              <>
                <strong>{row.corrections}</strong>{' '}
                <span className="muted">of {row.reviewed}</span>
              </>
            ),
        }))}
      />
      <p className="chart-footnote">
        Sample: {samples.passed.sampled} passed and {samples.excluded.sampled}{' '}
        excluded. {samples.passed.reviewed} passed and{' '}
        {samples.excluded.reviewed} excluded reviews completed.
      </p>
    </section>
  );
}

function BottleneckCard({ report }: { report: PilotReport }) {
  const bottleneck = report.bottleneck;
  const name = bottleneck ? pauseCategoryLabel(bottleneck.cause) : '';
  return (
    <div className="bottleneck-card">
      <section
        className="bottleneck-observed"
        aria-labelledby="bottleneck-title"
      >
        <div className="eyebrow accent">Largest observed bottleneck</div>
        <h2 id="bottleneck-title">
          {bottleneck
            ? `${name.charAt(0).toUpperCase() + name.slice(1)}: ${duration(bottleneck.waitingMs)} waiting`
            : 'No pauses recorded'}
        </h2>
        {bottleneck && (
          <>
            <p className="muted">
              {bottleneck.distinctJobs}{' '}
              {bottleneck.distinctJobs === 1 ? 'job' : 'jobs'} affected across{' '}
              {bottleneck.episodes}{' '}
              {bottleneck.episodes === 1 ? 'pause' : 'pauses'}.
            </p>
            {bottleneck.records.length > 0 && (
              <details>
                <summary>
                  Affected{' '}
                  {bottleneck.records.length === 1 ? 'ticket' : 'tickets'}
                </summary>
                <ul className="records">
                  {bottleneck.records.map((record) => (
                    <li key={record.pauseId}>
                      <div>
                        <strong>
                          {record.employer} · {record.title}
                        </strong>
                        {record.question && (
                          <p className="muted">{record.question}</p>
                        )}
                        {!record.closedAt && (
                          <a
                            className="mono"
                            href={ticketHref(record.ticketId)}
                          >
                            view open ticket →
                          </a>
                        )}
                      </div>
                      <span className="muted mono">
                        {duration(record.waitingMs)} ·{' '}
                        {record.closedAt ? 'closed' : 'open'} ·{' '}
                        {record.ticketId.slice(0, 8)}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>
      <section
        className="bottleneck-improvement"
        aria-labelledby="improvement-title"
      >
        <h2 id="improvement-title" className="eyebrow">
          One improvement
        </h2>
        <p className="muted">No improvement recorded.</p>
      </section>
    </div>
  );
}

function ReportDetails({ report }: { report: PilotReport }) {
  const { stages, hostCoverage } = report.funnel;
  const { totals } = report.pauses;
  const { samples, outreach } = report.corrections;
  return (
    <details className="report-details">
      <summary>Coverage, all stages and counts by host</summary>
      <p className="muted">
        Clock {report.coverage.clockSource} from{' '}
        {new Date(report.coverage.clockStart).toLocaleString()} · cutoff{' '}
        {new Date(report.coverage.cutoff).toLocaleString()}
      </p>
      <p className="muted">{report.funnel.coverageLabel}</p>
      <div
        className="report-table-scroll"
        role="region"
        aria-label="Application funnel by host"
        tabIndex={0}
      >
        <table>
          <caption>Application funnel by host</caption>
          <thead>
            <tr>
              <th scope="col">Stage</th>
              <th scope="col">Total</th>
              {funnelHosts.map((host) => (
                <th scope="col" key={host}>
                  {hostName[host]}
                  <span className="muted">
                    {host === 'other'
                      ? 'no adapter'
                      : hostCoverage[host].live
                        ? `from ${hostCoverage[host].from!.slice(0, 10)} · ${hostCoverage[host].days} d`
                        : 'not live'}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {stages.map((stage) => (
              <tr key={stage.key}>
                <th scope="row">{stage.label}</th>
                <td>{show(stage.total)}</td>
                {funnelHosts.map((host) => (
                  <td
                    key={host}
                    className={stage.byHost[host] === null ? 'gap' : undefined}
                  >
                    {show(stage.byHost[host])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">
        Intended stops: {report.intendedStops.duplicate} duplicate,{' '}
        {report.intendedStops.capped} capped,{' '}
        {report.intendedStops.eligibilityExcluded} eligibility excluded.
      </p>
      <p className="muted">{report.pauses.coverageLabel}</p>
      <div
        className="report-table-scroll"
        role="region"
        aria-label="Pause totals by cause"
        tabIndex={0}
      >
        <table>
          <caption>Pause totals by cause</caption>
          <thead>
            <tr>
              <th scope="col">Cause</th>
              <th scope="col">Jobs</th>
              <th scope="col">Pauses</th>
              <th scope="col">Open</th>
              <th scope="col">Waiting</th>
            </tr>
          </thead>
          <tbody>
            {report.pauses.causes.map((cause) => (
              <tr key={cause.cause}>
                <th scope="row">{cause.label}</th>
                <td>{show(cause.distinctJobs)}</td>
                <td>{show(cause.episodes)}</td>
                <td>{show(cause.openEpisodes)}</td>
                <td>
                  {cause.waitingMs === null
                    ? 'absent'
                    : duration(cause.waitingMs)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">
        Total: {duration(totals.waitingMs)} across {totals.episodes} pauses on{' '}
        {totals.distinctJobs} distinct jobs, with {totals.openEpisodes} open.
      </p>
      <p className="muted">{report.corrections.coverageLabel}</p>
      <p className="muted">
        Passed sample: {samples.passed.sampled} selected of{' '}
        {samples.passed.available}, {samples.passed.reviewed} reviewed,{' '}
        {samples.passed.pending} pending. Excluded sample:{' '}
        {samples.excluded.sampled} selected of {samples.excluded.available},{' '}
        {samples.excluded.reviewed} reviewed, {samples.excluded.pending}{' '}
        pending. Outreach reviewed: {show(outreach.reviewed)}.
      </p>
      {report.bottleneck && <p className="muted">{report.bottleneck.rule}</p>}
    </details>
  );
}

function Samples({ onChanged }: { onChanged: () => Promise<void> }) {
  const [samples, setSamples] = useState<ReviewSample[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function refresh() {
    setSamples(
      (await api<{ samples: ReviewSample[] }>('/api/report/samples')).samples,
    );
  }
  useEffect(() => {
    void refresh().catch((e) => setError(e.message));
  }, []);
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
      await Promise.all([refresh(), onChanged()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const pending = samples.filter(
    (s) => s.outcome === null || s.outcome === 'deferred',
  );
  return (
    <section className="report-samples" aria-labelledby="samples-title">
      <h3 id="samples-title">Review sample</h3>
      <p className="muted">
        Ten passed and ten excluded postings, or all available. Only completed
        reviews count toward the corrections chart.
      </p>
      <button
        className="secondary"
        disabled={busy}
        onClick={() =>
          void run(() =>
            api('/api/report/samples', { method: 'POST', body: '{}' }),
          )
        }
      >
        Draw sample
      </button>
      <ul className="records">
        {pending.map((s) => (
          <li key={s.sampleId}>
            <span>
              {s.employer} · {s.title}{' '}
              <span className="muted">({s.group})</span>
            </span>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const outcome = new FormData(event.currentTarget).get(
                  'outcome',
                );
                void run(() =>
                  api(`/api/report/samples/${s.sampleId}/complete`, {
                    method: 'POST',
                    body: JSON.stringify({ outcome }),
                  }),
                );
              }}
            >
              <select name="outcome" aria-label="Review outcome">
                {sampleOutcomes[s.group].map((o) => (
                  <option key={o} value={o}>
                    {label(o)}
                  </option>
                ))}
              </select>
              <button className="text-button" disabled={busy}>
                Record review
              </button>
            </form>
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function ReportPanel({
  onReport,
}: { onReport?: (report: PilotReport | null) => void } = {}) {
  const [report, setReport] = useState<ReportResponse | null>(null);
  const [error, setError] = useState('');
  async function refresh() {
    const data = await api<ReportResponse>('/api/report');
    setReport(data);
    onReport?.(data.status === 'ready' ? data : null);
  }
  useEffect(() => {
    void refresh().catch((error: Error) => setError(error.message));
  }, []);
  const ready = report?.status === 'ready' ? report : null;
  const live = ready?.coverage.hostsLive.join(', ');
  return (
    <section className="report" aria-labelledby="report-title">
      <div className="report-heading">
        <h1 id="report-title">Seven-day report</h1>
        {ready && (
          <span className="mono muted">
            coverage: {live ? `${live} live` : 'no live hosts'} · outreach{' '}
            {ready.coverage.outreach.live ? 'live' : 'not covered'} · counts
            reconcile to ledger events
          </span>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!report ? (
        !error && <p role="status">Loading report…</p>
      ) : report.status !== 'ready' ? (
        <p className="muted">{report.reason}</p>
      ) : (
        <>
          <div className="report-charts">
            <Funnel report={report} />
            <Pauses report={report} />
            <Corrections report={report} />
          </div>
          <BottleneckCard report={report} />
          <ReportDetails report={report} />
          <Samples onChanged={refresh} />
        </>
      )}
    </section>
  );
}
