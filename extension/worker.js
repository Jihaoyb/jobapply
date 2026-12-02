import { greenhousePage } from './greenhouse.js';

export async function runApplicationAction(action, tabId) {
  const { pairing } = await chrome.storage.local.get('pairing');
  if (!pairing) throw new Error('Pair your extension first');
  let { applicationWorker: worker } =
    await chrome.storage.session.get('applicationWorker');
  worker ??= { workerId: crypto.randomUUID() };
  const persist = () =>
    chrome.storage.session.set({ applicationWorker: worker });
  // Preserve the lease identity even if the first dequeue response is lost.
  await persist();
  async function request(path, body = {}) {
    const r = await fetch(
      `${pairing.serverUrl}/api/extension/${pairing.applicantId}/worker/${path}`,
      {
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(60000),
        headers: {
          Authorization: `Bearer ${pairing.token}`,
          'X-Worker-Id': worker.workerId,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    );
    if (!r.ok) {
      let message = 'Application worker request failed';
      try {
        message = (await r.json()).error ?? message;
      } catch {}
      throw new Error(message);
    }
    return r.json();
  }
  let pageFailure = null;
  async function page(action, payload) {
    try {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId },
        func: greenhousePage,
        args: [action, payload ?? {}],
      });
      return r.result;
    } catch (error) {
      pageFailure = error;
      throw error;
    }
  }
  if (action === 'worker-next') {
    const result = await request('next');
    if (!result.job) {
      worker = { workerId: worker.workerId };
      await persist();
      return {
        message: result.excluded
          ? 'This job was excluded by eligibility screening. Check its reason in the dashboard, or choose Open next application to try another job.'
          : result.paused
            ? 'This job is paused. Resolve its dashboard ticket, then choose Open next application to retry.'
            : 'No application is ready. Check the dashboard queue and resolve any open tickets, then try again.',
      };
    }
    worker = {
      workerId: worker.workerId,
      jobId: result.job.id,
      tabId,
      prepared: null,
    };
    await persist();
    await chrome.tabs.update(tabId, { url: result.job.applicationUrl });
    return {
      message:
        'Application opened. Reopen this popup, then choose Fill and review.',
    };
  }
  if (!worker.jobId || worker.tabId !== tabId)
    throw new Error('Open the next application in this tab first');
  const root = `jobs/${worker.jobId}`;
  await request('heartbeat');
  const heartbeat = setInterval(
    () => void request('heartbeat').catch(() => undefined),
    30000,
  );
  let submitting = false;
  try {
    if (action === 'worker-prepare') {
      for (let attempt = 0; attempt < 4; attempt++) {
        const snapshot = await page('scan'),
          prepared = await request(`${root}/prepare`, snapshot);
        if (prepared.status !== 'prepared') {
          worker.prepared = null;
          await persist();
          return {
            message:
              'Paused. Resolve the ticket in your dashboard, then open the next application to resume.',
          };
        }
        await page('fill', prepared);
        const after = await page('scan');
        if (JSON.stringify(after) === JSON.stringify(snapshot)) {
          // Keep only file metadata during review; uploads can exceed session-storage limits.
          const files = Object.fromEntries(
            Object.entries(prepared.files).map(([id, { base64, ...file }]) => [
              id,
              file,
            ]),
          );
          worker.prepared = { ...prepared, files, snapshot };
          await persist();
          return {
            message:
              'Form filled. Review every field and document, complete any CAPTCHA, then choose Submit reviewed application.',
          };
        }
      }
      throw new Error('The form keeps changing and needs manual review');
    }
    if (action !== 'worker-submit' || !worker.prepared)
      throw new Error('Fill and review this application first');
    // User opens the popup on the assigned tab to review and explicitly submit.
    const checked = await page('validate', worker.prepared);
    if (
      JSON.stringify(checked.snapshot) !==
      JSON.stringify(worker.prepared.snapshot)
    )
      throw new Error('The form changed. Fill and review it again.');
    const authorization = await request(`${root}/submit`, {
      ...checked.snapshot,
      reviewFingerprint: worker.prepared.fingerprint,
    });
    if (!authorization.ok) {
      worker.prepared = null;
      await persist();
      return {
        message:
          'Submit blocked by the server. Check your dashboard tickets and cap settings.',
      };
    }
    submitting = true;
    await page('submit', worker.prepared);
    let receipt = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        receipt = await page('receipt');
      } catch {}
      if (receipt) break;
    }
    let screenshot = '';
    if (receipt) {
      const tab = await chrome.tabs.get(tabId),
        [active] = await chrome.tabs.query({
          active: true,
          windowId: tab.windowId,
        });
      if (active?.id === tabId)
        try {
          screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, {
            format: 'jpeg',
            quality: 85,
          });
        } catch {}
    }
    const result = await request(
      `${root}/receipt`,
      receipt
        ? { ...receipt, screenshot }
        : {
            url: worker.prepared.snapshot.url,
            selector: '',
            text: '',
            observedAt: new Date().toISOString(),
            screenshot: '',
          },
    );
    worker = { workerId: worker.workerId };
    await persist();
    return {
      message: result.confirmed
        ? 'Application confirmed. Receipt saved to your ledger.'
        : 'Submission outcome is uncertain. Reconcile it in the dashboard before retrying.',
    };
  } catch (error) {
    if (submitting) {
      // Never repeat a final click after a lost result. A failed report is recovered by next().
      try {
        await request(`${root}/receipt`, {
          url: worker.prepared.snapshot.url,
          selector: '',
          text: '',
          observedAt: new Date().toISOString(),
          screenshot: '',
        });
      } catch {}
      worker.prepared = null;
      await persist();
      throw new Error(
        'Submit outcome needs reconciliation in your dashboard. Do not click submit again.',
      );
    }
    // Validation errors may simply mean CAPTCHA is still pending; leave the form for review.
    if (action === 'worker-prepare' && pageFailure)
      try {
        await request(`${root}/unsupported`, {
          detail: String(pageFailure.message ?? 'Page reader failed').slice(
            0,
            1000,
          ),
        });
      } catch {}
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
}
