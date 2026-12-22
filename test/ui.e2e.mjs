// End-to-end checks of the real page with real pointer input. Needs Playwright with Chromium.
// node test/ui.e2e.mjs [desktop|water|seal|tank|presets|photo|phone|body|layers|blend|cook|single] [--shots dir]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..'), args = process.argv.slice(2), at = args.indexOf('--shots'), shots = at >= 0 ? args.splice(at, 2)[1] : null;
const types = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.webp': 'image/webp', '.bin': 'application/octet-stream' };
const srv = createServer((q, r) => { const p = new URL(q.url, 'http://x').pathname; try { const d = readFileSync(join(root, p === '/' ? 'index.html' : p)); r.writeHead(200, { 'content-type': types[extname(p)] || 'text/html' }); r.end(d); } catch { r.writeHead(p === '/favicon.ico' ? 204 : 404); r.end(); } }).listen(0);
await new Promise((r) => srv.once('listening', r));
const url = `http://localhost:${srv.address().port}/`;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

async function open(options, to = url) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 640 }, ...options }), p = await ctx.newPage(); p.errors = [];
  // software rendering is slow: start from saved settings that are cheap to draw
  await ctx.addInitScript((s) => { try { if (!localStorage.getItem('cloth-simulator:state')) localStorage.setItem('cloth-simulator:state', s); } catch { /* no storage */ } }, JSON.stringify({ scene: 'veil', quality: 'low', renderScale: 0.35, reflections: false, bloom: 0, res: 64, autoScale: false, tool: 'knife' }));
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/ReadPixels|GPU stall|swiftshader|software WebGL/i.test(m.text())) p.errors.push(m.text().slice(0, 500)); });
  p.on('pageerror', (e) => p.errors.push(String(e.stack || e).slice(0, 800)));
  await p.goto(to); await p.waitForSelector('#loading.done', { state: 'attached', timeout: 45000 });
  return p;
}
const shot = (p, n) => shots && p.screenshot({ path: join(shots, `e2e-${n}.png`) });
const stat = async (p, re) => +(((await p.textContent('#stats')).match(re) || [])[1] || '0').replace(/,/g, '');
const pieces = (p) => stat(p, /([\d,]+) piece/), points = (p) => stat(p, /([\d,]+) point/);
const until = async (f, what, ms = 25000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return; await new Promise((r) => setTimeout(r, 150)); } assert.fail(`timed out: ${what}`); };
const drag = async (p, pts, o = {}) => { await p.mouse.move(...pts[0]); await p.mouse.down(o); for (const q of pts.slice(1)) await p.mouse.move(...q, { steps: 8 }); await p.mouse.up(o); };
const clean = (p) => assert.deepEqual(p.errors, [], 'console errors');
const scene = async (p, name) => { await p.click('#tab-scene'); await p.click(`.card:has-text("${name}")`); await until(async () => (await p.textContent('#subtitle')).startsWith(name), name); await p.waitForTimeout(1200); };

// Drawing in software takes most of the time. While nothing has to be seen, only the solver runs.
const fast = (p, on) => p.evaluate((v) => { const R = globalThis.CLOTH_RENDERER; R.draws ||= R.render; R.render = v ? () => {} : R.draws; }, on);
// Where a point of the scene is on screen, and the same for a height above the foot of a vessel.
const spot = (p, v) => p.evaluate((q) => { const c = globalThis.CLOTH_CAMERA.project(q), r = document.querySelector('#stage').getBoundingClientRect(); return [r.left + ((c[0] + 1) / 2) * r.width, r.top + ((1 - c[1]) / 2) * r.height]; }, v);
const where = async (p, i, up) => spot(p, await p.evaluate(([k, y]) => { const v = globalThis.CLOTH_TABLE().filter((c) => c.vessel)[k]; return [v.at[0], v.at[1] + y, v.at[2]]; }, [i, up]));

