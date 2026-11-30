/* global window, document, localStorage */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
const appUrl = process.env.ODK_URL || 'http://127.0.0.1:8989';
const fields = [{ path: '/name', name: 'Name', type: 'string' }, { path: '/age', name: 'Age', type: 'int' }];
const definition = { version: 1, source: { kind: 'form', id: 1 }, columns: ['/name', '/age'], query: [], chart: null, geometry: null, tab: 'table' };
const result = name => ({ total: 1, fields, availableFields: fields, definition, rows: [{ instanceId: 'uuid:1', sourceForm: 'simple', data: { '/name': name, '/age': '42' } }], nextOffset: null, map: null });
const api = async (page, custom) => {
  await page.addInitScript(() => localStorage.setItem('sessionExpires', String(Date.now() + 3600000)));
  await page.route('**/client-config.json', r => r.fulfill({ json: {} }));
  await page.route('**/version.txt', r => r.fulfill({ body: 'fixture' }));
  await page.route('**/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (await custom(route, path)) return;
    const project = { id: 1, name: 'Synthetic', forms: 1, datasets: 0, archived: false, verbs: ['project.read','project.update','form.create','form.list','form.read','submission.list','submission.read','submission.create'] };
    const json = path === '/v1/sessions/restore' ? { expiresAt: '2099-01-01T00:00:00Z', csrf: 'fixture' }
      : path === '/v1/users/current' ? { id: 1, displayName: 'Fixture', verbs: ['project.create','backup.run','config.set'], preferences: { site: {}, projects: {} } }
        : path === '/v1/projects' ? [project] : path === '/v1/projects/1' ? project : [];
    await route.fulfill({ json });
  });
};
test('analysis ignores a late source response and restores a saved selection after reload', async ({ page }) => {
  let release; const wait = new Promise(resolve => { release = resolve; });
  await api(page, async (route, path) => {
    if (path.endsWith('/sources')) { await route.fulfill({ json: { forms: [{ id: 1, name: 'First' }, { id: 2, name: 'Second' }], filtered: [], merged: [] } }); return true; }
    if (path.endsWith('/views')) { await route.fulfill({ json: [{ id: 'saved', title: 'Saved selection', definition: { ...definition, source: { kind: 'form', id: 2 } }, revision: 1 }] }); return true; }
    if (path.endsWith('/query')) {
      const source = route.request().postDataJSON().source.id;
      if (source === 1) await wait;
      await route.fulfill({ json: result(source === 1 ? 'Old source' : 'Current source') }); return true;
    }
    return false;
  });
  await page.goto(`${appUrl}/field-data/analysis`); await page.getByLabel('Project', { exact: true }).selectOption('1');
  await page.getByLabel('Source', { exact: true }).selectOption('form:1');
  await page.getByLabel('Source', { exact: true }).selectOption('form:2');
  await expect(page.locator('#fd-analysis')).toContainText('Current source'); release();
  await expect(page.locator('#fd-analysis')).not.toContainText('Old source');
  await page.getByLabel('Saved view').selectOption('saved'); await page.reload();
  await expect(page.getByLabel('Source', { exact: true })).toHaveValue('form:2');
  await expect(page.locator('#fd-analysis')).toContainText('Current source');
});
test('analysis distinguishes failure from empty results and offers a retry', async ({ page }) => {
  let attempts = 0;
  await api(page, async (route, path) => {
    if (path.endsWith('/sources')) { await route.fulfill({ json: { forms: [{ id: 1, name: 'Survey' }], filtered: [], merged: [] } }); return true; }
    if (path.endsWith('/query')) { attempts += 1; await route.fulfill(attempts === 1 ? { status: 503, json: { message: 'Fixture unavailable' } } : { json: { ...result(''), total: 0, rows: [] } }); return true; } return false;
  });
  await page.goto(`${appUrl}/field-data/analysis`); await page.getByLabel('Project', { exact: true }).selectOption('1'); await page.getByLabel('Source', { exact: true }).selectOption('form:1');
  await expect(page.getByRole('alert')).toContainText('Fixture unavailable'); await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0); await expect(page.locator('#fd-analysis')).toContainText('0');
});
test('catalogue management loads project forms and displays approved public project metadata', async ({ page }) => {
  await api(page, async (route, path) => {
    if (path.endsWith('/sources')) { await route.fulfill({ json: { forms: [{ id: 1, name: 'Survey' }], filtered: [], merged: [] } }); return true; } return false;
  });
  await page.goto(`${appUrl}/field-data/catalog`); await page.getByLabel('Project', { exact: true }).selectOption('1');
  await expect(page.getByLabel('Published form')).toContainText('Survey');
  await expect(page.getByLabel('Public projectTitle')).toBeVisible();
});
test('advanced authoring flags references immediately and links compiler diagnostics', async ({ page }) => {
  await api(page, async (route, path) => {
    if (path.endsWith('/builder-definition')) { await route.fulfill({ json: { definition: { schemaVersion: 2, title: 'Logic', formId: 'logic', questions: [{ id: 'age', type: 'integer', name: 'age', label: 'Age', constraint: '. >= 0' }, { id: 'adult', type: 'calculate', name: 'adult', label: '', calculation: '${age} >= 18' }] } } }); return true; }
    if (path.endsWith('/form-builder/validate')) { await route.fulfill({ json: { valid: false, diagnostics: [{ questionId: 'age', path: '/age', message: 'Fixture compiler diagnostic' }] } }); return true; }
    return false;
  });
  await page.goto(`${appUrl}/projects/1/new-form`); await page.getByRole('tab', { name: 'Build a Form' }).click();
  await page.getByLabel('Advanced authoring').check(); await page.getByLabel('Reopen saved form ID').fill('logic'); await page.getByRole('button', { name: 'Load builder definition' }).click();
  await page.locator('summary').filter({ hasText: 'Expression dependencies' }).click();
  await page.locator('#builder-question-age').getByLabel('Name', { exact: true }).fill('renamed');
  await expect(page.getByText('— missing: repair this reference before compiling')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Validate with compiler' })).toBeDisabled();
  await page.locator('#builder-question-age').getByLabel('Name', { exact: true }).fill('age');
  await page.getByRole('button', { name: 'Validate with compiler' }).click();
  await expect(page.getByText('Fixture compiler diagnostic')).toBeVisible();
  await page.getByRole('button', { name: '/age', exact: true }).click(); await expect(page.locator('#builder-question-age')).toBeFocused();
});
test('advanced authoring identifies circular logic and clears it when repaired', async ({ page }) => {
  await api(page, async (route, path) => {
    if (path.endsWith('/builder-definition')) { await route.fulfill({ json: { definition: { schemaVersion: 2, title: 'Loop', formId: 'loop', questions: [
      { id: 'first', type: 'integer', name: 'first', label: 'First', relevant: '${second} = 1' },
      { id: 'second', type: 'calculate', name: 'second', label: '', calculation: '${first} + 1' }
    ] } } }); return true; } return false;
  });
  await page.goto(`${appUrl}/projects/1/new-form?builder=advanced`);
  await page.getByLabel('Reopen saved form ID').fill('loop'); await page.getByRole('button', { name: 'Load builder definition' }).click();
  const summary = page.locator('summary').filter({ hasText: 'Expression dependencies' });
  await expect(summary).toContainText('possible circular logic'); await summary.click();
  const warning = page.getByRole('alert').filter({ hasText: 'Possible circular visibility or calculation logic' });
  await expect(warning).toContainText('/first'); await expect(warning).toContainText('/second');
  await warning.getByRole('button', { name: '/first', exact: true }).click(); await expect(page.locator('#builder-question-first')).toBeFocused();
  const second = page.locator('#builder-question-second');
  await second.getByText('Logic, translations and choices').click();
  await second.getByLabel('calculation', { exact: true }).fill('1');
  await expect(warning).toHaveCount(0); await expect(summary).not.toContainText('possible circular logic');
  await expect(summary).not.toContainText('repair missing references');
});
test('compiled advanced form enforces repeat constraints, calculates relevance and submits real answers', async ({ page }) => {
  const xml = readFileSync(new URL('../fixtures/advanced.xml', import.meta.url), 'utf8'); let submitted;
  await api(page, async (route, path) => {
    if (path.endsWith('/browser_acceptance.xml') || path.endsWith('/browser_acceptance/draft.xml')) { await route.fulfill({ contentType: 'text/xml', body: xml }); return true; }
    if (path.endsWith('/browser_acceptance')) { await route.fulfill({ json: { name: 'Browser acceptance', xmlFormId: 'browser_acceptance', projectId: 1, webformsEnabled: true, state: 'open', publishedAt: '2026-10-01T00:00:00Z' } }); return true; }
    if (path.endsWith('/browser_acceptance/submissions')) { submitted = route.request().postData(); await route.fulfill({ json: { instanceId: 'fixture' } }); return true; }
    return false;
  });
  await page.goto(`${appUrl}/projects/1/forms/browser_acceptance/submissions/new`);
  await page.getByLabel('North', { exact: true }).check();
  const ages = page.getByRole('spinbutton'); await expect(ages).toHaveCount(2);
  await ages.nth(0).pressSequentially('-1'); await ages.nth(1).pressSequentially('20');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  expect(submitted).toBeUndefined();
  await expect(page.getByText('Age must be nonnegative.')).toBeVisible();
  await ages.nth(0).press('ControlOrMeta+A'); await ages.nth(0).press('Backspace'); await ages.nth(0).pressSequentially('17'); await ages.nth(1).blur();
  await expect(page.getByRole('textbox')).toHaveCount(1);
  await page.getByRole('textbox').fill('Synthetic adult');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Form successfully sent!', exact: true })).toBeVisible();
  expect(submitted).toContain('<adult>0</adult>'); expect(submitted).toContain('<adult>1</adult>'); expect(submitted).toContain('Synthetic adult');
});

test('sidebar opens advanced form authoring through an editable project', async ({ page }) => {
  await api(page, async () => false);
  await page.goto(`${appUrl}/field-data/form-builder`);
  await expect(page.locator('#fd-sidebar').getByRole('link', { name: 'Form builder', exact: true })).toBeVisible();
  await page.getByLabel('Project', { exact: true }).selectOption('1');
  await page.getByRole('link', { name: 'Open Advanced Form Builder' }).click();
  await expect(page).toHaveURL(/\/projects\/1\/new-form\?builder=advanced$/);
  await expect(page.locator('#form-builder')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Advanced authoring (groups, repeats, logic and translations)' })).toBeChecked();
});

test('builder explains missing creation permissions', async ({ page }) => {
  await api(page, async (route, path) => {
    if (path === '/v1/projects') { await route.fulfill({ json: [{ id: 1, name: 'Read only', verbs: ['project.read'] }] }); return true; }
    return false;
  });
  await page.goto(`${appUrl}/field-data/form-builder`);
  await expect(page.getByText('You need permission to create forms in a project. Ask a project manager for access.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Advanced Form Builder' })).toHaveCount(0);
});

test('export jobs survive reload and explain an expired download on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await api(page, async (route, path) => {
    if (path.endsWith('/jobs')) { await route.fulfill({ json: [{ id: 'completed-job', format: 'sav', status: 'Success', completed: 5101, total: 5101, expiresAt: '2026-10-05' }] }); return true; }
    if (path.endsWith('/download')) { await route.fulfill({ status: 404, json: { code: 404.1, message: 'Expired' } }); return true; }
    return false;
  });
  await page.goto(`${appUrl}/field-data/analysis?project=1`);
  await page.getByLabel('Project', { exact: true }).selectOption('1');
  await expect(page.getByRole('region', { name: 'Export jobs' })).toContainText('5101/5101');
  await page.reload();
  await expect(page.getByRole('region', { name: 'Export jobs' })).toContainText('5101/5101');
  await page.getByRole('button', { name: 'Download export', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Download failed. Check expiry and current source permissions.');
});

