import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const url = 'https://job-boards.greenhouse.io/modernfixture/jobs/1234';
const html = String.raw`<!doctype html><title>Modern Greenhouse fixture</title><form id="application-form"><label for="first">First Name*</label><input id="first" required><div class="file-upload" role="group" aria-required="true"><div class="upload-label">Resume/CV*</div><label for="resume">Attach</label><input id="resume" type="file"></div><div class="file-upload"><div class="upload-label">Cover Letter</div><label for="cover">Attach</label><input id="cover" type="file"></div><div id="combos"></div><div aria-hidden="true"><input tabindex="-1"></div><div hidden><input id="duplicate"></div><button type="submit">Submit Application</button></form><div role="listbox" id="unrelated"><div role="option">Yes</div></div><script>
window.submits=0;document.querySelector('form').onsubmit=e=>{e.preventDefault();window.submits++};
for(const [id,title,options,asyncSearch] of [['country','Country',['United States +1','Canada +1','United Kingdom +44'],false],['city','Location (City)',['San Francisco, California, United States'],true],['auth','Authorized to work?',['Yes','No'],false]]){
 const wrap=document.createElement('div');wrap.className='select';wrap.innerHTML='<label for="'+id+'">'+title+'*</label><div class="select-shell"><div class="select__control"><span class="select__single-value"></span><input class="select__input" id="'+id+'" role="combobox" aria-expanded="false" aria-required="true"></div><input aria-hidden="true" required tabindex="-1"></div>';document.querySelector('#combos').append(wrap);
 const input=wrap.querySelector('.select__input'),control=wrap.querySelector('.select__control');
 function close(){wrap.querySelector('[role=listbox]')?.remove();input.setAttribute('aria-expanded','false');input.removeAttribute('aria-controls');}
 function open(){close();input.setAttribute('aria-expanded','true');input.setAttribute('aria-controls',id+'-options');const list=document.createElement('div');list.id=id+'-options';list.setAttribute('role','listbox');wrap.append(list);for(const text of options.filter(o=>!asyncSearch||input.value&&o.includes(input.value))){const option=document.createElement('div');option.setAttribute('role','option');option.textContent=text;if(id==='country'){const flag=document.createElement('span');flag.className='iti__flag iti__'+(text.startsWith('Canada')?'ca':text.startsWith('United States')?'us':'gb');option.prepend(flag);}option.onclick=()=>{wrap.querySelector('.select__single-value').textContent=text;if(id==='country'&&window.compactCountry){wrap.querySelector('.select__single-value').textContent=text.match(/\+\d+$/)[0];wrap.querySelector('.select__single-value').prepend(option.querySelector('.iti__flag').cloneNode());}input.value='';wrap.querySelector('[aria-hidden]').value=text;close();};list.append(option);}}
 control.onclick=e=>{if(e.target===input)open();};input.oninput=()=>{if(asyncSearch)setTimeout(open,100);else open();};input.onkeydown=e=>{if(e.key==='Escape')close();};input.onblur=close;
}
</script>`;
async function setup(page: any) {
  await page.route('https://job-boards.greenhouse.io/**', (r: any) =>
    r.fulfill({ contentType: 'text/html', body: html }),
  );
  await page.goto(url);
  await expect(page.locator('#country')).toBeVisible();
  await page.addScriptTag({
    content: (await readFile('extension/greenhouse.js', 'utf8')).replace(
      'export async function greenhousePage',
      'window.greenhousePage=async function',
    ),
  });
}
test('modern controls skip hidden validators, identify upload headings, select exact scoped options and reject changed selections', async ({
  page,
}) => {
  await setup(page);
  const scan = await page.evaluate(() =>
    (window as any).greenhousePage('scan'),
  );
  expect(scan.fields).toHaveLength(6);
  expect(scan.fields.find((f: any) => f.fieldId === 'resume')).toMatchObject({
    question: 'Resume/CV*',
    required: true,
  });
  expect(scan.fields.find((f: any) => f.fieldId === 'cover')).toMatchObject({
    question: 'Cover Letter',
    required: false,
  });
  const values = {
    first: 'Synthetic',
    country: 'United States +1',
    city: 'San Francisco, California, United States',
    auth: 'Yes',
  };
  await page.evaluate(
    (values) => (window as any).greenhousePage('fill', { values }),
    values,
  );
  await expect(
    page.locator('#country').locator('..').locator('.select__single-value'),
  ).toHaveText('United States +1');
  await expect(
    page.locator('#city').locator('..').locator('.select__single-value'),
  ).toHaveText(values.city);
  await expect(
    page.locator('#auth').locator('..').locator('.select__single-value'),
  ).toHaveText('Yes');
  const filled = await page.evaluate(() =>
    (window as any).greenhousePage('scan'),
  );
  expect(filled.fields).toEqual(scan.fields);
  await page.evaluate(
    (snapshot) =>
      (window as any).greenhousePage('validate', {
        snapshot,
        values: {
          country: 'United States +1',
          city: 'San Francisco, California, United States',
          auth: 'Yes',
        },
      }),
    filled,
  );
  await page
    .locator('#auth')
    .locator('..')
    .locator('.select__single-value')
    .evaluate((e) => (e.textContent = 'No'));
  await expect(
    page.evaluate(
      (snapshot) =>
        (window as any).greenhousePage('validate', {
          snapshot,
          values: { auth: 'Yes' },
        }),
      filled,
    ),
  ).rejects.toThrow(/Reviewed dropdown changed/);
  expect(await page.evaluate(() => (window as any).submits)).toBe(0);
  await page.screenshot({
    path: '/tmp/jobapply-modern-controls.png',
    fullPage: true,
  });
});
test('partial option answers never choose a near match or another dropdown option', async ({
  page,
}) => {
  await setup(page);
  await expect(
    page.evaluate(() =>
      (window as any).greenhousePage('fill', {
        values: { country: 'United States' },
      }),
    ),
  ).rejects.toThrow(/No unique exact option/);
  await expect(
    page.locator('#country').locator('..').locator('.select__single-value'),
  ).toBeEmpty();
  expect(await page.evaluate(() => (window as any).submits)).toBe(0);
});

