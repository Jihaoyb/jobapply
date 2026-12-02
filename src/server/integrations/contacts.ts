import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Database } from '../db.js';
import type { ApolloClient, ApolloPerson } from '../outreach/apollo.js';
import type { ContactProviderId } from './store.js';

// A common boundary lets the user's saved selection choose the runtime provider.
export type ContactProvider = ApolloClient;
export function hunterClient(
  apiKey: string | undefined,
  transport: typeof fetch = fetch,
): ContactProvider {
  async function call(
    path: string,
    params: Record<string, string> = {},
    body?: unknown,
  ) {
    if (!apiKey) throw new Error('Connect Hunter in Settings');
    const url = new URL(`https://api.hunter.io/v2/${path}`);
    url.search = new URLSearchParams({ ...params, api_key: apiKey }).toString();
    let response: Response;
    try {
      response = await transport(url.href, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        ...(body
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          : {}),
      });
    } catch {
      throw new Error('Hunter is unavailable; retry later');
    }
    if (!response.ok)
      throw new Error(
        `Hunter refused the request (${response.status}); check account access and credits`,
      );
    try {
      return ((await response.json()) as { data: any }).data;
    } catch {
      throw new Error('Hunter returned an unreadable response');
    }
  }
  return {
    configured: !!apiKey,
    async verify() {
      try {
        const a = await call('account');
        return {
          ok: true,
          checks: [
            {
              name: 'Account',
              ok: true,
              detail: `Connected${a.email ? ` as ${a.email}` : ''}. Lookup and verification use your Hunter credits.`,
            },
          ],
        };
      } catch (e) {
        return {
          ok: false,
          checks: [
            { name: 'Account', ok: false, detail: (e as Error).message },
          ],
        };
      }
    },
    async enrichOrganization(name) {
      const rows = await call('domain-finder', { company: name, limit: '1' });
      const org = Array.isArray(rows) ? rows[0] : null;
      return org
        ? {
            name: org.company_name ?? name,
            domain: org.domain ?? null,
            websiteUrl: org.domain ? `https://${org.domain}` : null,
          }
        : null;
    },
    async searchPeople(input) {
      const rows = await call(
        'multi-domain-search',
        {
          domain: input.domain,
          job_title: input.titles.join(','),
          type: 'personal',
          required_field: 'full_name,position',
          limit: String(Math.min(10, input.perPage)),
        },
        {},
      );
      return (Array.isArray(rows) ? rows : [])
        .slice(0, 10)
        .map((r: any): ApolloPerson => ({
          id: z.string().min(1).parse(r.reveal_handle),
          name: String(r.name ?? 'Contact'),
          firstName: String(r.name ?? 'Contact').split(' ')[0]!,
          lastName: '',
          title: String(r.position ?? ''),
          organizationName: String(r.company_name ?? input.domain),
          linkedinUrl: null,
          headline: null,
          seniority: r.seniority ?? null,
          departments: r.department ? [r.department] : [],
          providerData: { domain: input.domain },
        }));
    },
    async matchPerson(person) {
      const rows = await call(
        'multi-domain-search/reveal',
        {},
        { handles: [person.id] },
      );
      const row = Array.isArray(rows)
        ? rows.find((r: any) => r.reveal_handle === person.id)
        : null;
      if (!row || !['revealed', 'already_revealed'].includes(row.outcome))
        throw new Error(
          'Hunter contact could not be revealed; reconnect or check credits',
        );
      const parsed = z.email().safeParse(row.email),
        domain = String(person.providerData?.domain ?? '');
      // Business address must belong to the confirmed employer domain.
      const email =
        parsed.success &&
        parsed.data.toLowerCase().endsWith(`@${domain.toLowerCase()}`)
          ? parsed.data
          : null;
      if (!email) return { email: null, emailStatus: 'unavailable' };
      const v = await call('email-verifier', { email });
      return {
        email,
        emailStatus:
          v.status === 'valid' && !v.webmail && !v.disposable && !v.accept_all
            ? 'verified'
            : String(v.status ?? 'unknown'),
        name:
          [row.first_name, row.last_name].filter(Boolean).join(' ') ||
          person.name,
        linkedinUrl: safeLinkedin(row.linkedin_url),
      };
    },
    async saveToJobSearch(person) {
      return {
        contactId: `hunter:${createHash('sha256').update(person.id).digest('hex')}`,
        created: false,
      };
    },
  };
}
export function safeLinkedin(value: unknown): string | null {
  try {
    const u = new URL(String(value));
    return u.protocol === 'https:' &&
      ['linkedin.com', 'www.linkedin.com'].includes(u.hostname) &&
      u.pathname.startsWith('/in/')
      ? u.href
      : null;
  } catch {
    return null;
  }
}
export function manualClient(db: Database, owner: string): ContactProvider {
  return {
    configured: true,
    async verify() {
      return {
        ok: true,
        checks: [
          {
            name: 'Manual contacts',
            ok: true,
            detail:
              'Contacts stay in your ledger. Unverified email addresses are not sent to.',
          },
        ],
      };
    },
    async enrichOrganization() {
      return null;
    },
    async searchPeople(input) {
      const rows = (
        await db.query(
          'SELECT * FROM manual_contacts WHERE applicant_id=$1 AND domain=$2 ORDER BY created_at DESC LIMIT 10',
          [owner, input.domain],
        )
      ).rows;
      return rows.map((r): ApolloPerson => ({
        id: r.id,
        name: r.name,
        firstName: r.name.split(' ')[0],
        lastName: r.name.split(' ').slice(1).join(' '),
        title: r.title,
        organizationName: r.domain,
        linkedinUrl: r.linkedin_url,
        headline: null,
        seniority: null,
        departments: [],
      }));
    },
    async matchPerson(person) {
      const row = (
        await db.query(
          'SELECT email FROM manual_contacts WHERE applicant_id=$1 AND id=$2',
          [owner, person.id],
        )
      ).rows[0];
      return { email: row?.email ?? null, emailStatus: 'unverified' };
    },
    async saveToJobSearch(person) {
      return { contactId: `manual:${person.id}`, created: false };
    },
  };
}
export async function selectedProvider(
  db: Database,
  owner: string,
  jobId?: string,
): Promise<ContactProviderId> {
  const shortlist = jobId
    ? (
        await db.query(
          'SELECT provider FROM outreach_shortlists WHERE applicant_id=$1 AND job_id=$2',
          [owner, jobId],
        )
      ).rows[0]
    : null;
  const settings = (
    await db.query(
      'SELECT contact_provider FROM integration_settings WHERE applicant_id=$1',
      [owner],
    )
  ).rows[0];
  return shortlist?.provider ?? settings?.contact_provider ?? 'manual';
}