test('map layer retry clears failure and reference properties remain inert text', async ({ page }) => {
  let attempts = 0;
  await page.route('**/tile.openstreetmap.org/**', route => route.abort());
  await api(page, async (route, path) => {
    if (path.endsWith('/sources')) { await route.fulfill({ json: { forms: [{ id: 1, name: 'Survey' }], filtered: [], merged: [] } }); return true; }
    if (path.endsWith('/query')) { await route.fulfill({ json: { ...result('Map'), map: { type: 'FeatureCollection', features: [] } } }); return true; }
    if (path.endsWith('/map-layers')) {
      attempts += 1;
      await route.fulfill(attempts === 1 ? { status: 503, json: { message: 'Unavailable' } } : { json: [{ id: 'reference', title: 'Synthetic reference', revision: 1,
        definition: { visible: true, attribution: 'Fixture', style: { mode: 'categorical', property: 'category', categories: [{ value: 'Known', color: '#137d92' }], missingColor: '#777777' } },
        data: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-11.79, 8.46] }, properties: { category: '<img src=x onerror="window.injected=true">' } }] }
      }] }); return true;
    }
    return false;
  });
  await page.goto(`${appUrl}/field-data/analysis?project=1`);
  await page.getByLabel('Source', { exact: true }).selectOption('form:1');
  await page.getByRole('button', { name: 'map', exact: true }).click();
  await page.getByRole('button', { name: 'Retry reference layers' }).click();
  await expect(page.getByRole('button', { name: 'Retry reference layers' })).toHaveCount(0);
  await expect(page.getByLabel('Layer legend')).toContainText('Missing or unclassified');
  await page.getByText('Reference feature properties (table alternative)').click();
  await expect(page.locator('.reference-layer details')).toContainText('<img src=x');
  await page.locator('.leaflet-interactive').first().click();
  await expect(page.locator('.leaflet-popup-content')).toContainText('<img src=x');
  await expect(page.locator('.leaflet-popup-content img')).toHaveCount(0);
  expect(await page.evaluate(() => window.injected)).toBeUndefined();
});

