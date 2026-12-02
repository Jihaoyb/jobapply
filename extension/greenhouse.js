/** Runs in the page's isolated world through chrome.scripting. No page code is evaluated. */
export async function greenhousePage(action, payload = {}) {
  const allowed = ['boards.greenhouse.io', 'job-boards.greenhouse.io'];
  if (location.protocol !== 'https:' || !allowed.includes(location.hostname))
    throw new Error('Open the assigned Greenhouse application');
  const visible = (el) =>
    !!el &&
    !!el.getClientRects().length &&
    getComputedStyle(el).visibility !== 'hidden' &&
    !el.closest('[hidden],[inert],[aria-hidden="true"]');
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
      (el.type === 'file'
        ? el.closest('.file-upload')?.querySelector('.upload-label')
            ?.textContent
        : '') ||
        [...(el.labels ?? [])].map((l) => l.innerText).join(' ') ||
        el.getAttribute('aria-label') ||
        el
          .getAttribute('aria-labelledby')
          ?.split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ') ||
        el.closest('.field')?.querySelector('label')?.innerText,
    );
  const controls = [...form.querySelectorAll('input,select,textarea')].filter(
    (el) =>
      !el.disabled &&
      !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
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
    // Greenhouse's single-select React controls, including async location search.
    const combo =
      el.getAttribute('role') === 'combobox' &&
      el.matches('input.select__input') &&
      el.closest('.select-shell') &&
      el.closest('.select');
    if (combo) kind = 'combobox';
    // Unknown widgets and multiple-choice groups still require explicit support.
    if (
      el.multiple ||
      (el.getAttribute('role') === 'combobox' && !combo) ||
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
      throw new Error(
        `Cannot identify a unique label for field ${fieldId || '(unnamed)'}.`,
      );
    const required =
      nodes.some(
        (n) => n.required || n.getAttribute('aria-required') === 'true',
      ) ||
      /[*＊]\s*$/.test(question) ||
      !!el.closest('[data-required="true"]') ||
      el.closest('.file-upload')?.getAttribute('aria-required') === 'true';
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
  if (
    [...form.querySelectorAll('[role="combobox"]:not(input):not(select)')].some(
      visible,
    )
  )
    fields.push({
      fieldId: 'unsupported-combobox',
      question: 'Custom selection control',
      choices: [],
      required: true,
      kind: 'unsupported',
      accept: '',
    });
  // Transient menu options, selected labels and screen-reader announcements are not posting restrictions.
  const textNodes = document.createTreeWalker(form, NodeFilter.SHOW_TEXT),
    parts = [];
  while (textNodes.nextNode()) {
    const node = textNodes.currentNode,
      parent = node.parentElement;
    if (
      visible(parent) &&
      !parent.closest(
        'script,style,[aria-live],[role="log"],[role="listbox"],.select__single-value,.select__placeholder',
      )
    )
      parts.push(node.textContent);
  }
  const snapshot = {
    url: location.href,
    text: normalize(parts.join(' ')).slice(0, 150000),
    fields,
  };
  if (action === 'scan') return snapshot;
  if (
    action === 'submit' &&
    JSON.stringify(snapshot) !== JSON.stringify(payload.snapshot)
  )
    throw new Error('The form changed after the final check');
  const apply = action === 'fill';
  const selected = (el) =>
    normalize(
      el.closest('.select')?.querySelector('.select__single-value')
        ?.textContent,
    );
  const waitFor = async (read) => {
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      const value = read();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  };
  async function selectCombo(el, value, id, apply = true) {
    if (selected(el) === value) return;
    const title = label(el) || id;
    el.focus();
    if (el.getAttribute('aria-expanded') !== 'true') {
      // Modern Greenhouse opens the popup on pointer events, not click() alone.
      for (const type of [
        'pointerdown',
        'mousedown',
        'pointerup',
        'mouseup',
        'click',
      ]) {
        const EventType = type.startsWith('pointer')
          ? PointerEvent
          : MouseEvent;
        el.dispatchEvent(
          new EventType(type, {
            bubbles: true,
            cancelable: true,
            view: window,
            button: 0,
            pointerType: 'mouse',
            isPrimary: true,
          }),
        );
      }
    }
    const list = () =>
      document.getElementById(el.getAttribute('aria-controls'));
    try {
      const menu = await waitFor(list);
      if (!menu) throw new Error(`Dropdown did not open: ${title}`);
      if (menu.getAttribute('aria-multiselectable') === 'true')
        throw new Error(`Multiple selections need manual handling: ${title}`);
      const matches = () =>
        [...(list()?.querySelectorAll('[role="option"]') ?? [])].filter(
          (o) =>
            visible(o) &&
            o.getAttribute('aria-disabled') !== 'true' &&
            normalize(o.textContent) === value,
        );
      let options = matches();
      if (options.length !== 1 && apply) {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        ).set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        options =
          (await waitFor(() => {
            const found = matches();
            return found.length === 1 ? found : null;
          })) ?? [];
      }
      if (options.length !== 1)
        throw new Error(
          `No unique exact option for ${title}. Use the complete option label shown in this dropdown.`,
        );
      const flag = options[0].querySelector('.iti__flag')?.className;
      const dial = value.match(/\+\d+$/)?.[0];
      // Greenhouse's country widget displays only its flag and dial code after selection.
      // Compare both against the exact approved option; dial codes alone are ambiguous.
      const confirmed = () =>
        selected(el) === value ||
        (el.id === 'country' &&
          flag &&
          dial &&
          selected(el) === dial &&
          el
            .closest('.select')
            .querySelector('.select__single-value .iti__flag')?.className ===
            flag);
      if (!apply) {
        if (!confirmed())
          throw new Error(`Reviewed dropdown changed: ${title}`);
        return;
      }
      options[0].click();
      if (!(await waitFor(confirmed)))
        throw new Error(`Dropdown selection was not confirmed: ${title}`);
    } finally {
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          code: 'Escape',
          bubbles: true,
        }),
      );
      el.blur();
    }
  }
  for (const [id, value] of Object.entries(payload.values ?? {})) {
    const binding = bindings.get(id);
    if (!binding) throw new Error('Form fields changed');
    const { nodes, kind, choices } = binding,
      el = nodes[0];
    if (kind === 'unsupported')
      throw new Error(`Unsupported control: ${label(nodes[0]) || id}`);
    if (kind === 'combobox') {
      if (apply) await selectCombo(el, normalize(value), id);
      else await selectCombo(el, normalize(value), id, false);
    } else if (kind === 'radio') {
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
