/** Runs in the page's isolated world through chrome.scripting. No page code is evaluated. */
export async function greenhousePage(action, payload = {}) {
  const allowed = ['boards.greenhouse.io', 'job-boards.greenhouse.io'];
  if (location.protocol !== 'https:' || !allowed.includes(location.hostname))
    throw new Error('Open the assigned Greenhouse application');
  const visible = (el) =>
    !!el &&
    !!el.getClientRects().length &&
    getComputedStyle(el).visibility !== 'hidden';
  const confirmationSelectors = [
    '#application_confirmation',
    '[data-testid="application-confirmation"]',
    '.application-confirmation',
  ];
  if (action === 'receipt') {
    for (const selector of confirmationSelectors) {
      const el = document.querySelector(selector),
        text = el?.innerText?.trim() ?? '';
      if (
        visible(el) &&
        /thank you for (applying|your (application|interest))|application (has been |was |successfully )?(received|submitted)/i.test(
          text,
        )
      )
        return {
          url: location.href,
          selector,
          text: text.slice(0, 20000),
          observedAt: new Date().toISOString(),
        };
    }
    return null;
  }
  const forms = [...document.querySelectorAll('form')].filter((f) =>
    /resume|résumé|first name/i.test(f.innerText),
  );
  const form =
    document.querySelector('#application_form, #application-form') ??
    (forms.length === 1 ? forms[0] : null);
  if (!form) throw new Error('This Greenhouse form needs manual review');
  const normalize = (text) =>
    String(text ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  const label = (el) =>
    normalize(
      [...(el.labels ?? [])].map((l) => l.innerText).join(' ') ||
        el.getAttribute('aria-label') ||
        document.getElementById(el.getAttribute('aria-labelledby'))
          ?.textContent ||
        el.closest('.field')?.querySelector('label')?.innerText,
    );
  const controls = [...form.querySelectorAll('input,select,textarea')].filter(
    (el) =>
      !el.disabled &&
      el.type !== 'hidden' &&
      !['submit', 'button', 'reset'].includes(el.type) &&
      (el.type === 'file' || visible(el)),
  );
  const bindings = new Map(),
    fields = [],
    groups = new Set();
  for (const el of controls) {
    let question = label(el),
      kind =
        el.type === 'file'
          ? 'file'
          : el.tagName === 'SELECT'
            ? 'select'
            : el.type === 'radio'
              ? 'radio'
              : el.type === 'checkbox'
                ? 'checkbox'
                : [
                      'text',
                      'email',
                      'tel',
                      'url',
                      'number',
                      'search',
                      'textarea',
                    ].includes(el.type)
                  ? 'text'
                  : 'unsupported';
    let nodes = [el],
      choices = [];
    if (kind === 'radio') {
      if (!el.name || groups.has(el.name)) continue;
      groups.add(el.name);
      nodes = controls.filter((n) => n.type === 'radio' && n.name === el.name);
      question = normalize(
        el.closest('fieldset')?.querySelector('legend')?.innerText ||
          el.closest('.field')?.querySelector('label')?.innerText ||
          question,
      );
      choices = nodes.map((n) => label(n) || n.value);
    }
    if (kind === 'checkbox') choices = ['Yes', 'No'];
    if (kind === 'select')
      choices = [...el.options]
        .filter((o) => o.value !== '' && !o.disabled)
        .map((o) => normalize(o.textContent));
    // Custom comboboxes, multi-selects and grouped checkboxes need explicit adapter support.
    if (
      el.multiple ||
      el.getAttribute('role') === 'combobox' ||
      (kind === 'checkbox' &&
        el.name &&
        controls.filter((n) => n.type === 'checkbox' && n.name === el.name)
          .length > 1)
    )
      kind = 'unsupported';
    const fieldId = String(el.id || el.name || `${kind}:${question}`).slice(
      0,
      200,
    );
    if (!question || bindings.has(fieldId))
      throw new Error('The form has ambiguous field labels');
    const required =
      nodes.some(
        (n) => n.required || n.getAttribute('aria-required') === 'true',
      ) ||
      /[*＊]\s*$/.test(question) ||
      !!el.closest('[data-required="true"]');
    fields.push({
      fieldId,
      question,
      choices,
      required,
      kind,
      accept: el.accept ?? '',
    });
    bindings.set(fieldId, { nodes, kind, choices });
  }
  if (form.querySelector('[role="combobox"]:not(input):not(select)'))
    fields.push({
      fieldId: 'unsupported-combobox',
      question: 'Custom selection control',
      choices: [],
      required: true,
      kind: 'unsupported',
      accept: '',
    });
  const snapshot = {
    url: location.href,
    text: form.innerText.slice(0, 150000),
    fields,
  };
  if (action === 'scan') return snapshot;
  if (
    action === 'submit' &&
    JSON.stringify(snapshot) !== JSON.stringify(payload.snapshot)
  )
    throw new Error('The form changed after the final check');
  const apply = action === 'fill';
  for (const [id, value] of Object.entries(payload.values ?? {})) {
    const binding = bindings.get(id);
    if (!binding) throw new Error('Form fields changed');
    const { nodes, kind, choices } = binding,
      el = nodes[0];
    if (kind === 'radio') {
      const index = choices.indexOf(value);
      if (index < 0) throw new Error('Answer does not match the form');
      if (apply) nodes[index].click();
      else if (!nodes[index].checked)
        throw new Error('A reviewed answer changed; fill the form again');
    } else if (kind === 'checkbox') {
      if (!['Yes', 'No'].includes(value))
        throw new Error('Checkbox answer needs review');
      if (apply && el.checked !== (value === 'Yes')) el.click();
      else if (!apply && el.checked !== (value === 'Yes'))
        throw new Error('A reviewed checkbox changed');
    } else {
      const actual =
        kind === 'select'
          ? [...el.options].find((o) => normalize(o.textContent) === value)
              ?.value
          : value;
      if (actual === undefined)
        throw new Error('Answer does not match the form');
      if (apply) {
        const proto =
          el.tagName === 'SELECT'
            ? HTMLSelectElement.prototype
            : el.tagName === 'TEXTAREA'
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, actual);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      } else if (el.value !== actual)
        throw new Error('A reviewed answer changed; fill the form again');
    }
  }
  for (const [id, file] of Object.entries(payload.files ?? {})) {
    const el = bindings.get(id)?.nodes[0];
    if (!el || el.type !== 'file') throw new Error('File field changed');
    if (apply) {
      const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0)),
        transfer = new DataTransfer();
      transfer.items.add(
        new File([bytes], file.filename, { type: file.mimeType }),
      );
      el.files = transfer.files;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      if (!el.files?.length || el.files[0].name !== file.filename)
        throw new Error('Attach the reviewed file again');
      if (file.sha256) {
        const digest = await crypto.subtle.digest(
            'SHA-256',
            await el.files[0].arrayBuffer(),
          ),
          actual = [...new Uint8Array(digest)]
            .map((x) => x.toString(16).padStart(2, '0'))
            .join('');
        if (actual !== file.sha256)
          throw new Error(
            'The attached file changed; fill and review it again',
          );
      }
    }
  }
  if (apply) return { filled: true };
  if (!form.reportValidity())
    throw new Error('Complete the required fields in the form');
  const submitButtons = [
    ...form.querySelectorAll(
      'button[type="submit"],input[type="submit"],#submit_app',
    ),
  ].filter(visible);
  if (submitButtons.length !== 1 || submitButtons[0].disabled)
    throw new Error('Submit control is unavailable; check the form or CAPTCHA');
  if (action === 'submit') submitButtons[0].click();
  return { valid: true, snapshot };
}