const explorerFixture = rows => ({ rows, forms: [], photos: [], charts: { byDistrict: [], byStatus: [], byForm: [], trend: [] } });
test('explorer requests no tiles and invents no GPS points when locations are absent', async ({ page }) => {
  let tiles = 0;
  await page.route('**/tile.openstreetmap.org/**', route => { tiles += 1; return route.abort(); });
  await api(page, async (route, path) => {
    if (path === '/v1/field-data/explore') { await route.fulfill({ json: explorerFixture([{ id: 1, form: 'Synthetic', district: 'Bo', lat: null, lng: null }]) }); return true; }
    return false;
  });
  await page.goto(`${appUrl}/field-data/explore`);
  await page.getByRole('tab', { name: /Map/ }).click();
  await expect(page.getByText('These submissions have no location data yet.')).toBeVisible();
  await expect(page.locator('.leaflet-container')).toHaveCount(0);
  expect(tiles).toBe(0);
});

test('explorer tiles identify only the origin and failures preserve real GPS points with retry', async ({ page }) => {
  let fail = true; const referrers = [];
  const transparentPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==', 'base64');
  await page.route('**/tile.openstreetmap.org/**', async route => {
    referrers.push(route.request().headers().referer);
    await route.fulfill(fail ? { status: 403, body: 'Blocked' } : { status: 200, contentType: 'image/png', body: transparentPng });
  });
  await api(page, async (route, path) => {
    if (path === '/v1/field-data/explore') { await route.fulfill({ json: explorerFixture([{ id: 1, form: '<img src=x onerror=bad>', lat: 8.46, lng: -11.79 }]) }); return true; }
    return false;
  });
  await page.route('**/field-data/explore?private-selection=synthetic', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'referrer-policy': 'same-origin' } });
  });
  await page.goto(`${appUrl}/field-data/explore?private-selection=synthetic`);
  await page.getByRole('tab', { name: /Map/ }).click();
  await expect(page.getByRole('button', { name: 'Retry background map' })).toBeVisible();
  await expect(page.locator('.leaflet-tile')).toHaveCount(0);
  await expect(page.locator('.leaflet-interactive')).toHaveCount(1);
  expect(referrers.length).toBeGreaterThan(0);
  expect(referrers.every(value => value === `${new URL(appUrl).origin}/`)).toBe(true);
  fail = false;
  await page.getByRole('button', { name: 'Retry background map' }).click();
  await expect(page.locator('.leaflet-tile-loaded').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry background map' })).toHaveCount(0);
  await page.locator('.leaflet-interactive').click();
  await expect(page.locator('.leaflet-popup-content')).toContainText('<img src=x');
  await expect(page.locator('.leaflet-popup-content img')).toHaveCount(0);
});

