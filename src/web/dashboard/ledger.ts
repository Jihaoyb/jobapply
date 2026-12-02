import { useEffect, useState } from 'react';
import type { Job, Ticket } from '../../shared/contracts.js';
import type {
  EligibilityGateView,
  EligibilityView,
} from '../../shared/eligibility.js';
import { identityKeyFromUrl } from '../../server/identity/normalize.js';

export interface Pairing {
  id: string;
  label: string;
  revokedAt: string | null;
  workerEnabled?: boolean;
}

export interface EligibilityLedger {
  decisions: EligibilityView[];
  gate: EligibilityGateView;
}

export const sections = [
  'queue',
  'tickets',
  'employers',
  'answers',
  'outreach',
  'report',
] as const;
type Section = (typeof sections)[number] | 'setup' | 'eligibility';

const readRoute = () => window.location.hash.slice(1).split('/');

export function useLedgerRoute() {
  const [[path, selectedId], setRoute] = useState(readRoute);
  useEffect(() => {
    const onHashChange = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  const knownSections: readonly string[] = [
    ...sections,
    'setup',
    'eligibility',
  ];
  const section = knownSections.includes(path) ? (path as Section) : 'queue';
  return { section, selectedId };
}

export const ticketHref = (id: string) => `#tickets/${id}`;
export const plainLabel = (value: string) => value.replaceAll('_', ' ');

export function age(date: string, now: number) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(date)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

export function jobIdentity(job: Job) {
  return (
    identityKeyFromUrl(job.applicationUrl)?.key ??
    identityKeyFromUrl(job.discoveryUrl)?.key ??
    job.applicationHost
  );
}

export function ticketAction(ticket: Ticket) {
  switch (ticket.resolveAction) {
    case 'answer_once':
    case 'answer_employer':
    case 'answer_global':
      return 'answer';
    case 'decide_eligibility':
      return 'decide';
    case 'resolve_employer':
    case 'resolve_import':
      return 'resolve';
    case 'defer':
      return 'defer';
    default:
      return 'review';
  }
}

export function ticketLane(ticket: Ticket, outreach: boolean) {
  if (outreach) return { page: 'outreach', label: 'Open outreach review' };
  switch (ticket.resolveAction) {
    case 'answer_once':
    case 'answer_employer':
    case 'answer_global':
      return { page: 'answers', label: 'Answer this question' };
    case 'resolve_employer':
    case 'resolve_import':
      return { page: 'employers', label: 'Resolve employer identity' };
    default:
      return null;
  }
}