test('an existing unsupported ticket can resume from the dashboard after extension update', async ({
  page,
}) => {
  await page.goto('/#tickets');
  await page
    .getByLabel('Email', { exact: true })
    .fill('modern-preview@example.com');
  await page
    .getByLabel('Password', { exact: true })
    .fill('preview-password-only');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Retry with updated extension' }),
  ).toBeVisible();
  await page.screenshot({
    path: '/tmp/jobapply-form-retry-desktop.png',
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await page.screenshot({
    path: '/tmp/jobapply-form-retry-mobile.png',
    fullPage: true,
  });
  await page
    .getByRole('button', { name: 'Retry with updated extension' })
    .click();
  await expect(
    page.getByText('No open tickets.', { exact: true }),
  ).toBeVisible();
});

test('compact country selection validates its flag as well as the shared dial code', async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() => ((window as any).compactCountry = true));
  const values = {
    first: 'Synthetic',
    country: 'United States +1',
    city: 'San Francisco, California, United States',
    auth: 'Yes',
  };
  await page.evaluate(
    (values) => (window as any).greenhousePage('fill', { values }),
    values,
  );
  const snapshot = await page.evaluate(() =>
    (window as any).greenhousePage('scan'),
  );
  await page.evaluate(
    ({ values, snapshot }) =>
      (window as any).greenhousePage('validate', { values, snapshot }),
    { values, snapshot },
  );
  await page
    .locator('#country')
    .locator('..')
    .locator('.select__single-value .iti__flag')
    .evaluate((e) => e.setAttribute('class', 'iti__flag iti__ca'));
  await expect(
    page.evaluate(
      ({ values, snapshot }) =>
        (window as any).greenhousePage('validate', { values, snapshot }),
      { values, snapshot },
    ),
  ).rejects.toThrow(/Reviewed dropdown changed/);
  expect(await page.evaluate(() => (window as any).submits)).toBe(0);
});