const suites = {
  async desktop() {
    const p = await open(); await shot(p, 'first');
    await scene(p, 'Cutting frame');
    await until(async () => (await pieces(p)) === 1, 'one piece'); const n0 = await points(p);
    await p.keyboard.press('c'); await drag(p, [[180, 300], [330, 280], [480, 310]]);
    await until(async () => (await points(p)) > n0, 'freehand cut adds points'); await p.waitForTimeout(1500); await shot(p, 'cut');
    await p.keyboard.press('Control+z'); await until(async () => (await points(p)) === n0, 'undo restores the mesh');
    await p.keyboard.press('h'); await p.mouse.click(330, 300); await until(async () => (await pieces(p)) === 2, 'punch cuts a piece out');
    await p.keyboard.press('x'); await drag(p, [[180, 420], [480, 430]]); await until(async () => (await points(p)) > n0 + 60, 'straight cut');
    await p.keyboard.press('t'); await p.mouse.click(330, 200); await p.waitForTimeout(900); await shot(p, 'punch');
    // a stroke that misses the cloth leaves nothing to undo
    const undo = p.locator('#transport [aria-label="Undo"]'); await undo.click(); await undo.click(); await until(() => undo.isDisabled(), 'undo is used up');
    await p.keyboard.press('c'); await drag(p, [[20, 600], [60, 610]]); await p.waitForTimeout(1200); assert.ok(await undo.isDisabled(), 'a missed cut is not undoable');
    // pause holds the cloth still, but cuts still apply
    await p.keyboard.press(' '); await p.waitForTimeout(500); const n1 = await points(p); await drag(p, [[200, 250], [450, 260]]); await until(async () => (await points(p)) > n1, 'cutting while paused'); await p.keyboard.press(' ');
    await p.keyboard.press('g'); await drag(p, [[330, 330], [400, 380]]); await p.keyboard.press('p'); await p.mouse.click(300, 320); await p.keyboard.press('b'); await p.mouse.move(330, 300); await p.mouse.down(); await p.waitForTimeout(500); await p.mouse.up();
    await drag(p, [[500, 100], [420, 140]], { button: 'right' });
    clean(p);
  },
  async water() {
    const p = await open(), drops = () => stat(p, /([\d,]+) drop/), box = (q) => p.locator(q).boundingBox();
    // pouring over a cloth scene, then draining it
    await scene(p, 'Sphere drape'); assert.equal(await drops(), 0); await p.keyboard.press('w');
    const [a, b] = [await box('#tools'), await box('#toolopts')]; assert.ok(a.y + a.height <= b.y || a.x + a.width <= b.x, 'the tool options do not cover the tools');
    await p.mouse.move(330, 260); await p.mouse.down(); await until(async () => (await drops()) > 5, 'water is poured'); await p.mouse.move(350, 270, { steps: 4 }); await shot(p, 'pour'); await p.mouse.up();
    await p.locator('#toolopts').getByRole('button', { name: 'Drain' }).click(); await until(async () => (await drops()) === 0, 'drained');
    // water without any cloth
    await scene(p, 'Dam break'); await until(async () => (await drops()) > 1000, 'a tank of water'); assert.equal(await points(p), 0); await shot(p, 'dam-break');
    // a cloth wall: cut it open, change the liquid while it runs
    await scene(p, 'Cloth dam'); const n0 = await points(p); await p.keyboard.press('x'); await drag(p, [[250, 260], [300, 380]]); await until(async () => (await points(p)) > n0, 'the dam is cut');
    await p.click('#tab-water'); await p.locator('#page-water').getByRole('button', { name: 'Red wine', exact: true }).click(); await until(async () => (await p.textContent('#subtitle')).includes('red wine'), 'liquid changes'); assert.equal(await p.locator('#page-water').getByLabel('Colour', { exact: true }).inputValue(), '#6a0c18');
    const v = p.locator('#page-water').getByLabel('Thickness value'); await v.fill('80'); await v.press('Enter'); assert.equal(await v.inputValue(), '80.0'); await p.waitForTimeout(1500); await shot(p, 'wine');
    await p.waitForTimeout(500); await p.reload(); await p.waitForSelector('#loading.done', { state: 'attached', timeout: 45000 }); assert.ok((await p.textContent('#subtitle')).includes('red wine'), 'the liquid survives a reload'); clean(p);
  },
  async seal() {
    const p = await open(), undo = p.locator('#transport [aria-label="Undo"]'), hint = (t) => until(async () => (await p.textContent('#hint')).includes(t), `the hint says "${t}"`);
    await scene(p, 'Cutting frame'); const n0 = await points(p), path = [[200, 300], [330, 285], [460, 310]];
    await p.keyboard.press('c'); assert.equal(await p.locator('#toolopts select:visible').inputValue(), 'Every layer'); await drag(p, path); await until(async () => (await points(p)) > n0, 'the cut adds points'); await p.waitForTimeout(700); const n1 = await points(p);
    // brush over the cut: it closes, and undo opens it again
    await p.keyboard.press('e'); await p.mouse.move(330, 340); await p.waitForTimeout(500); await shot(p, 'seal-open'); await drag(p, path); await until(async () => (await points(p)) < n1 - 10, 'the brush closes the cut'); await p.waitForTimeout(500); await shot(p, 'seal-closed');
    await undo.click(); await until(async () => (await points(p)) === n1, 'undo opens the cut again');
    // a loose piece comes back with the button; then nothing is left to do
    await p.keyboard.press('h'); await p.mouse.click(330, 420); await until(async () => (await pieces(p)) === 2, 'a piece is punched out'); await p.waitForTimeout(500);
    const all = p.locator('#toolopts').getByRole('button', { name: 'Seal every cut' }); await p.keyboard.press('e'); await all.click(); await until(async () => (await pieces(p)) === 1, 'the piece is back', 40000); await p.waitForTimeout(1500);
    await all.click(); await hint('no open cut'); await drag(p, [[20, 600], [60, 610]]); await hint('under the brush');
    // the tools leave the numbers in the corner readable
    const [a, b] = [await p.locator('#stats').boundingBox(), await p.locator('#tools').boundingBox()]; assert.ok(a.y + a.height <= b.y, `the toolbar starts at ${b.y}, the stats end at ${a.y + a.height}`); clean(p);
  },
  async tank() {
    const p = await open();
    // the tank: cut the near wall only, seal it against the pressure
    await scene(p, 'Water tank'); assert.equal(await p.evaluate(() => document.querySelector('#stage').dataset.tool), 'knife'); assert.equal(await p.locator('#toolopts select:visible').inputValue(), 'Front layer');
    const t0 = await points(p); await drag(p, [[300, 330], [390, 350]]); await until(async () => (await points(p)) > t0, 'the tank is cut'); await p.waitForTimeout(2500); const t1 = await points(p); await p.keyboard.press('e'); await p.waitForTimeout(300); await shot(p, 'tank-open');
    await p.locator('#toolopts').getByRole('button', { name: 'Seal every cut' }).click(); await until(async () => (await points(p)) < t1, 'the tank is sealed', 40000); await shot(p, 'tank-sealed'); clean(p);
  },
  async presets() {
    const p = await open();
    // every preset picture shows its own part of the picture strip
    for (const [q, ratio] of [['.swatch .weave:not(.food)', 1], ['.swatch .weave.food', 1], ['.card .thumb:not(.env)', 2 / 3], ['.card .thumb.env', 2 / 3]]) {
      const [n, tall, at] = await p.evaluate(async (s) => { const e = [...document.querySelectorAll(s)], im = new Image(); im.src = getComputedStyle(e[0]).backgroundImage.slice(5, -2); await im.decode(); return [e.length, im.naturalHeight / im.naturalWidth, e.map((x) => parseFloat(getComputedStyle(x).backgroundPositionY)).sort((a, b) => a - b)]; }, q);
      assert.ok(Math.abs(tall / ratio - n) < 0.01, `${q}: the strip holds ${tall / ratio} pictures for ${n} presets`); at.forEach((v, i) => assert.ok(Math.abs(v - (i * 100) / (n - 1)) < 0.01, `${q}: picture ${i} of ${n} sits at ${v}%`));
    }
    await p.click('#tab-fabric'); await p.click('.swatch:has-text("Denim")'); await until(async () => (await p.textContent('#subtitle')).includes('denim'), 'fabric changes'); await p.click('.chip:has-text("Tartan")'); await p.waitForTimeout(600); await shot(p, 'fabric');
    await p.click('#tab-physics'); const w = p.locator('#page-physics').getByLabel('Weight', { exact: true }); const v0 = await w.inputValue(); await w.fill('900'); assert.notEqual(v0, await w.inputValue());
    assert.ok(await p.locator('.row.changed').count(), 'a changed slider is marked'); await p.getByRole('button', { name: 'Reset Weight' }).click(); assert.equal(await w.inputValue(), v0, 'reset returns to the preset');
    const val = p.locator('#page-physics').getByLabel('Weight value'); await val.fill('300'); await val.press('Enter'); assert.equal(await val.inputValue(), '300'); await shot(p, 'physics');
    await p.click('#tab-world'); await p.click('.chip:has-text("Gale")'); await p.locator('.pad').first().click({ position: { x: 80, y: 40 } }); await p.waitForTimeout(500); await shot(p, 'world');
    await p.click('#tab-light'); await p.click('.card:has-text("Night set")'); await p.locator('#page-light .pad').click({ position: { x: 30, y: 60 } }); await p.waitForTimeout(700); await shot(p, 'light');
    await p.click('#tab-camera'); await p.locator('#page-camera select').nth(1).selectOption({ label: 'Stretch map' }); await p.waitForTimeout(500); assert.ok(await p.isVisible('#legend')); await shot(p, 'camera');
    await p.click('#tab-scene'); await p.getByLabel('Preset name').fill('Mine'); await p.locator('#page-scene').getByRole('button', { name: 'Save', exact: true }).click(); assert.equal(await p.locator('.pname').textContent(), 'Mine');
    await p.waitForTimeout(700); await p.reload(); await p.waitForSelector('#loading.done', { state: 'attached', timeout: 45000 }); assert.ok((await p.textContent('#subtitle')).includes('denim'), 'settings survive a reload'); assert.equal(await p.locator('.pname').count(), 1);
    await p.click('text=Load a code'); await p.fill('#codetext', 'nonsense'); await p.click('#codeload'); assert.ok((await p.textContent('#codeerror')).length > 5); await p.keyboard.press('Escape');
    await p.keyboard.press('n'); await p.waitForTimeout(800); await p.keyboard.press('u'); await p.waitForTimeout(500); await shot(p, 'random');
    clean(p);
  },
  async photo() {
    const p = await open({ viewport: { width: 620, height: 460 } }); await p.waitForTimeout(2500);
    await p.keyboard.press('f'); await until(async () => parseInt(await p.textContent('#phototext')) >= 8, 'photo samples accumulate'); await shot(p, 'photo');
    const [d] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), p.click('#photosave')]); const f = readFileSync(await d.path()); assert.ok(f.length > 60000 && f[1] === 0x50, `a real PNG is saved, ${f.length} bytes`);
    await p.click('#photodone'); assert.ok(await p.isVisible('#tools')); clean(p);
  },
  async phone() {
    // eleven tools and the longest options fit beside each other, lying down too
    { const q = await open({ ...devices['iPhone 13 landscape'] }), box = (n) => q.locator(n).boundingBox(); await q.locator('[data-tool="pour"]').tap(); await q.waitForTimeout(400); const [t, o, d] = [await box('#tools'), await box('#toolopts'), await box('#transport')], apart = (a, b) => a.x + a.width <= b.x || a.y + a.height <= b.y; assert.ok(apart(t, o) && apart(t, d), 'the tools are not covered'); assert.ok(t.y + t.height <= 342, 'all tools are on screen'); await shot(q, 'phone-wide'); clean(q); await q.context().close(); }
    const p = await open({ ...devices['iPhone 13'] }); await p.waitForTimeout(1500);
    const [fits, room] = await p.locator('#toolopts select:visible').evaluate((s) => { const c = document.createElement('canvas').getContext('2d'); c.font = getComputedStyle(s).font; const k = getComputedStyle(s); return [c.measureText(s.selectedOptions[0].text).width, s.clientWidth - parseFloat(k.paddingLeft) - parseFloat(k.paddingRight)]; }); assert.ok(fits <= room + 1, `the choice needs ${fits} px and has ${room}`); await shot(p, 'phone');
    const bad = await p.evaluate(() => [...document.querySelectorAll('#transport button, #tools button')].filter((b) => b.offsetParent && (b.getBoundingClientRect().right > innerWidth + 1 || b.getBoundingClientRect().left < 0)).map((b) => b.ariaLabel)); assert.deepEqual(bad, [], 'controls off screen');
    const n0 = await points(p), cdp = await p.context().newCDPSession(p), t = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    void n0; await t('touchStart', 120, 330); for (let i = 1; i <= 16; i++) await t('touchMove', 120 + i * 11, 330 + i); await t('touchEnd'); await until(async () => !(await p.locator('#transport [aria-label="Undo"]').isDisabled()), 'touch cut'); await p.waitForTimeout(800); await shot(p, 'phone-cut');
    await p.click('#transport [aria-label="Settings"]'); await p.click('#tab-fabric'); await p.waitForTimeout(500); await shot(p, 'phone-panel'); clean(p);
  },
  async body() {
    const p = await open({ viewport: { width: 1200, height: 700 } }), vital = async (n) => (await p.locator(`.vital[data-short="${n}"] b`).textContent()).trim(), page = p.locator('#page-body');
    await scene(p, 'Living person'); assert.ok(await p.isVisible('#monitor')); await until(async () => +(await vital('Heart')) > 50, 'the pulse is shown'); assert.match(await vital('Pressure'), /^\d{2,3}\/\d{2,3}$/); assert.equal(await p.locator('[data-tool="knife"]:visible').count(), 0, 'no scissors without cloth');
    // hold a limb, push, pinch
    for (const k of ['g', 'j', 'k']) { await p.keyboard.press(k); await p.mouse.move(430, 290); await p.mouse.down(); await p.mouse.move(450, 280, { steps: 4 }); await p.waitForTimeout(700); await p.mouse.up(); } await shot(p, 'body-touch');
    // a name for the part under the pointer
    await p.keyboard.press('l'); await p.mouse.click(430, 290); await until(() => p.isVisible('#part'), 'the part is named'); assert.ok((await p.textContent('#part')).length > 20);
    // the Body tab: a fright, a meal, a held breath, another climate
    await p.click('#tab-body'); await page.getByRole('button', { name: 'Startle' }).click(); await until(async () => +(await vital('Heart')) > 82, 'a fright speeds the heart', 40000); await page.getByRole('button', { name: 'Hold breath' }).click(); await until(async () => (await page.getByRole('button', { name: /breath/i }).textContent()) !== 'Hold breath', 'the button shows the held breath');
    await page.locator('.chip', { hasText: 'High mountain' }).first().click(); await p.waitForTimeout(400); await p.click('#monitor >> text=All values'); assert.ok(await p.isVisible('#monitor >> text=Blood pumped')); await shot(p, 'body-tab');
    // settings live through a reload, and other scenes hide the person again
    await p.waitForTimeout(700); await p.reload(); await p.waitForSelector('#loading.done', { state: 'attached', timeout: 45000 }); assert.ok((await p.textContent('#subtitle')).startsWith('Living person')); await scene(p, 'Cutting frame'); assert.ok(!(await p.isVisible('#monitor'))); assert.ok((await points(p)) > 100); clean(p);
  },
  async layers() {
    const p = await open({ viewport: { width: 1200, height: 700 } }), peel = async () => p.evaluate(() => JSON.parse(localStorage.getItem('cloth-simulator:state')).peel);
    await scene(p, 'Anatomy explorer'); await until(async () => (await peel()) === 1, 'the muscles show'); await p.keyboard.press('o'); await until(async () => (await peel()) === 2, 'O goes to the next layer'); await shot(p, 'layers');
    await scene(p, 'Body scan'); await p.waitForTimeout(800); let n = ''; for (let y = 276; y > 220 && !/Heart/.test(n); y -= 9) { await p.mouse.click(430, y); await until(() => p.isVisible('#part'), 'a part of the slice is named'); await p.waitForTimeout(250); n = await p.textContent('#part'); } assert.match(n, /Heart/, 'the blood in the heart counts as the heart'); const cut = p.locator('#toolopts').getByLabel('Slice position', { exact: true }); assert.ok(await cut.isVisible()); await cut.fill('350'); await p.waitForTimeout(600); assert.ok(!(await p.isVisible('#part')), 'the label goes with the old slice'); assert.ok(n.length > 10); await shot(p, 'slice');
    await scene(p, 'X-ray run'); await p.waitForTimeout(600); await shot(p, 'xray'); await scene(p, 'Asleep under a blanket'); await until(async () => (await p.textContent('.vital[data-short="Brain"] b')) === 'asleep', 'asleep'); assert.ok((await points(p)) > 1000); clean(p);
  },
  // The kitchen: food and drink into the blender, blended, and into a glass; then the drinks bar.
  async blend() {
    const p = await open({ viewport: { width: 1200, height: 700 } }), food = () => stat(p, /([\d,]+) pieces? of food/), full = async (n) => { const t = await p.locator('.kves', { hasText: n }).first().locator('.kv').textContent(); return t === 'empty' ? 0 : parseInt(t, 10); }, btn = (n) => p.locator('#kitchen').getByRole('button', { name: n, exact: true });
    await scene(p, 'Empty blender'); assert.ok(await p.isVisible('#kitchen')); assert.equal(await p.locator('#tools button:visible').count(), 7, 'no scissors in a kitchen without cloth'); assert.ok(!(await p.isVisible('#tab-body')));
    await p.click('#tab-food'); await fast(p, true); await p.click('.swatch:has-text("Strawberry")'); await p.click('.swatch:has-text("Peeled banana")'); await until(async () => (await food()) >= 2, 'the food drops into the jar');
    await p.click('.chip:has-text("Drinks and sauces")'); await p.click('.chip:has-text("Milk and cream")'); await p.locator('#page-food').getByLabel('Amount value').fill('260'); await p.locator('#page-food').getByLabel('Amount value').press('Enter'); await p.getByRole('button', { name: 'Milk', exact: true }).click();
    await until(async () => (await full('Blender')) >= 230, 'the milk is measured out'); await fast(p, false); await p.waitForTimeout(900); await shot(p, 'blend-0'); await fast(p, true);
    await btn('Blend').click(); await until(async () => (await food()) === 0, 'the blender grinds everything', 60000); assert.match(await p.textContent('.kname'), /banana.*strawberry|strawberry.*banana/i); await btn('Stop').click(); await p.waitForTimeout(1500);
    await btn('Pour into a glass').click(); await until(async () => (await full('Glass')) > 60, 'the drink runs into the glass', 40000); await fast(p, false); await p.waitForTimeout(900); await shot(p, 'blend-1'); await fast(p, true);
    // a glass can be carried and tipped, food can be dropped where one clicks, and liquids are poured with the pointer
    await scene(p, 'Pour and mix'); await until(async () => (await full('Tall glass')) > 100, 'cola'); await p.keyboard.press('w'); await p.locator('#toolopts select:visible').first().selectOption({ label: 'Mint syrup' }); const tum = await where(p, 1, 0.05); const t0 = await full('Tumbler'); await p.mouse.move(...tum); await p.mouse.down(); await until(async () => (await full('Tumbler')) > t0 + 10, 'the pour tool fills the glass under the pointer'); await p.mouse.up();
    await p.keyboard.press('g'); const cola = await full('Tall glass'), tall = await where(p, 0, 0.03); await p.mouse.move(...tall); await p.mouse.down(); await p.mouse.move(tall[0], tall[1] - 90, { steps: 6 }); for (let i = 0; i < 9; i++) { await p.mouse.wheel(0, 120); await p.waitForTimeout(60); } await until(async () => (await full('Tall glass')) < cola * 0.6, 'a tipped glass runs out'); await p.mouse.up();
    await p.keyboard.press('a'); const n = await food(); await p.mouse.click(...(await where(p, 4, 0.1))); await until(async () => (await food()) > n, 'food lands in the glass'); clean(p);
  },
  async cook() {
    const p = await open({ viewport: { width: 1200, height: 700 } }), food = () => stat(p, /([\d,]+) pieces? of food/), btn = (n) => p.locator('#kitchen').getByRole('button', { name: n, exact: true }), cell = async (n) => (await p.locator('.kcells div:visible', { hasText: n }).locator('b').textContent()).trim();
    await scene(p, 'Chopping board'); await fast(p, true); await until(async () => (await food()) === 8, 'eight vegetables'); assert.equal(await p.evaluate(() => document.querySelector('#stage').dataset.tool), 'slice');
    await p.locator('#toolopts').getByLabel('Cuts', { exact: true }).fill('364'); const [a, b] = [await spot(p, [0.04, 0.05, -0.02]), await spot(p, [0.05, 0.05, 0.05])]; await drag(p, [a, b]); await until(async () => (await food()) >= 12, 'five cuts make slices'); await fast(p, false); await p.waitForTimeout(900); await shot(p, 'cook-slice'); await fast(p, true); await p.waitForTimeout(500);
    const undo = p.locator('#transport [aria-label="Undo"]'); await undo.click(); await until(async () => (await food()) === 8, 'undo puts the vegetables together again');
    await scene(p, 'Watermelon and mallet'); await until(async () => (await food()) === 8, 'melon and friends'); await p.locator('#toolopts').getByRole('slider', { name: 'Speed', exact: true }).fill('800'); await p.mouse.click(...(await spot(p, [0, 0.13, 0.04]))); await until(async () => (await food()) >= 10, 'the melon bursts'); await fast(p, false); await p.waitForTimeout(900); await shot(p, 'cook-smash'); await fast(p, true);
    // a cake: mix, bake, take it out, ice it
    await scene(p, 'Bake a cake'); await p.click('#tab-food'); await p.click('.chip:has-text("Chocolate cake")'); await p.locator('#page-food').getByLabel('Minutes pass at', { exact: true }).fill('1000'); await p.waitForTimeout(600); await btn('Bake').click(); await until(async () => parseInt(await cell('in the middle'), 10) > 70, 'the middle heats up', 40000); await fast(p, false); await p.waitForTimeout(900); await shot(p, 'cook-bake'); await fast(p, true);
    await until(async () => await btn('Turn out').isVisible(), 'the oven is done', 60000); assert.ok(parseInt(await cell('tall'), 10) > 35, 'it has risen'); await btn('Turn out').click(); await until(async () => !(await btn('Turn out').isVisible()), 'onto the plate'); await p.waitForTimeout(3000); await btn('Vanilla').click(); await until(async () => (await btn('Vanilla').getAttribute('aria-pressed')) === 'true', 'icing'); await fast(p, false); await p.waitForTimeout(900); await shot(p, 'cook-cake'); await fast(p, true);
    // spaghetti: wind it up and lift it
    await scene(p, 'Twirl spaghetti'); await p.waitForTimeout(800); await p.mouse.move(...(await spot(p, [0, 0.03, 0]))); await p.mouse.down(); await until(async () => await btn('Lift the fork').isVisible(), 'the fork turns'); await p.waitForTimeout(5000); await p.mouse.up(); await until(async () => await btn('Wind up').isVisible(), 'and lifts'); await p.waitForTimeout(3500); await fast(p, false); await p.waitForTimeout(900); await shot(p, 'cook-fork');
    // food in a cloth scene
    await scene(p, 'Trampoline'); assert.ok(!(await p.isVisible('#kitchen'))); await p.click('#tab-food'); await p.click('.swatch:has-text("Orange")'); await until(async () => (await food()) === 1, 'an orange in the hammock'); clean(p);
  },
  async single() {      // the one-file build, opened straight from disk
    const p = await open({}, `file://${join(root, 'dist/cloth-simulator.html')}`); await scene(p, 'Cutting frame'); const n0 = await points(p);
    await p.keyboard.press('x'); await drag(p, [[180, 300], [480, 310]]); await until(async () => (await points(p)) > n0, 'cut in the single file'); assert.ok(await p.evaluate(() => getComputedStyle(document.querySelector('.thumb')).backgroundImage.startsWith('url("data:'))); await scene(p, 'Living person'); assert.ok(await p.isVisible('#monitor'), 'the body model is inside the file');
    await scene(p, 'Berry smoothie'); await until(async () => (await stat(p, /([\d,]+) pieces? of food/)) > 0, 'the kitchen is inside the file'); assert.ok(await p.evaluate(() => getComputedStyle(document.querySelector('.weave.food')).backgroundImage.startsWith('url("data:'))); clean(p);
  },
};
let failed = 0;
await Promise.all(Object.entries(suites).filter(([k]) => !args.length || args.includes(k)).map(async ([k, f]) => { const t = Date.now(); try { await f(); console.log(`ok   ${k} (${((Date.now() - t) / 1000).toFixed(1)} s)`); } catch (e) { failed++; console.log(`FAIL ${k}\n${e.stack}`); } }));
await browser.close(); srv.close(); process.exit(failed ? 1 : 0);
