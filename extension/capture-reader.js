/** Self-contained: Chrome serializes this function into the posting's isolated world. */
export function readPosting() {
  let posting;
  function find(value) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) find(item);
      return;
    }
    if (
      value['@type'] === 'JobPosting' ||
      (Array.isArray(value['@type']) && value['@type'].includes('JobPosting'))
    )
      posting ??= value;
    if (value['@graph']) find(value['@graph']);
  }
  for (const script of document.querySelectorAll(
    'script[type="application/ld+json"]',
  ))
    try {
      find(JSON.parse(script.textContent));
    } catch {}
  // Parse markup inertly. Never execute page scripts or follow an application link.
  const description = posting?.description
    ? new DOMParser().parseFromString(String(posting.description), 'text/html')
        .body.textContent
    : '';
  const applicationLink = [...document.querySelectorAll('a[href]')].find(
    (link) =>
      /^(apply|apply now|apply for this job)$/i.test(link.textContent.trim()) &&
      /^https?:/.test(link.href),
  );
  const clean = (value) =>
    String(value ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  let title = clean(
    posting?.title ||
      document.querySelector('h1')?.textContent ||
      document.title,
  );
  const organizations = Array.isArray(posting?.hiringOrganization)
    ? posting.hiringOrganization
    : [posting?.hiringOrganization];
  const names = [
    ...new Set(
      organizations
        .map((org) => clean(typeof org === 'string' ? org : org?.name))
        .filter(Boolean),
    ),
  ];
  let employer = names.length === 1 ? names[0] : '';
  // Shared ATS branding and the URL slug are not reliable company display names.
  // Greenhouse publishes the employer in the document title, paired with this page's h1.
  const greenhouse = [
    'boards.greenhouse.io',
    'job-boards.greenhouse.io',
    'boards.eu.greenhouse.io',
    'job-boards.eu.greenhouse.io',
  ].includes(location.hostname);
  if (!employer && names.length === 0 && greenhouse) {
    const prefix = `Job Application for ${clean(document.querySelector('h1')?.textContent)} at `;
    for (const raw of [
      document.title,
      document.querySelector('meta[property="og:title"]')?.content,
    ]) {
      const candidate = clean(raw);
      if (candidate.toLowerCase().startsWith(prefix.toLowerCase())) {
        employer = candidate.slice(prefix.length).trim();
        if (employer) break;
      }
    }
  }
  // MongoDB hosts its job description around a cross-origin Greenhouse form.
  // Its h1 includes location without a separator; the Open Graph title is the role.
  // Restrict site branding to this verified employer-owned careers route.
  const mongodbCareer =
    ['mongodb.com', 'www.mongodb.com'].includes(location.hostname) &&
    /^\/careers\/jobs\/\d+\/?$/.test(location.pathname);
  if (mongodbCareer) {
    const siteName = clean(
      document.querySelector('meta[property="og:site_name"]')?.content,
    );
    if (!employer && names.length === 0 && siteName === 'MongoDB')
      employer = siteName;
    const role = clean(
      document.querySelector('meta[property="og:title"]')?.content,
    );
    if (!posting?.title && role && role === clean(document.title)) title = role;
  }
  return {
    title: title.slice(0, 300),
    employer: employer.slice(0, 300),
    applicationUrl: applicationLink?.href ?? location.href,
    postingText: String(
      description ||
        document.querySelector('main,article')?.innerText ||
        document.body.innerText,
    ).slice(0, 150000),
  };
}
