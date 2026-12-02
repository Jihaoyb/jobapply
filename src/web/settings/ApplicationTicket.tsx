import { useState } from 'react';
import type { Ticket } from '../../shared/contracts.js';
import { api } from '../api.js';
import { uploadDocument } from './ApplicationSettings.js';

export function ApplicationTicket({
  ticket,
  onChanged,
}: {
  ticket: Ticket;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await fn();
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="application-review">
      {ticket.cause === 'unsupported_form' && (
        <>
          <p className="muted">
            Reload the Jobapply extension first. Then retry and choose Open next
            application in its popup. This does not submit the application.
          </p>
          <button
            disabled={busy}
            onClick={() =>
              void act(() =>
                api(`/api/applications/tickets/${ticket.id}/retry`, {
                  method: 'POST',
                  body: '{}',
                }),
              )
            }
          >
            Retry with updated extension
          </button>
        </>
      )}
      {ticket.cause === 'required_file' && (
        <form
          className="application-review"
          onSubmit={(e) => {
            e.preventDefault();
            const file = new FormData(e.currentTarget).get('document') as File;
            void act(async () => {
              const doc = await uploadDocument(file);
              await api(`/api/applications/tickets/${ticket.id}/attach`, {
                method: 'POST',
                body: JSON.stringify({ documentId: doc.id }),
              });
            });
          }}
        >
          <label>
            Required attachment
            <input
              type="file"
              name="document"
              required
              accept=".pdf,.doc,.docx,.txt"
            />
          </label>
          <button disabled={busy}>Attach and resume</button>
        </form>
      )}
      {ticket.cause === 'uncertain_submission' && (
        <>
          <p className="muted">
            Check the employer’s confirmation page or your email. The employer
            stays on hold until this is resolved.
          </p>
          <button
            className="secondary"
            disabled={busy}
            onClick={() =>
              void act(() =>
                api(`/api/applications/jobs/${ticket.jobId}/reconcile`, {
                  method: 'POST',
                  body: JSON.stringify({ outcome: 'not_submitted' }),
                }),
              )
            }
          >
            I checked: it was not submitted
          </button>
          <details>
            <summary>Record a confirmed submission</summary>
            <form
              className="application-review"
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                void act(async () => {
                  const file = data.get('screenshot') as File;
                  if (file.size > 5_000_000)
                    throw new Error('Choose a screenshot up to 5 MB');
                  const screenshot = await new Promise<string>(
                    (resolve, reject) => {
                      const reader = new FileReader();
                      reader.onload = () => resolve(String(reader.result));
                      reader.onerror = () =>
                        reject(new Error('Could not read screenshot'));
                      reader.readAsDataURL(file);
                    },
                  );
                  await api(
                    `/api/applications/jobs/${ticket.jobId}/reconcile`,
                    {
                      method: 'POST',
                      body: JSON.stringify({
                        outcome: 'confirmed',
                        url: data.get('url'),
                        text: data.get('text'),
                        screenshot,
                      }),
                    },
                  );
                });
              }}
            >
              <label>
                Employer confirmation URL
                <input type="url" name="url" required />
              </label>
              <label>
                Confirmation acknowledgement
                <textarea name="text" required rows={4} />
              </label>
              <label>
                Confirmation screenshot
                <input
                  type="file"
                  name="screenshot"
                  accept="image/png,image/jpeg"
                  required
                />
              </label>
              <button disabled={busy}>Save receipt and confirm</button>
            </form>
          </details>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
