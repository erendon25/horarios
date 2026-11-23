// Two computers against one isolated backend: an unsaved draft left on one
// browser must not hide a schedule published later from another one.
// Fictional local documents only; this never contacts production.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const port = process.env.BUK_QA_PORT || '4251', base = `http://127.0.0.1:${port}`, output = 'output/schedule-draft-devices';
await mkdir(output, { recursive: true });
const server = spawn(process.execPath, ['scripts/serve-buk-qa.mjs'], { env: { ...process.env, BUK_QA_PORT: port, BUK_QA_FOCUS_PREVIEW: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
const draftKey = 'schedule_draft_v2:qa-admin:qa-store:2026-10-12_to_2026-10-18';
const schedulePath = 'schedules/F01_2026-10-12_to_2026-10-18';
const errors = [], external = [];
const pass = message => console.log(`PASS: ${message}`);
const poll = async (action, message) => { for (let i = 0; i < 150; i++) { if (await action()) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw Error(message); };
let browser;
try {
  await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('QA startup timeout')), 30000); server.once('error', reject); server.stdout.on('data', data => { if (data.toString().includes('Editor BUK aislado:')) { clearTimeout(timer); resolve(); } }); });
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
  const open = async context => {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://**/*', route => { external.push(route.request().url()); return route.abort(); });
    await page.goto(base);
    await page.getByRole('region', { name: 'Matriz de cobertura por posición y horario', exact: true }).locator('td').first().waitFor();
    const panel = page.getByTestId('focus-staff-panel');
    if (!await panel.isVisible()) await page.locator('button[aria-controls="focus-staff-panel"]').click();
    await panel.getByLabel('Buscar colaborador', { exact: true }).fill('Camila');
    const off = page.locator('[data-focus-person-id="F01"]').getByRole('checkbox', { name: /Día libre/ });
    await off.waitFor();
    return { page, off, draft: () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), draftKey) };
  };
  const read = async page => (await (await page.request.get(`${base}/qa-document?path=${encodeURIComponent(schedulePath)}`)).json()).data;
  const publish = (page, data) => page.request.post(`${base}/qa-document`, { data: { path: schedulePath, data } });
  const leaveRestDraft = async context => {
    const pc = await open(context);
    pc.page.once('dialog', dialog => dialog.accept());
    await pc.off.check();
    await poll(async () => (await pc.draft())?.changes.F01?.monday?.off, 'Rest day was not drafted');
    await pc.page.close({ runBeforeUnload: false });
  };

  const otherPc = await browser.newContext({ viewport: { width: 1600, height: 1000 }, timezoneId: 'America/Lima' });
  const probe = await open(otherPc);
  const original = await read(probe.page);
  assert.ok(original?.monday?.start, 'Fixture must have a Monday shift for Camila');
  await probe.page.close();

  // 1. Unsaved draft, nobody else publishes: the draft still applies.
  await leaveRestDraft(otherPc);
  let pc = await open(otherPc);
  assert.equal(await pc.off.isChecked(), true);
  assert.equal(await pc.page.getByTestId('stale-draft-review').count(), 0);
  await pc.page.getByText('Borrador recuperado en este navegador', { exact: true }).waitFor();
  pass('Sin publicaciones de otro equipo, el borrador pendiente se aplica y la vista de cobertura avisa que es un borrador recuperado');
  await pc.page.close({ runBeforeUnload: false });

  // 2. The laptop publishes Monday afterwards: the published shift wins.
  await publish(probe.page, { ...original, monday: { ...original.monday, off: false, start: '08:00', end: '16:00' } });
  pc = await open(otherPc);
  await poll(async () => !await pc.off.isChecked(), 'The old local rest day still hides the published shift');
  const review = pc.page.getByTestId('stale-draft-review');
  await review.waitFor();
  await review.locator('summary').click();
  assert.match(await review.textContent(), /Camila.*copia local Descanso.*publicado 08:00–16:00/s);
  assert.equal((await pc.draft()).changes.F01, undefined, 'The stale copy must not be sent by Guardar');
  assert.equal((await pc.draft()).stale.F01.monday.off, true, 'The stale copy is kept for review');
  assert.ok(Object.keys((await pc.draft()).stale.F01).length > 1, 'Related days of the same week are set aside together');
  await pc.page.screenshot({ path: `${output}/published-wins.png` });
  pass('Un borrador viejo de otro equipo no tapa lo publicado: se muestra 08:00–16:00 y la copia local queda para revisión sin enviarse');

  await review.getByRole('button', { name: 'Mantener lo publicado y descartar la copia', exact: true }).click();
  await review.waitFor({ state: 'detached' });
  await pc.page.close({ runBeforeUnload: false });
  pc = await open(otherPc);
  assert.equal(await pc.off.isChecked(), false);
  assert.equal(await pc.page.getByTestId('stale-draft-review').count(), 0);
  assert.deepEqual((await pc.draft()).stale, {});
  pass('Descartar la copia deja solo lo publicado, también al volver a abrir');
  await pc.page.close({ runBeforeUnload: false });

  // 3. Recovering the local copy is explicit and stays a draft until Guardar.
  await leaveRestDraft(otherPc);
  await publish(probe.page, { ...original, monday: { ...original.monday, off: false, start: '09:00', end: '17:00' } });
  pc = await open(otherPc);
  await pc.page.getByTestId('stale-draft-review').locator('summary').click();
  pc.page.once('dialog', dialog => dialog.accept());
  await pc.page.getByRole('button', { name: 'Recuperar la copia local como borrador', exact: true }).click();
  await poll(async () => await pc.off.isChecked(), 'Recovered copy was not applied');
  assert.equal((await pc.draft()).changes.F01.monday.off, true);
  assert.equal((await read(pc.page)).monday.start, '09:00', 'Recovering does not publish');
  await pc.page.close({ runBeforeUnload: false });
  pc = await open(otherPc);
  assert.equal(await pc.off.isChecked(), true, 'A recovered copy is not set aside again');
  assert.equal(await pc.page.getByTestId('stale-draft-review').count(), 0);
  pass('Recuperar la copia local la vuelve borrador, no publica nada y no vuelve a apartarse al recargar');

  await publish(pc.page, original);
  await pc.page.close({ runBeforeUnload: false });

  // 4. After Guardar, the same session keeps editing the saved person without
  // reloading, even though the server returns the week in its own format.
  const laptop = await browser.newContext({ viewport: { width: 1600, height: 1000 }, timezoneId: 'America/Lima' });
  const editor = await open(laptop);
  const page = editor.page, map = page.getByRole('region', { name: 'Matriz de cobertura por posición y horario', exact: true });
  await page.getByTestId('focus-staff-panel').getByLabel('Buscar colaborador', { exact: true }).fill('Hugo');
  await page.locator('[data-focus-person-id="P12"]').dragTo(map.locator('td[data-position="VESTIDO"][data-missing="true"][data-range-hour="21"]').first());
  await poll(async () => (await editor.draft())?.changes.P12?.monday?.start, 'Placement was not drafted');
  await page.getByRole('button', { name: /^Guardar$/ }).first().click();
  await poll(async () => (await read(page).then(() => page.request.get(`${base}/qa-document?path=${encodeURIComponent('schedules/P12_2026-10-12_to_2026-10-18')}`)).then(response => response.json())).data?.monday?.notes === '', 'Save did not reach the server');
  await page.getByText('Sin cambios pendientes', { exact: true }).first().waitFor();
  const savedStart = (await (await page.request.get(`${base}/qa-document?path=${encodeURIComponent('schedules/P12_2026-10-12_to_2026-10-18')}`)).json()).data.monday.start;
  await page.getByRole('button', { name: 'Mover colaborador', exact: true }).click();
  await map.locator('td[data-occupant-id="P12"]').nth(2).click();
  const status = page.getByTestId('heatmap-move-status');
  await status.waitFor();
  await page.getByRole('button', { name: 'Ajustar movimiento', exact: true }).click();
  const adjust = page.getByRole('dialog', { name: /Ajustar movimiento/ });
  // Change the area (keeps hours and break) to the first other compatible one.
  const destination = await adjust.getByLabel('Puesto destino del movimiento').locator('option:not([disabled])').evaluateAll(options => options.map(option => option.value).find(value => value !== 'VESTIDO'));
  assert.ok(destination, 'Hugo needs a second compatible area in the fixture');
  await adjust.getByLabel('Puesto destino del movimiento').selectOption(destination);
  await poll(async () => !(await adjust.getByRole('button', { name: 'Aplicar al borrador', exact: true }).isDisabled()), `Move preview stayed blocked after saving: ${await status.textContent()}`);
  assert.doesNotMatch(await status.textContent(), /cambió/);
  await adjust.getByRole('button', { name: 'Aplicar al borrador', exact: true }).click();
  await poll(async () => (await editor.draft())?.changes.P12?.monday?.position === destination, 'Move was not applied after saving');
  assert.equal((await editor.draft()).changes.P12.monday.start, savedStart, 'Hours stay the same');
  pass('Después de Guardar se puede mover al colaborador recién guardado sin recargar la página');
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
} finally {
  await browser?.close();
  server.kill();
}