test('imported forms have visual translations, condition authoring and entity configuration', async ({ page }) => {
  let validated;
  await api(page, async (route, path) => {
    if (path.endsWith('/form-builder/import')) { await route.fulfill({ json: { definition: { schemaVersion: 2, title: 'Imported fixture', formId: 'imported_fixture', lists: {}, questions: [{ id: 'person', name: 'person', type: 'text', label: 'Person' }] } } }); return true; }
    if (path.endsWith('/form-builder/validate')) { validated = route.request().postDataJSON(); await route.fulfill({ json: { valid: true, diagnostics: [] } }); return true; }
    return false;
  });
  await page.goto(`${appUrl}/projects/1/new-form?builder=advanced`);
  await page.getByLabel('Import XLSForm into builder').setInputFiles({ name: 'fixture.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('synthetic browser fixture; parser tested separately') });
  await expect(page.getByLabel('Form title', { exact: true })).toHaveValue('Imported fixture');
  await page.locator('.advanced-question').getByText('Logic, translations and choices', { exact: true }).click();
  const labels = page.getByRole('group', { name: 'Translated labels', exact: true }); await labels.getByLabel('Language').fill('French'); await labels.getByRole('button', { name: 'Add Language' }).click(); await labels.getByLabel('French', { exact: true }).fill('Personne');
  const condition = page.getByRole('group', { name: 'Build a condition' }); await condition.getByLabel('Field', { exact: true }).selectOption('person'); await condition.getByLabel('Value', { exact: true }).fill('Yes'); await condition.getByRole('button', { name: 'Apply condition' }).click();
  await page.getByText('External data and entity workflow', { exact: true }).click();
  await page.getByLabel('Entity list name', { exact: true }).fill('people'); await page.getByLabel('Entity label field', { exact: true }).selectOption('person'); await page.getByRole('button', { name: 'Configure entity creation' }).click();
  await page.getByRole('button', { name: 'Validate with compiler' }).click();
  await expect(page.getByRole('region', { name: 'Compiler diagnostics' })).toContainText('Compilation passed');
  expect(validated.questions[0].translations.French).toBe('Personne'); expect(validated.questions[0].relevant).toBe("${person} = 'Yes'"); expect(validated.extraSheets[0].rows[0][0]).toBe('dataset'); expect(validated.extraSheets[0].rows[1][1]).toBe('${person}');
  await page.screenshot({ path: '/tmp/field-data-builder-extensions-desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true); await page.screenshot({ path: '/tmp/field-data-builder-extensions-mobile.png' });
});

test('builder adds explicit optional uncertainty follow-ups without changing the answer question', async ({ page }) => {
  let validated;
  await api(page, async (route, path) => {
    if (path.endsWith('/builder-definition')) { await route.fulfill({ json: { definition: { schemaVersion: 2, title: 'Uncertainty', formId: 'uncertainty', lists: {}, questions: [
      { id: 'eligible', name: 'eligible', type: 'text', label: 'Eligible' },
      { id: 'age', name: 'age', type: 'integer', label: 'Age', required: true, relevant: "${eligible} = 'yes'" }
    ] } } }); return true; }
    if (path.endsWith('/form-builder/validate')) { validated = route.request().postDataJSON(); await route.fulfill({ json: { valid: true, diagnostics: [] } }); return true; }
    return false;
  });
  await page.goto(`${appUrl}/projects/1/new-form?builder=advanced`);
  await page.getByLabel('Reopen saved form ID').fill('uncertainty'); await page.getByRole('button', { name: 'Load builder definition' }).click();
  const source = page.locator('.builder-question-card').nth(1);
  await source.getByRole('button', { name: 'Add uncertainty follow-up' }).click();
  await expect(page.getByRole('alert')).toContainText('Make the original question optional');
  await source.getByLabel('Required expression').fill('');
  await source.getByRole('button', { name: 'Add uncertainty follow-up' }).click();
  await expect(page.getByText(/original question was not changed/)).toBeVisible();
  await expect(page.locator('.builder-question-card')).toHaveCount(4);
  await page.getByRole('button', { name: 'Validate with compiler' }).click();
  await expect.poll(() => validated?.questions?.length).toBe(4);
  expect(validated.questions[1]).toMatchObject({ name: 'age', type: 'integer', label: 'Age', required: '', relevant: "${eligible} = 'yes'" });
  const status = validated.questions[2]; const note = validated.questions[3];
  expect(status).toMatchObject({ type: 'select_one', name: 'unc_age', required: false, relevant: "${eligible} = 'yes'" });
  expect(status.choices.map(c => c.name)).toEqual(['certain', 'estimate', 'unsure', 'declined_answer', 'declined_assessment']);
  expect(status.constraint).toContain('normalize-space(${age})');
  expect(note).toMatchObject({ type: 'text', name: 'unc_age_note', required: false });
  expect(note.relevant).toContain("${unc_age} = 'unsure'");
  await page.setViewportSize({ width: 320, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('repeat scope and team visibility are saved and restored in the analysis controls', async ({ page }) => {
  let saved;
  const repeatFields = [{ path: '/members/age', name: 'Age', type: 'int' }];
  await api(page, async (route, path) => {
    if (path.endsWith('/sources')) { await route.fulfill({ json: { forms: [{ id: 1, name: 'Survey' }], filtered: [], merged: [] } }); return true; }
    if (path.endsWith('/query')) { const body = route.request().postDataJSON(); await route.fulfill({ json: { ...result('Fixture'), repeatPaths: ['/members'], ...(body.repeatPath ? { availableFields: repeatFields, fields: repeatFields, definition: { ...definition, repeatPath: '/members', columns: ['/members/age'] }, rows: [{ instanceId: 'uuid:1', sourceForm: 'simple', repeatIndex: 1, data: { '/members/age': '18' } }] } : {}) } }); return true; }
    if (path.endsWith('/views')) { if (route.request().method() === 'POST') { saved = route.request().postDataJSON(); await route.fulfill({ json: saved }); } else await route.fulfill({ json: saved ? [{ ...saved, revision: 1, canDelete: true }] : [] }); return true; } return false;
  });
  await page.goto(`${appUrl}/field-data/analysis?project=1`); await page.getByLabel('Source', { exact: true }).selectOption('form:1');
  await page.getByLabel('Analysis scope').selectOption('/members'); await expect(page.locator('.analysis-table')).toContainText('18');
  await page.getByLabel('View title').fill('Team repeat analysis'); await page.getByLabel('View visibility').selectOption('project'); await page.getByRole('button', { name: 'Save view', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('View saved'); expect(saved.definition.repeatPath).toBe('/members'); expect(saved.visibility).toBe('project');
  await page.getByLabel('Saved view').selectOption(saved.id); await page.reload(); await expect(page.getByLabel('Analysis scope')).toHaveValue('/members'); await expect(page.getByLabel('View visibility')).toHaveValue('project');
});

test('dataset publication requires separate field approvals and invalidates stale previews', async ({ page }) => {
  let previewPayload;
  await api(page, async (route, path) => {
    if (path.endsWith('/sources')) { await route.fulfill({ json: { forms: [{ id: 1, name: 'Survey' }], filtered: [], merged: [] } }); return true; }
    if (path.endsWith('/catalog/fields')) { await route.fulfill({ json: fields }); return true; }
    if (path.endsWith('/catalog/preview')) { previewPayload = route.request().postDataJSON(); await route.fulfill({ json: { metadata: {}, release: { kind: 'dataset', records: [{ Answer: 'Synthetic' }], suppressed: false }, hash: 'synthetic-preview-hash' } }); return true; } return false;
  });
  await page.goto(`${appUrl}/field-data/catalog?project=1`); await page.getByLabel('Project', { exact: true }).selectOption('1'); await page.getByLabel('Published form').selectOption('1'); await page.getByLabel('Release type').selectOption('dataset');
  await page.getByRole('checkbox', { name: '/name', exact: true }).check(); await page.getByLabel('Public column label').fill('Answer'); await page.getByLabel('Release purpose').fill('Synthetic fixture'); await page.getByLabel('Approve selected text answers').check(); await page.getByLabel('These selected fields and contents').check();
  await page.getByRole('button', { name: 'Preview exact public release' }).click(); await expect(page.getByRole('button', { name: 'Publish this snapshot' })).toBeDisabled();
  expect(previewPayload.fields).toEqual([{ path: '/name', label: 'Answer' }]); expect(previewPayload.releasePolicy.allowText).toBe(true);
  await page.getByLabel('I reviewed the licence').check(); await expect(page.getByRole('button', { name: 'Publish this snapshot' })).toBeEnabled();
  await page.getByLabel('Approve selected text answers').uncheck(); await expect(page.getByRole('button', { name: 'Publish this snapshot' })).toHaveCount(0);
});

test('unsupported XLSForm import preserves the current draft and explains the fallback', async ({ page }) => {
  await api(page, async (route, path) => {
    if (path.endsWith('/form-builder/import')) { await route.fulfill({ status: 400, json: { message: 'Unsupported workbook. Use the original spreadsheet upload.' } }); return true; } return false;
  });
  await page.goto(`${appUrl}/projects/1/new-form?builder=advanced`); await page.getByLabel('Form title', { exact: true }).fill('Keep this draft');
  await page.getByLabel('Import XLSForm into builder').setInputFiles({ name: 'unsupported.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('synthetic invalid workbook') });
  await expect(page.getByRole('alert')).toContainText('original spreadsheet upload'); await expect(page.getByLabel('Form title', { exact: true })).toHaveValue('Keep this draft');
});

test('remote map connections are saved without returning provider credentials to the layer display', async ({ page }) => {
  let saved;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==', 'base64');
  await page.route('**/tile.openstreetmap.org/**', route => route.fulfill({ contentType: 'image/png', body: png }));
  await api(page, async (route, path) => {
    if (path.endsWith('/sources')) { await route.fulfill({ json: { forms: [{ id: 1, name: 'Survey' }], filtered: [], merged: [] } }); return true; }
    if (path.endsWith('/query')) { await route.fulfill({ json: { ...result('Map'), map: { type: 'FeatureCollection', features: [] } } }); return true; }
    if (path.endsWith('/map-layers/remote')) { saved = route.request().postDataJSON(); await route.fulfill({ json: { id: 'remote' } }); return true; }
    if (path.endsWith('/map-layers')) { await route.fulfill({ json: saved ? [{ id: 'remote', title: saved.title, revision: 1, definition: { sourceType: 'wms', visible: true, attribution: saved.attribution, layers: saved.layers }, data: { type: 'FeatureCollection', features: [] } }] : [] }); return true; }
    if (path.endsWith('/tile')) { await route.fulfill({ contentType: 'image/png', body: png }); return true; } return false;
  });
  await page.goto(`${appUrl}/field-data/analysis?project=1`); await page.getByLabel('Source', { exact: true }).selectOption('form:1'); await page.getByRole('button', { name: 'map', exact: true }).click();
  await page.getByLabel('Remote layer title').fill('Synthetic boundaries'); await page.getByLabel('HTTPS source URL').fill('https://provider.example/wms'); await page.getByLabel('WMS layer names').fill('boundaries'); await page.getByLabel('Authorization header').fill('Bearer synthetic-secret'); await page.getByLabel('Provider attribution').fill('Fixture provider'); await page.getByRole('button', { name: 'Save remote connection' }).click();
  await expect(page.getByLabel('Authorization header')).toHaveValue(''); await expect(page.locator('.reference-layer')).toContainText('Synthetic boundaries'); expect(saved.sourceType).toBe('wms'); expect(saved.authorization).toBe('Bearer synthetic-secret'); await expect(page.locator('.reference-layer')).not.toContainText('synthetic-secret');
});

test('public dataset renders approved answers and rechecks revocation before media download', async ({ page }) => {
  let revoked = false;
  const release = { id: 'fixture-release', title: 'Approved dataset', license: 'CC-BY-4.0', attribution: 'Fixture', release: { kind: 'dataset', fields: [{ label: 'Answer' }, { label: 'Photo' }], records: [{ Answer: 'Approved answer', Photo: { encoding: 'base64', contentType: 'image/png', data: 'aGVsbG8=' } }] } };
  await api(page, async (route, path) => {
    if (path === '/v1/field-data/catalog') { await route.fulfill({ json: [release] }); return true; }
    if (path === '/v1/field-data/catalog/fixture-release') { await route.fulfill(revoked ? { status: 404, json: { message: 'Release revoked' } } : { json: release }); return true; }
    return false;
  });
  await page.goto(`${appUrl}/catalog`); await page.getByRole('button', { name: 'Approved dataset', exact: true }).click();
  await expect(page.locator('.public-dataset-table')).toContainText('Approved answer');
  const download = page.waitForEvent('download'); await page.getByRole('button', { name: 'Accept licence and download media' }).click();
  expect((await download).suggestedFilename()).toBe('public-fixture-release-0.png');
  revoked = true; await page.getByRole('button', { name: 'Accept licence and download media' }).click();
  await expect(page.getByRole('alert')).toContainText('Release revoked');
});

const interfaceUser = { id: 1, displayName: 'Fixture Administrator', email: 'fixture@example.test', createdAt: '2026-01-01T00:00:00Z', verbs: ['project.create', 'user.list', 'audit.read', 'backup.run', 'config.set'], preferences: { site: {}, projects: {} } };
const interfaceFixtures = {
  '/v1/users/current': interfaceUser,
  '/v1/users/1': { id: 1, displayName: 'Fixture Administrator', email: 'fixture@example.test', createdAt: '2026-01-01T00:00:00Z' },
  '/v1/field-data/stats': { kpi: { projects: 1, forms: 0, submissions: 0, users: 1 }, recentSubmissions: [], projects: [], submissionsTrend: [], topForms: [], systemStatus: null },
  '/v1/field-data/templates': { templates: [], qualityRules: [] },
  '/v1/field-data/team': { members: [], totals: { enumerators: 0, submissions: 0, avgApproval: 0 } },
  '/v1/field-data/cases': { cases: [], counts: { total: 0, active: 0, closed: 0 } },
  '/v1/field-data/assignments': { assignments: [], counts: { open: 0, overdue: 0, done: 0 } },
  '/v1/field-data/cleaning': { items: [], counts: { open: 0, corrected: 0, rejected: 0 } },
  '/v1/field-data/dhis2-settings': {},
  '/v1/field-data/operations': { checks: [], alerts: [], events: [], policy: {}, backupEncryptionConfigured: true },
  '/v1/field-data/explore': { forms: [], rows: [], photos: [], points: [], charts: { byDistrict: [], byStatus: [], byForm: [], trend: [] } },
  '/v1/field-data/report': { generatedAt: '2026-10-04T00:00:00Z', kpi: { submissions: 0, approved: 0, rejected: 0, inReview: 0, forms: 0 }, approvalRate: 0, trend: [], topForms: [], team: [], districtCounts: [] }
};
for (const width of [1280, 320]) test(`page layouts reflow at ${width}px with keyboard-accessible navigation`, async ({ page }) => {
  test.setTimeout(120000); const errors = []; page.on('pageerror', error => errors.push(`${page.url()}: ${error.stack}`));
  await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await api(page, async (route, path) => {
    if (Object.hasOwn(interfaceFixtures, path)) { await route.fulfill({ json: interfaceFixtures[path] }); return true; }
    if (path.endsWith('/sources')) { await route.fulfill({ json: { forms: [], filtered: [], merged: [] } }); return true; }
    return false;
  });
  for (const path of ['/', '/users', '/account/edit', '/system/audits', '/field-data', '/field-data/form-builder', '/field-data/templates', '/field-data/catalog', '/field-data/analysis', '/field-data/explore', '/field-data/media', '/field-data/cases', '/field-data/assignments', '/field-data/cleaning', '/field-data/team', '/field-data/dhis2', '/field-data/webhooks', '/field-data/backups', '/field-data/operations', '/field-data/report']) {
    await page.goto(`${appUrl}${path}`); await expect(page.locator('#fd-main-content')).toBeVisible(); await expect(page.locator('.fd-shell')).toBeVisible();
    await expect(page.locator('#fd-main-content h1:visible').first()).toBeVisible();
    const spills = await page.evaluate(() => Array.from(document.querySelectorAll('body *')).filter(el => el.getBoundingClientRect().right > window.innerWidth + 1 && window.getComputedStyle(el).display !== 'none').map(el => `${el.tagName}.${el.className} ${Math.round(el.getBoundingClientRect().right)}`).slice(0, 15));
    // Route transitions and font loading can briefly retain the previous page's
    // scroll width. Require the layout to settle without allowing persistent overflow.
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      { message: `${path}: ${spills.join(', ')}`, timeout: 10000 }).toBe(true);
    if (width === 320) {
      const toggle = page.getByRole('button', { name: 'Open navigation', exact: true }); await toggle.focus(); await page.keyboard.press('Enter');
      await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible();
      await page.getByRole('button', { name: 'Close navigation' }).press('Escape'); await expect(toggle).toBeFocused();
    }
    if (['/field-data', '/field-data/form-builder', '/field-data/dhis2', '/field-data/analysis'].includes(path)) await page.screenshot({ path: `/tmp/ui-${path.split('/').at(-1)}-${width}.png`, fullPage: true });
  }
  expect(errors).toEqual([]);
});

test('builder removal can be undone and mobile navigation reaches the builder', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 }); await api(page, async () => false);
  await page.goto(`${appUrl}/field-data`); await page.getByRole('button', { name: 'Open navigation' }).click();
  const primary = page.getByRole('navigation', { name: 'Primary navigation' });
  await primary.getByText('Admin', { exact: true }).click(); await primary.getByRole('link', { name: 'Form builder', exact: true }).click();
  await page.getByLabel('Project', { exact: true }).selectOption('1'); await page.getByRole('link', { name: 'Open advanced form builder' }).click();
  await page.getByRole('button', { name: 'Add question', exact: true }).click();
  const last = page.locator('.builder-question-card').last(); await last.getByLabel('Label', { exact: true }).fill('Keep this question');
  const count = await page.locator('.builder-question-card').count(); await last.getByRole('button', { name: 'Remove question', exact: true }).click();
  await expect(page.locator('.builder-question-card')).toHaveCount(count - 1); await page.getByRole('button', { name: 'Undo removal' }).click();
  await expect(page.locator('.builder-question-card')).toHaveCount(count); await expect(page.locator('.builder-question-card').last().getByLabel('Label', { exact: true })).toHaveValue('Keep this question');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('explorer tabs support arrow keys and expose the selected state', async ({ page }) => {
  await api(page, async (route, path) => { if (path === '/v1/field-data/explore') { await route.fulfill({ json: interfaceFixtures[path] }); return true; } return false; });
  await page.goto(`${appUrl}/field-data/explore`); const table = page.getByRole('tab', { name: /Table/ }); await table.focus(); await table.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /Map/ })).toBeFocused(); await expect(page.getByRole('tab', { name: /Map/ })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: /Map/ }).press('Home'); await expect(table).toHaveAttribute('aria-selected', 'true');
});

for (const width of [1280, 320]) test(`public landing page supports navigation and FAQ disclosure at ${width}px`, async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/client-config.json', route => route.fulfill({ json: {} }));
  await page.route('**/version.txt', route => route.fulfill({ body: 'fixture' }));
  await page.route('**/v1/**', route => route.fulfill({ status: 401, json: { code: 401.2, message: 'Not authenticated' } }));
  await page.goto(appUrl);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Better field data. Clearer decisions.');
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.locator('.navbar')).toHaveCount(0);
  await expect(page.locator('.landing-product figcaption')).toContainText('example data');
  expect(await page.locator('.landing-product img').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const features = page.getByRole('navigation', { name: 'Page navigation' }).getByRole('link', { name: 'Features', exact: true });
  await features.focus(); await page.keyboard.press('Enter'); await expect(page).toHaveURL(/#landing-capabilities$/);
  const question = page.locator('summary').filter({ hasText: 'Can our team collect data offline?' });
  const answer = question.locator('..').locator('p'); await expect(answer).toBeHidden();
  await question.focus(); await page.keyboard.press('Enter'); await expect(answer).toBeVisible();
  await expect(question.locator('.when-open')).toBeVisible();
  await page.keyboard.press('Enter'); await expect(answer).toBeHidden();
  await expect(page.locator('#landing-contact a[href="mailto:contact@quantixsl.com"]')).toHaveCount(2);
  await expect(page.locator('#landing-contact a[href="tel:+23276141009"]')).toBeVisible();
  await expect(page.locator('#landing-contact a[href="tel:+23276603107"]')).toBeVisible();
  await page.getByRole('link', { name: 'Log in', exact: true }).first().click();
  await expect(page).toHaveURL(/\/login$/); await expect(page.locator('.navbar')).toBeVisible();
  expect(errors).toEqual([]);
});


test('analysis recode preference refreshes the displayed data and is preserved in saved views', async ({ page }) => {
  const requests = []; let saved;
  await api(page, async (route, path) => {
    if (path.endsWith('/sources')) { await route.fulfill({ json: { forms: [{ id: 1, name: 'Survey' }], filtered: [], merged: [] } }); return true; }
    if (path.endsWith('/views')) {
      if (route.request().method() === 'POST') { saved = route.request().postDataJSON(); await route.fulfill({ json: saved }); }
      else await route.fulfill({ json: saved ? [{ ...saved, revision: 1 }] : [] }); return true;
    }
    if (path.endsWith('/query')) {
      const body = route.request().postDataJSON(); requests.push(body);
      await route.fulfill({ json: { ...result(body.recodes ? 'Aligned answer' : 'Stored answer'), definition: { ...definition, recodes: body.recodes },
        recodes: { applied: body.recodes === true, rules: body.recodes ? [{ id: 'r1', kind: 'value', path: '/name' }] : [], skippedPathRules: body.recodes ? 1 : 0 } } }); return true;
    }
    return false;
  });
  await page.goto(`${appUrl}/field-data/analysis?project=1`); await page.getByLabel('Source', { exact: true }).selectOption('form:1');
  await expect(page.locator('.analysis-table')).toContainText('Aligned answer');
  await expect(page.locator('#fd-analysis')).toContainText('Filters select stored answers before recoding');
  await expect(page.locator('#fd-analysis')).toContainText('old source paths are not exposed');
  const toggle = page.getByLabel("Apply the form's recode rules", { exact: false });
  await toggle.uncheck(); await expect(page.locator('.analysis-table')).toContainText('Stored answer');
  await expect(page.locator('#fd-analysis')).toContainText('Showing stored answers; recodes are off.');
  await page.getByLabel('View title').fill('Stored view'); await page.getByRole('button', { name: 'Save view', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('View saved'); expect(saved.definition.recodes).toBe(false);
  await toggle.check(); await expect(page.locator('.analysis-table')).toContainText('Aligned answer');
  await page.getByLabel('Saved view').selectOption(saved.id);
  await expect(page.locator('.analysis-table')).toContainText('Stored answer'); await expect(toggle).not.toBeChecked();
  expect(requests.some(body => body.recodes === true)).toBe(true); expect(requests.some(body => body.recodes === false)).toBe(true);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('advanced authoring links ambiguous reference targets and enables compilation after repair', async ({ page }) => {
  await api(page, async (route, path) => {
    if (!path.endsWith('/builder-definition')) return false;
    await route.fulfill({ json: { definition: { schemaVersion: 2, title: 'Ambiguous', formId: 'ambiguous', questions: [
      { id: 'first', type: 'integer', name: 'age', label: 'First age' },
      { id: 'second', type: 'integer', name: 'age', label: 'Second age' },
      { id: 'result', type: 'calculate', name: 'result', label: '', calculation: '${age} + 1' }
    ] } } }); return true;
  });
  await page.goto(`${appUrl}/projects/1/new-form?builder=advanced`);
  await page.getByLabel('Reopen saved form ID').fill('ambiguous');
  await page.getByRole('button', { name: 'Load builder definition' }).click();
  const summary = page.locator('summary').filter({ hasText: 'Expression dependencies' });
  await expect(summary).toContainText('repair ambiguous references'); await summary.click();
  await expect(page.getByRole('alert').filter({ hasText: 'multiple questions have this name' })).toBeVisible();
  const targets = page.getByRole('button', { name: '/age', exact: true });
  await expect(targets).toHaveCount(2);
  await targets.nth(1).click(); await expect(page.locator('#builder-question-second')).toBeFocused();
  await expect(page.getByRole('button', { name: 'Validate with compiler' })).toBeDisabled();
  await page.locator('#builder-question-second').getByLabel('Name', { exact: true }).fill('other_age');
  await expect(summary).not.toContainText('repair ambiguous references');
  await expect(page.getByRole('button', { name: 'Validate with compiler' })).toBeEnabled();
});

test('removal preview links dependent questions and updates after removal and undo', async ({ page }) => {
  await api(page, async (route, path) => {
    if (!path.endsWith('/builder-definition')) return false;
    await route.fulfill({ json: { definition: { schemaVersion: 2, title: 'Removal', formId: 'removal', questions: [
      { id: 'age', type: 'integer', name: 'age', label: 'Age' },
      { id: 'result', type: 'calculate', name: 'result', label: '', calculation: '${age} + 1' }
    ] } } }); return true;
  });
  await page.goto(`${appUrl}/projects/1/new-form?builder=advanced`);
  await page.getByLabel('Reopen saved form ID').fill('removal');
  await page.getByRole('button', { name: 'Load builder definition' }).click();
  const source = page.locator('.builder-question-card').filter({ has: page.locator('#builder-question-age') });
  const preview = source.locator('.builder-removal-impact');
  await expect(preview).toContainText('Removal affects 1 expression reference');
  await preview.locator('summary').click();
  await preview.getByRole('button', { name: '/result · calculation', exact: true }).click();
  await expect(page.locator('#builder-question-result')).toBeFocused();
  await source.getByRole('button', { name: 'Remove question', exact: true }).click();
  const dependencies = page.locator('summary').filter({ hasText: 'Expression dependencies' });
  await expect(dependencies).toContainText('repair missing references');
  await expect(page.getByRole('button', { name: 'Validate with compiler' })).toBeDisabled();
  await page.getByRole('button', { name: 'Undo removal' }).click();
  await expect(preview).toContainText('Removal affects 1 expression reference');
  await expect(dependencies).not.toContainText('repair missing references');
  await expect(page.getByRole('button', { name: 'Validate with compiler' })).toBeEnabled();
});

test('nested removal previews external references and undo restores the original subtree', async ({ page }) => {
  let validated;
  const nested = { id: 'members', type: 'repeat', name: 'members', label: 'Members', children: [
    { id: 'age', type: 'integer', name: 'age', label: 'Age', translations: { French: 'Age traduit' } },
    { id: 'local', type: 'calculate', name: 'local', label: '', calculation: '${age} + 1' }
  ] };
  await api(page, async (route, path) => {
    if (path.endsWith('/builder-definition')) {
      await route.fulfill({ json: { definition: { schemaVersion: 2, title: 'Nested removal', formId: 'nested_removal', questions: [
        { id: 'household', type: 'group', name: 'household', label: 'Household', children: [nested] },
        { id: 'outside', type: 'calculate', name: 'outside', label: '', calculation: '${age} + 2' }
      ] } } }); return true;
    }
    if (path.endsWith('/form-builder/validate')) {
      validated = route.request().postDataJSON();
      await route.fulfill({ json: { valid: true, diagnostics: [] } }); return true;
    }
    return false;
  });
  await page.goto(`${appUrl}/projects/1/new-form?builder=advanced`);
  await page.getByLabel('Reopen saved form ID').fill('nested_removal');
  await page.getByRole('button', { name: 'Load builder definition' }).click();
  const group = page.locator('#builder-question-household');
  const childRow = group.locator(':scope > div').filter({ has: page.locator('#builder-question-members') });
  const preview = childRow.locator(':scope > .builder-removal-impact');
  await expect(preview).toContainText('Removal affects 1 expression reference');
  await preview.locator('summary').click();
  await expect(preview).not.toContainText('/household/members/local');
  await preview.getByRole('button', { name: '/outside · calculation', exact: true }).click();
  await expect(page.locator('#builder-question-outside')).toBeFocused();
  await childRow.getByRole('button', { name: 'Remove child', exact: true }).last().click();
  await expect(page.locator('#builder-question-members')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Validate with compiler' })).toBeDisabled();
  await group.getByRole('button', { name: 'Undo child removal', exact: true }).click();
  await expect(page.locator('#builder-question-members')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Validate with compiler' })).toBeEnabled();
  await page.getByRole('button', { name: 'Validate with compiler' }).click();
  await expect.poll(() => validated?.questions[0]?.children).toEqual([nested]);
  const repeat = page.locator('#builder-question-members');
  const ageRow = repeat.locator(':scope > div').filter({ has: page.locator('#builder-question-age') });
  await ageRow.getByRole('button', { name: 'Remove child', exact: true }).click();
  await expect(page.locator('#builder-question-age')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Validate with compiler' })).toBeDisabled();
  await repeat.getByRole('button', { name: 'Undo child removal', exact: true }).click();
  await expect(page.locator('#builder-question-age')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Validate with compiler' })).toBeEnabled();
  await ageRow.getByRole('button', { name: 'Remove child', exact: true }).click();
  await expect(repeat.getByRole('button', { name: 'Undo child removal', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Load builder definition' }).click();
  await expect(page.locator('#builder-question-age')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo child removal', exact: true })).toHaveCount(0);
});

test('condition builder groups AND and OR rules, retains replacements and rejects stale fields', async ({ page }) => {
  let validated;
  await api(page, async (route, path) => {
    if (path.endsWith('/builder-definition')) {
      await route.fulfill({ json: { definition: { schemaVersion: 2, title: 'Compound', formId: 'compound', questions: [
        { id: 'age', type: 'integer', name: 'age', label: 'Age' },
        { id: 'eligible', type: 'text', name: 'eligible', label: 'Eligible' },
        { id: 'target', type: 'integer', name: 'target', label: 'Target', required: true, relevant: "${eligible} = 'yes' or ${age} = 0" }
      ] } } }); return true;
    }
    if (path.endsWith('/form-builder/validate')) { validated = route.request().postDataJSON(); await route.fulfill({ json: { valid: true, diagnostics: [] } }); return true; }
    return false;
  });
  await page.goto(`${appUrl}/projects/1/new-form?builder=advanced`);
  await page.getByLabel('Reopen saved form ID').fill('compound'); await page.getByRole('button', { name: 'Load builder definition' }).click();
  const question = page.locator('#builder-question-target');
  await question.getByText('Logic, translations and choices', { exact: true }).click();
  const condition = question.getByRole('group', { name: 'Build a condition', exact: true });
  await condition.getByLabel('Field', { exact: true }).selectOption('age');
  await condition.getByLabel('Comparison').selectOption('>=');
  await condition.getByLabel('Value', { exact: true }).fill('18'); await condition.getByLabel('Numeric value', { exact: true }).check();
  await condition.getByLabel('Combine with existing condition').selectOption('all');
  await condition.getByRole('button', { name: 'Apply condition' }).click();
  const combined = "(${eligible} = 'yes' or ${age} = 0) and (${age} >= 18)";
  await expect(question.getByLabel('relevant', { exact: true })).toHaveValue(combined);
  await condition.getByLabel('Combine with existing condition').selectOption('any');
  await condition.getByLabel('Value', { exact: true }).fill('65'); await condition.getByRole('button', { name: 'Apply condition' }).click();
  await expect(question.getByLabel('relevant', { exact: true })).toHaveValue(`(${combined}) or (\${age} >= 65)`);
  await page.locator('#builder-question-age').getByLabel('Name', { exact: true }).fill('years');
  await condition.getByRole('button', { name: 'Apply condition' }).click();
  await expect(condition.getByRole('alert')).toContainText('Choose an existing question');
  await expect(question.getByLabel('relevant', { exact: true })).toHaveValue(`(${combined}) or (\${age} >= 65)`);
  await page.locator('#builder-question-age').getByLabel('Name', { exact: true }).fill('age');
  await condition.getByLabel('Apply to').selectOption('required');
  await condition.getByLabel('Combine with existing condition').selectOption('all');
  await condition.getByRole('button', { name: 'Apply condition' }).click();
  await expect(question.getByLabel('Required expression (blank, yes, or XPath)')).toHaveValue('(true()) and (${age} >= 65)');
  await condition.getByLabel('Apply to').selectOption('calculation');
  await expect(condition.getByLabel('Combine with existing condition')).toHaveCount(0);
  await condition.getByLabel('Comparison').selectOption('+');
  await condition.getByLabel('Value', { exact: true }).fill('1'); await condition.getByRole('button', { name: 'Apply condition' }).click();
  await expect(question.getByLabel('calculation', { exact: true })).toHaveValue('${age} + 1');
  await page.getByRole('button', { name: 'Validate with compiler' }).click();
  await expect.poll(() => validated?.questions[2]?.required).toBe('(true()) and (${age} >= 65)');
  expect(validated.questions[2].calculation).toBe('${age} + 1');
});
