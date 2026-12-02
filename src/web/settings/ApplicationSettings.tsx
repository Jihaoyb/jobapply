import { useEffect, useState } from 'react';
import type { ApplicationProfile } from '../../shared/applications.js';
import { api } from '../api.js';

export async function uploadDocument(file: File) {
  if (file.size > 5_000_000) throw new Error('Choose a file up to 5 MB');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const mimeTypes: Record<string, string> = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    txt: 'text/plain',
  };
  return api<{ id: string; filename: string }>('/api/applications/documents', {
    method: 'POST',
    body: JSON.stringify({
      filename: file.name,
      mimeType:
        mimeTypes[file.name.split('.').at(-1)?.toLowerCase() ?? ''] ??
        file.type,
      base64: btoa(binary),
    }),
  });
}
interface State {
  profile: ApplicationProfile;
  resume: { id: string; filename: string } | null;
}
export function ApplicationSettings() {
  const [state, setState] = useState<State | null>(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<State>('/api/applications/settings')
      .then(setState)
      .catch((e) => setError(e.message));
  }, []);
  if (!state)
    return (
      <section>
        <h2>Application profile</h2>
        <p role={error ? 'alert' : 'status'}>{error || 'Loading profile…'}</p>
      </section>
    );
  const fields: {
    key: keyof ApplicationProfile;
    label: string;
    type?: string;
  }[] = [
    { key: 'firstName', label: 'First name' },
    { key: 'lastName', label: 'Last name' },
    { key: 'email', label: 'Application email', type: 'email' },
    { key: 'phone', label: 'Phone' },
    { key: 'linkedin', label: 'LinkedIn profile', type: 'url' },
    { key: 'website', label: 'Website', type: 'url' },
    { key: 'location', label: 'City / location' },
  ];
  return (
    <section className="application-settings">
      <h2>Application profile</h2>
      <p className="muted">
        The extension uses these details for matching Greenhouse fields. Other
        required questions go through your answer bank and review tickets.
      </p>
      <form
        className="settings-form profile-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          setNotice('');
          const data = new FormData(e.currentTarget);
          try {
            const file = data.get('resume') as File;
            let resume = state.resume;
            if (file?.size) resume = await uploadDocument(file);
            const profile = Object.fromEntries(
              fields.map((f) => [f.key, data.get(f.key)]),
            ) as unknown as ApplicationProfile;
            await api('/api/applications/settings', {
              method: 'PUT',
              body: JSON.stringify({ profile, resumeId: resume?.id ?? null }),
            });
            setState({ profile, resume });
            setNotice('Application profile saved.');
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {fields.map((f) => (
          <label key={f.key}>
            {f.label}
            <input
              type={f.type ?? 'text'}
              name={f.key}
              defaultValue={state.profile[f.key]}
              maxLength={f.key === 'email' ? 320 : 300}
            />
          </label>
        ))}
        <label>
          Default résumé
          <input type="file" name="resume" accept=".pdf,.doc,.docx,.txt" />
          <span className="muted">
            {state.resume
              ? `Current: ${state.resume.filename}`
              : 'No résumé selected'}{' '}
            · up to 5 MB
          </span>
        </label>
        <button disabled={busy}>
          {busy ? 'Saving…' : 'Save application profile'}
        </button>
      </form>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
