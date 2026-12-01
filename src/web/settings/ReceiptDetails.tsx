import { useEffect, useState } from 'react';
import { api } from '../api.js';
interface Receipt {
  id: string;
  url: string;
  selector: string;
  acknowledgement: string;
  observedAt: string;
}
export function ReceiptDetails({ jobId }: { jobId: string }) {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  useEffect(() => {
    let active = true;
    void api<{ receipt: Receipt | null }>(
      `/api/applications/jobs/${jobId}/receipt`,
    )
      .then((r) => {
        if (active) setReceipt(r.receipt);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [jobId]);
  if (!receipt) return null;
  return (
    <section className="source-evidence">
      <h3>Submission receipt</h3>
      <p>{receipt.acknowledgement}</p>
      <p className="muted">
        {new Date(receipt.observedAt).toLocaleString()} ·{' '}
        {receipt.selector === 'manual-review'
          ? 'Manually reconciled'
          : 'Extension confirmation'}
      </p>
      <p className="job-links">
        <a href={receipt.url} target="_blank" rel="noreferrer">
          Confirmation page ↗
        </a>
        <a
          href={`/api/applications/receipts/${receipt.id}`}
          target="_blank"
          rel="noreferrer"
        >
          View screenshot ↗
        </a>
      </p>
    </section>
  );
}
