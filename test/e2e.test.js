// End-to-end tests against the mock room (test/mock). The extension files are
// injected the way the browser would: stylesheet, then the content scripts in
// manifest order, once the page has loaded.
//
//   npm run test:e2e        (needs Playwright + Chromium)
// Set ICX_SHOTS=<dir> to save screenshots.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const ROOM = 'file://' + path.join(__dirname, 'mock', 'room.html');
const SHOTS = process.env.ICX_SHOTS;

async function openRoom(page, { setup } = {}) {
    await page.goto(ROOM);
    if (setup) { await page.evaluate(setup); }
    for (const css of manifest.content_scripts.flatMap(cs => cs.css || [])) {
        await page.addStyleTag({ path: path.join(ROOT, css) });
    }
    for (const cs of manifest.content_scripts) {
        for (const js of cs.js) { await page.addScriptTag({ path: path.join(ROOT, js) }); }
    }
    // Feeds report their size, then a layout frame runs.
    await page.waitForFunction(() =>
        [...document.querySelectorAll('#cams video[id^="vid-"]')].every(v => v.videoWidth > 0));
    await page.waitForTimeout(300);
}

// Geometry of every placed cam, keyed by username.
function readLayout(page) {
    return page.evaluate(() => {
        const cams = document.getElementById('cams').getBoundingClientRect();
        const out = {};
        document.querySelectorAll('#cams > .rounded_square[data-icx-placed]').forEach(slot => {
            const r = slot.getBoundingClientRect();
            const v = slot.querySelector('video[id^="vid-"]') || { videoWidth: 4, videoHeight: 3 };
            out[slot.querySelector('.name-on-cam').textContent] = {
                x: r.left - cams.left, y: r.top - cams.top, w: r.width, h: r.height,
                ar: v.videoWidth / v.videoHeight,
                focused: slot.classList.contains('icx-focused'),
            };
        });
        out.__box = { w: cams.width, h: cams.height };
        return out;
    });
}

// Wait until two reads 250ms apart agree: joins and reflows animate.
async function settle(page) {
    let prev = JSON.stringify(await readLayout(page));
    for (let i = 0; i < 20; i++) {
        await page.waitForTimeout(250);
        const next = JSON.stringify(await readLayout(page));
        if (next === prev) { return; }
        prev = next;
    }
}

function camsOf(layout) {
    return Object.fromEntries(Object.entries(layout).filter(([k]) => k !== '__box'));
}

function assertTidy(layout) {
    const box = layout.__box;
    const cams = Object.entries(camsOf(layout));
    for (const [name, r] of cams) {
        assert.ok(r.x >= -1 && r.y >= -1 && r.x + r.w <= box.w + 1 && r.y + r.h <= box.h + 1,
            `${name} inside #cams: ${JSON.stringify(r)} in ${JSON.stringify(box)}`);
    }
    for (let i = 0; i < cams.length; i++) {
        for (let j = i + 1; j < cams.length; j++) {
            const [an, a] = cams[i];
            const [bn, b] = cams[j];
            const overlap = a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
            assert.ok(!overlap, `${an} and ${bn} overlap`);
        }
    }
}

async function camButton(page, name, act) {
    const slot = page.locator('#cams > .rounded_square', { has: page.locator('.name-on-cam', { hasText: name }) });
    await slot.hover();
    return slot.locator(`.icx-btn[data-act="${act}"]`);
}

let browser;
let page;

test.before(async () => {
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
});
test.after(async () => { await browser?.close(); });

test('lays out every cam inside the panel, at its own aspect ratio, without overlaps', async () => {
    await openRoom(page);
    const layout = await readLayout(page);
    assert.strictEqual(Object.keys(camsOf(layout)).length, 6);
    assertTidy(layout);
    for (const [name, r] of Object.entries(camsOf(layout))) {
        assert.ok(Math.abs(r.w / r.h - r.ar) / r.ar < 0.03, `${name} keeps its aspect (${r.w}x${r.h} vs ${r.ar})`);
    }
    // Cams should use the space: at least half the panel area.
    const used = Object.values(camsOf(layout)).reduce((a, r) => a + r.w * r.h, 0);
    assert.ok(used > 0.5 * layout.__box.w * layout.__box.h, `uses the panel (${Math.round(used)})`);
    if (SHOTS) { await page.screenshot({ path: path.join(SHOTS, '1-grid.png') }); }
});

test('the site rewriting slot styles does not move anything', async () => {
    const before = await readLayout(page);
    await page.evaluate(() => window.sim.siteRelayout());
    await page.waitForTimeout(1200);   // also lets the periodic rewrite run
    assert.deepStrictEqual(await readLayout(page), before);
});

test('site cam chrome is tucked away and its buttons moved to the bar', async () => {
    const vis = await page.evaluate(() => ({
        ohhai: getComputedStyle(document.getElementById('ohhai')).display,
        mute: getComputedStyle(document.getElementById('camGlobalMute')).display,
        refreshInBar: document.getElementById('camRefresh').parentElement.id,
        nativeDisable: getComputedStyle(document.querySelector('#cams .cam-button2')).display,
    }));
    assert.deepStrictEqual(vis, { ohhai: 'none', mute: 'none', refreshInBar: 'icx-bar', nativeDisable: 'none' });
});

test('the cam tally beside Hide cams counts everyone broadcasting, and says when cams are full', async () => {
    const report = n => page.evaluate(n => document.dispatchEvent(new CustomEvent('icx:broadcasters', {
        detail: JSON.stringify(Array.from({ length: n }, (_, i) => `cammer${i}`)),
    })), n);
    const read = () => page.evaluate(() => {
        const t = document.getElementById('icx-cam-tally');
        return { after: t.previousElementSibling?.id, shown: !t.hidden, text: t.textContent, full: t.classList.contains('icx-cams-full') };
    });
    await report(7);
    assert.deepStrictEqual(await read(), { after: 'camVisibility', shown: true, text: '7/15', full: false });
    await report(15);
    assert.deepStrictEqual(await read(), { after: 'camVisibility', shown: true, text: 'Cams full 15/15', full: true });
});

test('the extension\'s icons are drawn: real SVG with a size, not empty', async () => {
    await page.hover('#cams .rounded_square[data-icx-placed]');
    const icons = await page.evaluate(() =>
        [...document.querySelectorAll('.icx-tools svg, #icx-chatbar svg, #icx-people svg')].map(svg => ({
            svg: svg instanceof SVGSVGElement,
            size: svg.getBoundingClientRect().width,
            drawn: svg.querySelector('path, rect, circle') !== null,
        })));
    assert.ok(icons.length >= 6, `icons found (${icons.length})`);
    for (const i of icons) {
        assert.ok(i.svg && i.drawn, 'an SVG element with shapes in it');
    }
    assert.ok(icons.some(i => i.size > 0), 'the visible ones have a size');
});
test('chat gets the full stage height; the user list is a drawer under it', async () => {
    const r = await page.evaluate(() => {
        const box = id => document.getElementById(id).getBoundingClientRect();
        return {
            chat: box('chat_container'), bar: box('icx-bar'), toggle: box('icx-drawer-toggle'),
            footer: box('footer'), label: document.getElementById('icx-drawer-toggle').textContent,
            // The site's list stays in the drawer as people.js's source; the
            // people panel is what opens.
            siteList: getComputedStyle(document.getElementById('activeUserList')).display,
            panelVisible: getComputedStyle(document.getElementById('icx-people')).visibility,
            back: getComputedStyle(document.getElementById('back')).display,
            vh: window.innerHeight,
        };
    });
    assert.ok(r.chat.bottom <= r.toggle.top + 1, 'drawer bar directly under the chat');
    assert.ok(Math.abs(r.toggle.bottom - r.bar.bottom) < 2, 'lines up with the cam bar');
    assert.ok(r.toggle.height < 45, `only a bar tall (${r.toggle.height})`);
    assert.ok(r.toggle.bottom <= r.vh + 1, 'in the viewport');
    assert.strictEqual(r.label, '172 people');
    assert.strictEqual(r.siteList, 'none', "the site's own list is the hidden source");
    assert.strictEqual(r.panelVisible, 'hidden', 'closed by default');
    assert.ok(r.footer.top >= r.toggle.bottom, 'footer below the stage');
    assert.strictEqual(r.back, 'none', 'site backdrop hidden');
});

test('people: names under a heading per letter, mods first; the A–Z strip jumps to a letter', async () => {
    const browser = await chromium.launch();
    try {
        const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const names = ['zed', 'Bob', 'amy', '_under', 'bea', 'modmo', ...Array.from({ length: 120 }, (_, i) => `kim${i}`)];
        const setup = list => {
            const link = n => `<a class="userlink" href="javascript:void 0">${n}</a>`;
            document.getElementById('activeUserList').innerHTML =
                `${list.length} people: ${list.map(link).join(', ')}<p>1 mods: ${link('modmo')}</p>`;
        };
        await openRoom(p, { setup: `(${setup})(${JSON.stringify(names)});` });
        await p.click('#icx-drawer-toggle');
        await p.waitForTimeout(250);
        const r = await p.evaluate(() => {
            const list = document.querySelector('.icx-people-list');
            const after = head => [...head.nextElementSibling.querySelectorAll('[data-name]')].map(b => b.dataset.name);
            return {
                order: [...list.children].map(n => n.classList.contains('icx-people-letter') ? n.dataset.letter
                    : n.classList.contains('icx-people-group') ? n.textContent : null).filter(Boolean),
                b: after(list.querySelector('[data-letter="B"]')),
                on: [...document.querySelectorAll('.icx-people-jump button:not(:disabled):not([hidden])')].map(b => b.dataset.jump),
            };
        });
        assert.deepStrictEqual(r.order, ['Mods · 1', 'People · 125', '#', 'A', 'B', 'K', 'Z']);
        assert.deepStrictEqual(r.b, ['bea', 'Bob'], 'A–Z within a letter, ignoring capitals');
        assert.deepStrictEqual(r.on, ['#', 'A', 'B', 'K', 'Z'], 'only letters with someone under them');

        await p.click('.icx-people-jump [data-jump="Z"]');
        const z = await p.evaluate(() => {
            const list = document.querySelector('.icx-people-list');
            const head = list.querySelector('[data-letter="Z"]').getBoundingClientRect();
            const box = list.getBoundingClientRect();
            return { scrolled: list.scrollTop > 0, visible: head.top >= box.top - 1 && head.bottom <= box.bottom + 1 };
        });
        assert.ok(z.scrolled && z.visible, 'Z is scrolled into view');
    } finally {
        await browser.close();
    }
});

test('the drawer opens over the chat, scrolls, and closes on Esc or a click elsewhere', async () => {
    const panelVisibility = () => page.evaluate(() => getComputedStyle(document.getElementById('icx-people')).visibility);
    await page.click('#icx-drawer-toggle');
    await page.waitForTimeout(250);
    let r = await page.evaluate(() => {
        const panel = document.getElementById('icx-people');
        const list = panel.querySelector('.icx-people-list');
        return { panel: panel.getBoundingClientRect(), toggle: document.getElementById('icx-drawer-toggle').getBoundingClientRect(),
            chat: document.getElementById('chat_container').getBoundingClientRect(),
            visible: getComputedStyle(panel).visibility, scrolls: list.scrollHeight > list.clientHeight };
    });
    assert.strictEqual(r.visible, 'visible');
    assert.ok(r.panel.bottom <= r.toggle.top + 1 && r.panel.top >= r.chat.top, 'rises from the bar over the chat');
    assert.ok(r.scrolls, 'long lists scroll inside the panel');
    if (SHOTS) { await page.screenshot({ path: path.join(SHOTS, '1b-drawer.png') }); }

    // Esc closes it (from the search box, Esc clears it first; focus is on the toggle here).
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    assert.strictEqual(await panelVisibility(), 'hidden');

    await page.click('#icx-drawer-toggle');
    await page.waitForTimeout(250);
    assert.strictEqual(await panelVisibility(), 'visible');
    await page.mouse.click(200, 300);   // on the cams
    await page.waitForTimeout(250);
    assert.strictEqual(await panelVisibility(), 'hidden');
});
test('focus makes one cam the largest, pinned top-left; unfocus restores the grid', async () => {
    await (await camButton(page, 'bravo', 'focus')).click();
    await page.waitForTimeout(400);
    const layout = await readLayout(page);
    assertTidy(layout);
    const cams = camsOf(layout);
    assert.ok(cams.bravo.focused);
    assert.ok(cams.bravo.x < 12 && cams.bravo.y < 12, `top-left: ${cams.bravo.x},${cams.bravo.y}`);
    for (const [name, r] of Object.entries(cams)) {
        if (name !== 'bravo') { assert.ok(r.w * r.h < cams.bravo.w * cams.bravo.h / 1.3, `${name} smaller`); }
    }
    if (SHOTS) { await page.screenshot({ path: path.join(SHOTS, '2-focus.png') }); }

    await page.locator('#cams .rounded_square', { has: page.locator('.name-on-cam', { hasText: 'bravo' }) }).dblclick();
    await page.waitForTimeout(400);
    assert.ok(!camsOf(await readLayout(page)).bravo.focused, 'double-click unfocuses');
});

test('refresh drives the site\'s own disable → start for that cam', async () => {
    const start = await page.evaluate(() => window.sim.effects.length);
    await (await camButton(page, 'alpha_cam', 'refresh')).click();
    await page.waitForTimeout(500);
    assert.deepStrictEqual(await page.evaluate(n => window.sim.effects.slice(n), start),
        ['disable alpha_cam', 'start alpha_cam']);
    // The rebuilt cam gets its controls back.
    await page.waitForTimeout(300);
    assert.ok(await page.evaluate(() =>
        [...document.querySelectorAll('.name-on-cam')].find(s => s.textContent === 'alpha_cam')
            .closest('.rounded_square').querySelector('.icx-tools')));
});

test('a leftover duplicate tile is cleared, and refresh then works on the cam that stays', async () => {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await openRoom(p);
    // The site leaves copies behind: delta built again into an empty slot (same
    // camId, so every id doubled), and a name-only shell for echo_echo; plus a
    // name-only tile for someone with no other tile, which must stay.
    const result = await p.evaluate(async () => {
        const slotOf = name => [...document.querySelectorAll('.name-on-cam')].find(s => s.textContent === name).closest('.rounded_square');
        const empty = () => [...document.querySelectorAll('#cams > .rounded_square')].find(s => !s.children.length);
        const nameOnly = (id, name) => {
            const vc = document.createElement('div');
            vc.id = id;
            vc.className = 'videocontainer';
            const label = document.createElement('span');
            label.className = 'name-on-cam';
            label.textContent = name;
            vc.append(label);
            return vc;
        };
        const fill = node => { const slot = empty(); slot.append(node); slot.style.visibility = 'visible'; return slot; };
        const dup = fill(slotOf('delta').querySelector('.videocontainer').cloneNode(true));
        const shell = fill(nameOnly('id-0badc0ffee00', 'echo_echo'));
        fill(nameOnly('id-0000aaaa1111', 'zulu'));
        await new Promise(r => setTimeout(r, 600));
        const tiles = name => [...document.querySelectorAll('#cams .name-on-cam')].filter(s => s.textContent === name).length;
        return { delta: tiles('delta'), echo: tiles('echo_echo'), zulu: tiles('zulu'), dupCleared: !dup.children.length, shellCleared: !shell.children.length };
    });
    const start = await p.evaluate(() => window.sim.effects.length);
    await (await camButton(p, 'delta', 'refresh')).click();
    await p.waitForTimeout(500);
    const effects = await p.evaluate(n => window.sim.effects.slice(n), start);
    await p.close();
    assert.deepStrictEqual(result, { delta: 1, echo: 1, zulu: 1, dupCleared: true, shellCleared: true });
    assert.deepStrictEqual(effects, ['disable delta', 'start delta']);
});

test('the site\'s narrow-window layout can\'t strand the chat log or text box, at any width', async () => {
    const p = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await openRoom(p);
    await p.evaluate(() => {
        const txt = document.getElementById('txt');
        for (let i = 0; i < 300; i++) { const l = document.createElement('p'); l.className = 'line'; l.textContent = `someone: line ${i}`; txt.append(l); }
    });
    await p.setViewportSize({ width: 360, height: 800 });
    // What the site's aL() does under 600px wide, and never undoes.
    await p.evaluate(() => {
        const ids = ['txt', 'txtMsg', 'room_command_bar', 'activeUserList', 'footer'], steps = [400, 30, 520, 400, 0];
        let top = -12;
        ids.forEach((id, i) => { const el = document.getElementById(id); if (el) { Object.assign(el.style, { position: 'absolute', padding: '0', left: '0', top: `${top}px` }); } top += steps[i]; });
    });
    const check = () => p.evaluate(() => {
        const r = id => document.getElementById(id).getBoundingClientRect();
        const chat = r('chat_container'), log = r('txt'), input = r('txtMsg');
        return { logInside: log.top >= chat.top - 1 && log.bottom <= chat.bottom + 1, inputBelowLog: input.top >= log.bottom - 1 && input.bottom <= chat.bottom + 1 };
    });
    for (const width of [360, 1200]) {
        await p.setViewportSize({ width, height: 800 });
        await p.waitForTimeout(300);
        assert.deepStrictEqual(await check(), { logInside: true, inputBelowLog: true }, `at ${width}px`);
    }
    await p.close();
});

test('the drawer stays open through a profile popup, and closes once you whisper, type or open a PM', async () => {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    // The room's PM window exists from the start, hidden, as on the site.
    await openRoom(p, { setup: () => {
        document.getElementById('pm_container').innerHTML =
            '<div id="tabs" style="display:none"><ul role="tablist"></ul></div>' +
            '<div class="ui-dialog" style="position:fixed;left:20px;top:20px;width:200px;height:100px;background:#fff">profile</div>';
    } });
    const open = () => p.evaluate(() => document.getElementById('icx-drawer').classList.contains('icx-open'));
    const reopen = async () => { if (!await open()) { await p.click('#icx-drawer-toggle'); } };

    await reopen();
    await p.mouse.click(60, 60);   // in the profile popup
    assert.ok(await open(), 'a click in the profile popup leaves it open');

    await p.evaluate(() => document.getElementById('txtMsg').focus());   // a whisper puts you in the chat box
    assert.ok(!await open(), 'the cursor in the chat box closes it');

    await reopen();
    await p.evaluate(() => { document.getElementById('tabs').style.width = '300px'; });
    await p.waitForTimeout(50);
    assert.ok(await open(), 'the PM window changing on its own leaves it open');

    await p.evaluate(() => {
        const tabs = document.getElementById('tabs');
        tabs.querySelector('ul').insertAdjacentHTML('beforeend', '<li role="tab"><a href="#x">alice</a></li>');
        tabs.style.display = 'block';
    });
    await p.waitForTimeout(50);
    assert.ok(!await open(), 'a PM conversation opening closes it');
    await p.close();
});

// A cam's stream dying: its video track stops, so no new frames arrive.
const stallCam = (p, name) => p.evaluate(name => {
    const span = [...document.querySelectorAll('.name-on-cam')].find(s => s.textContent === name);
    span.closest('.videocontainer').querySelector('video').srcObject.getVideoTracks().forEach(t => t.stop());
}, name);
const FAST_REVIVE = () => {
    window.ICX_REVIVE_TIMES = { CHECK_MS: 200, STALL_MS: 1000, GRACE_MS: 1200, HEALTHY_MS: 60000, BACKOFF_MS: [60000, 60000] };
};

test('a cam whose stream stalls is refreshed by itself; the others are left alone', async () => {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await openRoom(p, { setup: FAST_REVIVE });
    await p.waitForTimeout(1500);
    const start = await p.evaluate(() => window.sim.effects.length);
    await stallCam(p, 'charlie99');
    await p.waitForTimeout(2500);
    const effects = await p.evaluate(n => window.sim.effects.slice(n), start);
    await p.close();
    assert.deepStrictEqual(effects, ['disable charlie99', 'start charlie99']);
});

test('a cam that never delivers a frame, or only black ones, is refreshed too', async () => {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await openRoom(p, { setup: FAST_REVIVE });
    await p.waitForTimeout(1500);
    const start = await p.evaluate(() => window.sim.effects.length);
    await p.evaluate(() => {
        const video = name => [...document.querySelectorAll('.name-on-cam')].find(s => s.textContent === name)
            .closest('.videocontainer').querySelector('video');
        // delta: a new <video> that never gets a frame (as a cam that connects and shows nothing).
        const old = video('delta');
        const fresh = document.createElement('video');
        fresh.id = old.id;
        fresh.autoplay = fresh.muted = true;
        fresh.srcObject = new MediaStream();
        old.replaceWith(fresh);
        // echo_echo: frames keep coming, every one black.
        const c = document.createElement('canvas');
        c.width = 320; c.height = 240;
        const g = c.getContext('2d');
        setInterval(() => { g.fillStyle = '#000'; g.fillRect(0, 0, 320, 240); }, 100);
        video('echo_echo').srcObject = c.captureStream(10);
    });
    await p.waitForTimeout(3500);
    const effects = await p.evaluate(n => window.sim.effects.slice(n), start);
    await p.close();
    assert.deepStrictEqual([...effects].sort(), ['disable delta', 'disable echo_echo', 'start delta', 'start echo_echo']);
});

test('with auto-refresh switched off, a stalled cam is left as it is', async () => {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await openRoom(p, { setup: FAST_REVIVE });
    await p.evaluate(() => globalThis.ICX.revive.set(false));
    await p.waitForTimeout(1500);
    const start = await p.evaluate(() => window.sim.effects.length);
    await stallCam(p, 'charlie99');
    await p.waitForTimeout(2500);
    const effects = await p.evaluate(n => window.sim.effects.slice(n), start);
    await p.close();
    assert.deepStrictEqual(effects, []);
});

test('hide removes a cam, stops its stream, and lists it; show brings it back', async () => {
    const start = await page.evaluate(() => window.sim.effects.length);
    await (await camButton(page, 'delta', 'hide')).click();
    await page.waitForTimeout(300);
    let layout = await readLayout(page);
    assert.ok(!('delta' in layout), 'delta not placed');
    assert.strictEqual(Object.keys(camsOf(layout)).length, 5);
    assertTidy(layout);
    assert.deepStrictEqual(await page.evaluate(n => window.sim.effects.slice(n), start), ['disable delta']);
    assert.strictEqual(await page.textContent('#icx-hidden-btn'), 'Hidden · 1');

    await page.click('#icx-hidden-btn');
    if (SHOTS) { await page.screenshot({ path: path.join(SHOTS, '3-hidden-menu.png') }); }
    await page.click('#icx-hidden-menu [data-show="delta"]');
    await page.waitForTimeout(300);
    layout = await readLayout(page);
    assert.ok('delta' in layout, 'delta back');
    assert.deepStrictEqual(await page.evaluate(n => window.sim.effects.slice(n), start), ['disable delta', 'start delta']);
    assert.strictEqual(await page.textContent('#icx-hidden-btn'), 'Hidden · 0');
});

test('on-cam list: a nick change on cam follows the cam, through a second change and a fresh cam list', async () => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    // The site's cam-list calls (bn full list, bh/cC cam up, cD cam down,
    // cy nick change) do nothing in the mock: page.js reads their arguments.
    await openRoom(p, { setup: () => {
        window.__onCam = null;
        document.addEventListener('icx:broadcasters', e => { window.__onCam = JSON.parse(e.detail); });
    } });
    await p.waitForFunction(() => window.bn.__icx && window.cy.__icx);
    const onCam = () => p.evaluate(() => window.__onCam);
    const jeff = 'aaa111-live-host-jeff', kim = 'bbb222-live-host-kim';

    await p.evaluate(([a, b]) => { window.bn(`${a}|${b}|`); window.bh(a); window.bh(b); }, [jeff, kim]);
    assert.deepStrictEqual(await onCam(), ['jeff', 'kim']);

    await p.evaluate(a => window.cy(['jeff', 'bob', a]), jeff);
    assert.deepStrictEqual(await onCam(), ['bob', 'kim'], 'renamed');
    await p.evaluate(a => window.cy(['bob', 'carl', a]), jeff);
    assert.deepStrictEqual(await onCam(), ['carl', 'kim'], 'renamed again (the entry still says jeff)');

    // The server's next full list still names jeff in the entry.
    await p.evaluate(([a, b]) => { window.bn(`${a}|${b}|`); window.bh(a); window.bh(b); }, [jeff, kim]);
    assert.deepStrictEqual(await onCam(), ['carl', 'kim'], 'kept through a fresh list');

    await p.evaluate(() => window.cD('aaa111'));
    assert.deepStrictEqual(await onCam(), ['kim'], 'cam down');
    await p.close();
});

test('a hidden cam stays hidden through a nick change, whatever the capitals', async () => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await openRoom(p);
    await (await camButton(p, 'delta', 'hide')).click();
    await p.waitForTimeout(300);
    // The server sends names as typed; hides are kept lowercased.
    await p.evaluate(() => document.dispatchEvent(new CustomEvent('icx:nick', { detail: JSON.stringify({ from: 'Delta', to: 'NewDelta' }) })));
    await p.waitForTimeout(100);
    const hidden = await p.evaluate(() => JSON.parse(sessionStorage.getItem('icx_hiddenNicks') || '[]'));
    await p.close();
    assert.ok(hidden.includes('newdelta'), `the hide moved to the new nick: ${hidden}`);
});

test('a disabled cam starts as itself after the cam list shifts (the site keeps its old place in the list)', async () => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    // bb(), the site's start, as a recorder: page.js wraps it.
    await openRoom(p, { setup: () => {
        window.__starts = [];
        window.siteFakes.camStart = function (camId, slot, slotNo, camIndex) { window.__starts.push([camId, slot && slot.id, slotNo, camIndex]); return false; };
    } });
    await p.waitForFunction(() => window.bb.__icx);
    const cam = await p.evaluate(() => {
        const vc = document.querySelector('#cams .videocontainer');
        return { id: vc.id.replace(/^id-/, ''), slot: vc.parentElement.id };
    });
    // It was third in the list when disabled; two people have since left.
    const result = await p.evaluate(id => {
        window.dC.fG = ['aaa111-live-host-jeff', `${id}-live-host-them`, 'bbb222-live-host-kim'];
        window.bb(id, document.getElementById('slot15'), 15, 3, 100, 75);
        // Someone no longer on cam at all: nothing to start.
        window.bb('ccc333', document.getElementById('slot14'), 14, 0, 100, 75);
        return window.__starts;
    }, cam.id);
    assert.deepStrictEqual(result, [[cam.id, cam.slot, Number(cam.slot.replace('slot', '')), 1]]);
    await p.close();
});

test('hidden cams are kept per account: the old shared list goes to whoever signs in first', async () => {
    const b = await chromium.launch();
    try {
        const context = await b.newContext({ viewport: { width: 1280, height: 800 } });
        const signIn = name => `document.getElementById('userID').textContent = ${JSON.stringify(name)};`;
        const hiddenNow = p => p.evaluate(() => [...document.querySelectorAll('#cams .rounded_square.icx-hidden .name-on-cam')]
            .map(n => n.textContent.trim()).sort());
        const stored = p => p.evaluate(() => ({
            by: JSON.parse(localStorage.getItem('icx_hiddenBy') || '{}'),
            old: localStorage.getItem('icx_hidden'),
        }));

        // Before the update: one list for the browser. Tim signs in first.
        const tim = await context.newPage();
        await openRoom(tim, { setup: `localStorage.setItem('icx_hidden', '["bravo"]'); ${signIn('Tim')}` });
        assert.deepStrictEqual(await hiddenNow(tim), ['bravo']);
        assert.deepStrictEqual(await stored(tim), { by: { tim: ['bravo'] }, old: null }, 'Tim takes over the old list');

        // Someone else on the same browser starts with nothing hidden; what
        // they hide is theirs alone.
        const sam = await context.newPage();
        await openRoom(sam, { setup: signIn('Sam') });
        assert.deepStrictEqual(await hiddenNow(sam), []);
        await (await camButton(sam, 'charlie99', 'hide')).click();
        await sam.waitForTimeout(300);
        assert.deepStrictEqual((await stored(sam)).by, { tim: ['bravo'], sam: ['charlie99'] });

        // Back as Tim: still just bravo.
        await tim.reload();
        await openRoom(tim, { setup: signIn('Tim') });
        assert.deepStrictEqual(await hiddenNow(tim), ['bravo']);
        await tim.evaluate(() => localStorage.clear());
    } finally {
        await b.close();
    }
});

test('hiding a nickname pops up the Perma-nick box; ticking it saves the hide', async () => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await openRoom(p, { setup: () => { sessionStorage.setItem('icx_nicks', JSON.stringify(['delta'])); } });
    const saved = () => p.evaluate(() => ({
        hidden: JSON.parse(localStorage.getItem('icx_hiddenBy') || '{}').someone || [],
        perma: JSON.parse(localStorage.getItem('icx_permaNicksBy') || '{}').someone || [],
        session: JSON.parse(sessionStorage.getItem('icx_hiddenNicks') || '[]'),
    }));

    // A plain username: no box.
    await (await camButton(p, 'bravo', 'hide')).click();
    await p.waitForTimeout(300);
    assert.strictEqual(await p.locator('#icx-nick-ask').count(), 0, 'no box for a username');

    // A known nickname: the box, and the hide is this visit's only.
    await (await camButton(p, 'delta', 'hide')).click();
    await p.waitForTimeout(300);
    assert.match(await p.textContent('#icx-nick-ask'), /^deltanick/);
    assert.deepStrictEqual(await saved(), { hidden: ['bravo'], perma: [], session: ['delta'] });
    if (SHOTS) { await p.screenshot({ path: path.join(SHOTS, '3b-nick-ask.png') }); }

    // Ticking it saves the hide, and the box goes away.
    await p.check('#icx-nick-ask input');
    assert.deepStrictEqual(await saved(), { hidden: ['bravo', 'delta'], perma: ['delta'], session: [] });
    await p.waitForFunction(() => !document.getElementById('icx-nick-ask'));

    // A name whose profile check comes back "nickname": the box then. A
    // click elsewhere closes it, leaving the hide for this visit.
    await (await camButton(p, 'foxtrot', 'hide')).click();
    await p.evaluate(() => document.dispatchEvent(new CustomEvent('icx:nick-result', { detail: JSON.stringify({ name: 'foxtrot', nick: true }) })));
    assert.match(await p.textContent('#icx-nick-ask'), /^foxtrotnick/);
    await p.click('#icx-chat, body', { position: { x: 5, y: 5 } });
    assert.strictEqual(await p.locator('#icx-nick-ask').count(), 0, 'closed by a click elsewhere');
    assert.deepStrictEqual(await saved(), { hidden: ['bravo', 'delta'], perma: ['delta'], session: ['foxtrot'] });
    await p.close();
});

test('a hidden user stays hidden — and stopped — when they come back on a new cam', async () => {
    await (await camButton(page, 'echo_echo', 'hide')).click();
    await page.evaluate(() => { window.sim.removeCam('echo_echo'); });
    await page.waitForTimeout(200);
    const start = await page.evaluate(() => window.sim.effects.length);
    await page.evaluate(() => window.sim.addCam('echo_echo', 640, 480));
    await page.waitForTimeout(300);
    assert.ok(!('echo_echo' in await readLayout(page)), 'hidden straight away');
    // Its disable button doesn't work until the stream connects; the stop is
    // retried until it takes.
    await page.waitForFunction(n => window.sim.effects.slice(n).includes('disable echo_echo'), start, { timeout: 8000 });
    await page.click('#icx-hidden-btn');
    await page.click('#icx-hidden-menu [data-show="echo_echo"]');
    await page.waitForTimeout(500);
    assert.ok('echo_echo' in await readLayout(page));
    assert.ok((await page.evaluate(() => window.sim.effects)).at(-1) === 'start echo_echo');
});

test('chat: pauses when scrolled up, resumes at the bottom, in a tall chat log', async () => {
    const state = () => page.evaluate(() => window.dC.ex);
    await page.evaluate(() => { const t = document.getElementById('txt'); t.scrollTop = t.scrollHeight; });
    await page.waitForTimeout(100);
    assert.ok(await page.evaluate(() => document.getElementById('txt').clientHeight > 450), 'log is tall');
    assert.strictEqual(await state(), 1, 'at the bottom: still following');
    await page.evaluate(() => { document.getElementById('txt').scrollTop -= 300; });
    await page.waitForTimeout(100);
    assert.strictEqual(await state(), 0, 'scrolled up: paused');
    await page.evaluate(() => { const t = document.getElementById('txt'); t.scrollTop = t.scrollHeight; });
    await page.waitForTimeout(100);
    assert.strictEqual(await state(), 1, 'back at the bottom: resumed');
});

test('chat: the Pause chip follows the site, and its own red pause notice stays hidden; real errors show', async () => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await openRoom(p, { setup: () => {
        window.togglePMPrefs = window.sitePMPrefs;
        const div = document.createElement('div');
        div.id = 'errorMessageDiv';
        document.getElementById('chat_container').append(div);
    } });
    const chip = () => p.textContent('#icx-chat-pause');
    assert.strictEqual((await chip()).trim(), 'Pause', 'following');
    await p.click('#icx-chat-pause');
    assert.match(await chip(), /Paused/);
    assert.strictEqual(await p.evaluate(() => window.dC.ex), 0, 'the site is paused');
    assert.ok(!await p.isVisible('#errorMessageDiv'), "the site's notice is hidden");
    await p.click('#icx-chat-pause');
    assert.strictEqual((await chip()).trim(), 'Pause', 'resumed');
    assert.strictEqual(await p.evaluate(() => window.dC.ex), 1);
    await p.evaluate(() => {
        const div = document.getElementById('errorMessageDiv');
        div.style.visibility = 'visible';
        div.innerHTML = "Something broke. <a href='javascript:cZ();'>ok</a>";
    });
    assert.ok(await p.isVisible('#errorMessageDiv'), 'a real error shows');
    await p.close();
});

test('site names: a redeploy that reuses the old names never gets the wrong function called', async () => {
    // Everything recognizable gone: only decoys left at the names in use.
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await openRoom(p, { setup: () => {
        window.togglePMPrefs = () => {};
        for (const f of ['bW', 'bU', 'cy', 'bn', 'bh', 'cC', 'cD', 'bb', 'aT', 'cZ']) {
            window[f] = new Function(`window.__wrongCalls.push("${f}")`);
        }
    } });
    await p.evaluate(() => {
        const send = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail: JSON.stringify(detail) }));
        send('icx:pm-restore', { name: 'alice' });
        send('icx:chat-set', { key: 'following', value: true });
        send('icx:chat-get', {});
    });
    assert.deepStrictEqual(await p.evaluate(() => window.__wrongCalls), []);
    assert.ok(!await p.evaluate(() => ['bW', 'cy', 'bn', 'bb'].some(f => window[f].__icx)), 'nothing wrapped');
    await p.close();
});

test("cams: the site's logo and watermark pass its own check that they're showing", async () => {
    // The check from scripts122826.js, on every cam in the grid.
    const problems = await page.evaluate(() => {
        const look = (node, video, faintest) => {
            if (!node) { return 'missing'; }
            const r = node.getBoundingClientRect(), v = video.getBoundingClientRect();
            let opacity = 1;
            if (getComputedStyle(node).visibility !== 'visible') { return 'visibility'; }
            for (let n = node; n && n.nodeType === 1; n = n.parentNode) {
                if (getComputedStyle(n).display === 'none') { return 'display'; }
                opacity *= parseFloat(getComputedStyle(n).opacity);
            }
            if (opacity < faintest) { return 'opacity'; }
            if (r.width < 8 || r.height < 5) { return 'size'; }
            if (r.right <= v.left || r.left >= v.right || r.bottom <= v.top || r.top >= v.bottom) { return 'moved'; }
            return '';
        };
        const out = [];
        let seen = 0;
        document.querySelectorAll('#cams video[id^="vid-"]').forEach(video => {
            if (!video.offsetWidth) { return; }
            seen++;
            const id = video.id.slice(4);
            const sym = document.getElementById(`sym-${id}`);
            const s = getComputedStyle(sym);
            out.push(look(sym, video, .05), look(document.querySelector(`#id-${id} .cam-logo`), video, .25),
                s.color === 'rgb(255, 255, 255)' ? '' : 'color', s.fontFamily.includes('symbolFont') ? '' : 'font');
        });
        return { seen, out: out.filter(Boolean) };
    });
    assert.ok(problems.seen > 0);
    assert.deepStrictEqual(problems.out, []);
});

test('chat: the site only puts you back in the chat box if you were just typing there', async () => {
    // Typing in the people search while the site calls as() (pausing
    // chat, disabling a cam, after sending): focus stays in the search.
    await page.click('#icx-drawer-toggle');
    await page.waitForTimeout(250);
    await page.focus('#icx-people .icx-people-search');
    await page.evaluate(() => window.as());
    assert.ok(await page.evaluate(() => document.activeElement.matches('#icx-people .icx-people-search')), 'focus stays in the search box');
    // Not typing in chat: as() leaves focus alone.
    await page.evaluate(() => document.activeElement.blur());
    await page.evaluate(() => window.as());
    assert.notStrictEqual(await page.evaluate(() => document.activeElement.id), 'txtMsg', "doesn't jump into chat");
    await page.keyboard.press('Escape');
    // Typing in chat, then a click away (Pause, a setting): back to chat.
    await page.focus('#txtMsg');
    await page.evaluate(() => { document.activeElement.blur(); window.as(); });
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'txtMsg', 'back in chat after a click mid-sentence');
    await page.evaluate(() => document.activeElement.blur());
});

test("the chat box types in the chat font, whatever /font the site set", async () => {
    // The site writes the saved /font name inline, alone (Calibri, say).
    const family = await page.evaluate(() => {
        const box = document.getElementById('txtMsg');
        const before = box.style.fontFamily;
        box.style.fontFamily = 'Calibri';
        const out = getComputedStyle(box).fontFamily;
        box.style.fontFamily = before;
        return out;
    });
    assert.match(family, /^"Source Sans 3"/);
});

test('cams joining and leaving reflow the grid', async () => {
    await page.evaluate(() => { window.sim.addCam('golf', 640, 480); window.sim.addCam('hotel', 1280, 720); });
    await page.waitForFunction(() => document.querySelectorAll('#cams > [data-icx-placed]').length === 8);
    await page.waitForTimeout(500);
    assertTidy(await readLayout(page));
    await page.evaluate(() => window.sim.removeCam('golf'));
    await page.waitForTimeout(300);
    const layout = await readLayout(page);
    assert.strictEqual(Object.keys(camsOf(layout)).length, 7);
    assertTidy(layout);
});

test('dragging a cam onto another reorders them, and the order is saved', async () => {
    const orderOf = l => Object.entries(camsOf(l)).sort((a, b) => (a[1].y - b[1].y) || (a[1].x - b[1].x)).map(e => e[0]);
    const before = orderOf(await readLayout(page));
    const moving = before[before.length - 1];
    const target = before[0];
    const box = n => page.locator('#cams .rounded_square', { has: page.locator('.name-on-cam', { hasText: n }) }).boundingBox();
    const from = await box(moving);
    const to = await box(target);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) {
        await page.mouse.move(
            from.x + from.width / 2 + (to.x + to.width / 4 - from.x - from.width / 2) * i / 12,
            from.y + from.height / 2 + (to.y + to.height / 2 - from.y - from.height / 2) * i / 12);
        await page.waitForTimeout(16);
    }
    if (SHOTS) { await page.screenshot({ path: path.join(SHOTS, '4-dragging.png') }); }
    await page.mouse.up();
    await page.waitForTimeout(400);
    const after = orderOf(await readLayout(page));
    assert.strictEqual(after[0], moving, `${moving} moved to the front: ${after}`);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('icx_order')));
    assert.strictEqual(saved[0], moving);
    assertTidy(await readLayout(page));
});

test('the divider resizes cams vs chat and remembers it', async () => {
    const camsW = () => page.evaluate(() => document.getElementById('cams').getBoundingClientRect().width);
    const before = await camsW();
    const d = await page.locator('#icx-divider').boundingBox();
    await page.mouse.move(d.x + d.width / 2, d.y + 200);
    await page.mouse.down();
    await page.mouse.move(d.x - 250, d.y + 200, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    const after = await camsW();
    assert.ok(before - after > 200, `cams narrowed: ${before} → ${after}`);
    assertTidy(await readLayout(page));
    const chatW = await page.evaluate(() => document.getElementById('chat_container').getBoundingClientRect().width);
    assert.ok(chatW > 500, `chat widened: ${chatW}`);
    if (SHOTS) { await page.screenshot({ path: path.join(SHOTS, '5-divider.png') }); }
});

test('a full room (15 cams) still fits, and every cam\'s controls stay inside it', async () => {
    await page.evaluate(() => {
        let i = 0;
        while (document.querySelector('#cams > .rounded_square:empty')) {
            window.sim.addCam(`extra${i}`, 640, 480);
            i += 1;
        }
    });
    await page.waitForFunction(() => [...document.querySelectorAll('#cams video[id^="vid-"]')].every(v => v.videoWidth > 0));
    await settle(page);
    const layout = await readLayout(page);
    assert.strictEqual(Object.keys(camsOf(layout)).length, 15);
    assertTidy(layout);
    const escaped = await page.evaluate(() => [...document.querySelectorAll('#cams > [data-icx-placed]')]
        .filter(slot => {
            const s = slot.getBoundingClientRect();
            return [...slot.querySelectorAll('.icx-btn')].some(b => {
                const r = b.getBoundingClientRect();
                return r.left < s.left || r.right > s.right || r.top < s.top || r.bottom > s.bottom;
            });
        })
        .map(slot => slot.querySelector('.name-on-cam').textContent));
    assert.deepStrictEqual(escaped, []);
    if (SHOTS) { await page.screenshot({ path: path.join(SHOTS, '6-full-room.png') }); }
});

test('focus, hidden cams, order and divider survive a reload', async () => {
    await (await camButton(page, 'charlie99', 'focus')).click();
    await (await camButton(page, 'foxtrot', 'hide')).click();
    const fraction = await page.evaluate(() => localStorage.getItem('icx_camsFraction'));
    const order = await page.evaluate(() => localStorage.getItem('icx_order'));
    await page.reload();
    await openRoom(page);
    const layout = await readLayout(page);
    assert.ok(layout.charlie99.focused, 'focus restored');
    assert.ok(!('foxtrot' in layout), 'hidden restored');
    await page.waitForFunction(() => {
        const n = [...document.querySelectorAll('.name-on-cam')].find(s => s.textContent === 'foxtrot');
        return n && document.getElementById(n.id.replace('name-', 'id-') + '-disabled');
    }, null, { timeout: 8000 });
    assert.strictEqual(await page.evaluate(() => localStorage.getItem('icx_order')), order);
    const style = await page.evaluate(() => document.documentElement.style.getPropertyValue('--icx-cams-fraction'));
    assert.ok(Math.abs(Number(style) - Number(fraction)) < 1e-9, 'divider restored');
    assertTidy(layout);
    if (SHOTS) { await page.screenshot({ path: path.join(SHOTS, '7-reloaded.png') }); }
});

// ── Pages outside rooms ─────────────────────────────────────────────────────

const SETTINGS = 'file://' + path.join(__dirname, 'mock', 'settings.html');

async function openPage(page, url) {
    await page.goto(url);
    for (const css of manifest.content_scripts.flatMap(cs => cs.css || [])) {
        await page.addStyleTag({ path: path.join(ROOT, css) });
    }
    // Colors are read straight after they're re-pointed, and some fade in:
    // read mid-fade, they're a shade off. The tests want where they end up.
    await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
    for (const js of manifest.content_scripts[0].js) { await page.addScriptTag({ path: path.join(ROOT, js) }); }
    await page.waitForTimeout(100);
}

for (const scheme of ['light', 'dark']) {
    test(`pages: a settings page is two theme cards with its grays re-pointed (${scheme})`, async () => {
        const browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: scheme });
        await openPage(page, SETTINGS);
        const r = await page.evaluate(() => {
            const css = (sel, prop) => getComputedStyle(document.querySelector(sel))[prop];
            const token = name => {
                const probe = document.createElement('span');
                probe.style.color = `var(${name})`;
                document.querySelector('.icx-paper').append(probe);
                const value = getComputedStyle(probe).color;
                probe.remove();
                return value;
            };
            return {
                kind: document.documentElement.dataset.icxPage,
                theme: document.documentElement.dataset.icxTheme,
                side: document.querySelector('.icx-side.icx-card') !== null,
                main: document.querySelector('.icx-main.icx-card') !== null,
                paperBg: css('.icx-paper', 'backgroundColor'),
                crumb: document.querySelector('h3.icx-crumb .icx-crumb-here')?.textContent,
                crumbBg: css('h3.icx-crumb', 'backgroundColor'),
                box: css('#box', 'backgroundColor'),
                note: css('#note', 'color'),
                dark: css('#dark', 'color'),
                warn: css('#warn', 'color'),
                field: css('#field', 'backgroundColor'),
                save: css('#save', 'backgroundColor'),
                surface2: token('--icx-surface-2'),
                text: token('--icx-text'),
                muted: token('--icx-text-muted'),
                accent: token('--icx-accent'),
            };
        });
        await browser.close();

        assert.strictEqual(r.kind, 'settings');
        assert.strictEqual(r.theme, scheme);
        assert.ok(r.side && r.main, 'sidebar and main are cards');
        assert.strictEqual(r.paperBg, 'rgba(0, 0, 0, 0)', 'the white panel gives way to the cards');
        assert.strictEqual(r.crumb, 'Your Password');
        assert.strictEqual(r.crumbBg, 'rgba(0, 0, 0, 0)', 'no dark title bar');
        assert.strictEqual(r.box, r.surface2, 'gray box → inset');
        assert.strictEqual(r.note, r.muted, 'light gray text → muted');
        assert.strictEqual(r.dark, r.text, 'dark gray text → text');
        assert.notStrictEqual(r.warn, r.text, 'a real color is kept');
        assert.strictEqual(r.field, r.surface2);
        assert.strictEqual(r.save, r.accent, 'primary button in the accent');
    });
}

test('pages: the inbox keeps its two columns when the site fills its sidebar in late', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        await openPage(page, 'file://' + path.join(__dirname, 'mock', 'messages.html'));
        const read = () => page.evaluate(() => {
            const side = document.querySelector('.icx-paper .col-lg-2');
            const main = document.getElementById('ctl00_ContentPlaceHolder1_divMessages');
            return {
                kind: document.documentElement.dataset.icxPage,
                side: side.classList.contains('icx-side') && side.classList.contains('icx-card'),
                main: main.classList.contains('icx-main') && main.classList.contains('icx-card'),
                titled: !!document.querySelector('.icx-titled'),
                edge: getComputedStyle(main).borderTopColor,
                sideBox: side.getBoundingClientRect().toJSON(),
                mainBox: main.getBoundingClientRect().toJSON(),
            };
        });

        const before = await read();
        assert.strictEqual(before.kind, 'messages');
        assert.ok(before.side && before.main && !before.titled, 'two cards, even with a bare sidebar');
        assert.ok(before.mainBox.left >= before.sideBox.right, 'side by side');
        assert.strictEqual(before.edge, 'rgba(0, 0, 0, 0)', 'the card keeps its gradient edge');

        // The site's inbox script fills the sidebar in.
        await page.evaluate(() => {
            document.getElementById('links').innerHTML =
                'Showing<br><b class="rounded">recent</b><p><a href="#">unread</a></p><p><a href="#">all</a></p>';
        });
        await page.waitForTimeout(100);
        const after = await read();
        assert.ok(after.side && after.main && !after.titled);
        assert.ok(after.mainBox.left >= after.sideBox.right);
    } finally {
        await browser.close();
    }
});

test('pages: the logged-in lobby shows every room tile, whatever the site does to #rooms', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        await openPage(page, 'file://' + path.join(__dirname, 'mock', 'home.html'));
        const r = await page.evaluate(() => ({
            kind: document.documentElement.dataset.icxPage,
            tiles: [...document.querySelectorAll('#rooms .preview_room')].map(t => {
                const b = t.getBoundingClientRect();
                const cs = getComputedStyle(t);
                return {
                    name: t.querySelector('.preview_name').textContent,
                    x: b.left, y: b.top, w: b.width, h: b.height,
                    shown: cs.visibility === 'visible' && cs.opacity === '1' && cs.display !== 'none',
                };
            }),
            rooms: document.getElementById('rooms').getBoundingClientRect().height,
        }));
        assert.strictEqual(r.kind, 'home');
        assert.strictEqual(r.tiles.length, 7);
        for (const t of r.tiles) {
            assert.ok(t.shown, `${t.name} is visible`);
            assert.ok(t.w >= 150 && t.h >= 90, `${t.name} is tile-sized (${t.w}×${t.h})`);
        }
        // Each tile in its own spot, and the list tall enough to hold them.
        for (let i = 0; i < r.tiles.length; i++) {
            for (let j = i + 1; j < r.tiles.length; j++) {
                const a = r.tiles[i];
                const b = r.tiles[j];
                const overlap = a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
                assert.ok(!overlap, `${a.name} and ${b.name} don't overlap`);
            }
        }
        const bottom = Math.max(...r.tiles.map(t => t.y + t.h)) - Math.min(...r.tiles.map(t => t.y));
        assert.ok(r.rooms >= bottom - 1, 'the list holds all its tiles');
    } finally {
        await browser.close();
    }
});

test('pages: a group post is one card, its replies tiles, its stacked line breaks collapsed', async () => {
    const browser = await chromium.launch();
    try {
        for (const width of [1280, 390]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            await openPage(page, 'file://' + path.join(__dirname, 'mock', 'post.html'));
            const r = await page.evaluate(() => {
                const content = document.getElementById('ctl00_ContentPlaceHolder1_labelPageContent');
                const [post, reply] = content.querySelectorAll(':scope > .row');
                const shown = n => getComputedStyle(n).display !== 'none';
                const body = document.getElementById('text-parent');
                return {
                    kind: document.documentElement.dataset.icxPage,
                    card: document.querySelector('.icx-paper').classList.contains('icx-card'),
                    split: !!document.querySelector('.icx-split'),
                    crumbs: [...document.querySelectorAll('#breadCrumb .breadcrumb-item')].filter(shown).map(li => li.textContent),
                    pics: [...content.querySelectorAll('.user_pic')].map(p => getComputedStyle(p).visibility),
                    postTile: getComputedStyle(post).borderTopWidth,
                    replyTile: getComputedStyle(reply).borderTopWidth,
                    bodyBorder: getComputedStyle(body).borderTopWidth,
                    // Line breaks still showing: one after the opening line,
                    // two between the last paragraphs (the rest hidden).
                    breaks: [...body.querySelectorAll(':scope > br')].filter(shown).length,
                    // The reply's two breaks before its rule are hidden.
                    replyBreaks: [...document.querySelectorAll('#text-r1 > br')].filter(shown).length,
                };
            });
            assert.strictEqual(r.kind, 'post');
            assert.ok(r.card && !r.split, 'one card, no sidebar');
            assert.deepStrictEqual(r.crumbs, ['groups', 'somegroup', 'posts'], 'the trail leaves out the title it repeats');
            assert.deepStrictEqual(r.pics, ['visible', 'visible'], `pictures shown at ${width}px`);
            assert.strictEqual(r.postTile, '0px', 'the post sits on the card');
            assert.strictEqual(r.replyTile, '1px', 'a reply is a tile');
            assert.strictEqual(r.bodyBorder, '0px', "the site's box around the text is gone");
            assert.strictEqual(r.breaks, 2);
            assert.strictEqual(r.replyBreaks, 0);
            await page.close();
        }
    } finally {
        await browser.close();
    }
});

// ── ICHUX Settings in the header ────────────────────────────────────────────

test('header: ICHUX Settings opens from the header and changes the theme, logged in or out', async () => {
    const browser = await chromium.launch();
    try {
        for (const [file, signedIn] of [['settings.html', true], ['messages.html', false]]) {
            const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
            await openPage(page, 'file://' + path.join(__dirname, 'mock', file));
            await page.evaluate(() => localStorage.clear());
            const where = await page.evaluate(() => {
                const link = document.getElementById('icx-menu-link');
                return {
                    text: link?.textContent,
                    label: link?.getAttribute('aria-label'),
                    bar: link && (() => {
                        const before = getComputedStyle(link, '::before');
                        return { color: before.backgroundColor, width: parseFloat(before.width), height: parseFloat(before.height) };
                    })(),
                    accent: (() => {
                        const probe = document.createElement('span');
                        probe.style.color = 'var(--icx-accent)';
                        document.body.append(probe);
                        const c = getComputedStyle(probe).color;
                        probe.remove();
                        return c;
                    })(),
                    lastInRow: link?.parentElement.classList.contains('header_links') && !link.nextElementSibling,
                    inLinks: !!link?.closest('.page_header_userlinks'),
                };
            });
            assert.strictEqual(where.text, 'ichux', file);
            assert.strictEqual(where.label, 'ICHUX Settings');
            assert.strictEqual(where.bar.color, where.accent, 'marked by an accent bar');
            assert.ok(where.bar.height > where.bar.width * 3, 'a vertical bar, not a dot');
            assert.ok(where.inLinks, `${file}: in the header`);
            if (signedIn) { assert.ok(where.lastInRow, 'last in the row of links'); }

            await page.click('#icx-menu-link');
            assert.ok(await page.isVisible('#icx-site-settings'));
            await page.click('#icx-site-settings [data-pref="theme"] [data-value="dark"]');
            const after = await page.evaluate(() => ({
                theme: document.documentElement.dataset.icxTheme,
                saved: localStorage.getItem('icx_theme'),
                checked: document.querySelector('#icx-site-settings [data-value="dark"]').getAttribute('aria-checked'),
            }));
            assert.deepStrictEqual(after, { theme: 'dark', saved: '"dark"', checked: 'true' }, file);

            await page.keyboard.press('Escape');
            assert.ok(!(await page.isVisible('#icx-site-settings')), 'Esc closes it');
            await page.evaluate(() => localStorage.clear());
            await page.close();
        }
    } finally {
        await browser.close();
    }
});

test('header: the font choice changes the interface font, not chat, and is remembered', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        await openPage(page, 'file://' + path.join(__dirname, 'mock', 'settings.html'));
        await page.evaluate(() => localStorage.clear());
        const fonts = () => page.evaluate(() => {
            const probe = (prop) => {
                const s = document.createElement('span');
                s.style.fontFamily = `var(${prop})`;
                document.body.append(s);
                const f = getComputedStyle(s).fontFamily;
                s.remove();
                return f.split(',')[0].replace(/"/g, '').trim();
            };
            return { attr: document.documentElement.dataset.icxFont, ui: probe('--icx-font'), chat: probe('--icx-font-chat'), saved: localStorage.getItem('icx_font') };
        });
        assert.deepStrictEqual(await fonts(), { attr: 'friendly', ui: 'Nunito', chat: 'Source Sans 3', saved: null }, 'Nunito by default');
        await page.click('#icx-menu-link');
        // Each choice is shown in its own font.
        const looks = await page.$$eval('#icx-site-settings [data-pref="font"] .icx-seg-main', spans => spans.map(s => s.style.fontFamily.split(',')[0].replace(/"/g, '')));
        assert.deepStrictEqual(looks, ['Nunito', 'Atkinson Hyperlegible Next', 'Oxanium']);
        await page.click('#icx-site-settings [data-pref="font"] [data-value="tech"]');
        assert.deepStrictEqual(await fonts(), { attr: 'tech', ui: 'Oxanium', chat: 'Source Sans 3', saved: '"tech"' });
        await page.click('#icx-site-settings [data-pref="font"] [data-value="modern"]');
        assert.strictEqual((await fonts()).ui, 'Atkinson Hyperlegible Next');
        await page.evaluate(() => localStorage.clear());
    } finally {
        await browser.close();
    }
});

test('header: ICHUX Settings holds appearance only; in a room it stays in step with the chat bar panel', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
        await openRoom(page);
        await page.click('#icx-menu-link');
        const prefs = await page.evaluate(() =>
            [...document.querySelectorAll('#icx-site-settings [data-pref], #icx-site-settings .icx-swatches')]
                .map(n => n.dataset.pref || 'accent'));
        assert.deepStrictEqual(prefs, ['theme', 'accent', 'font'], 'no chat-only settings in the header panel');
        const note = await page.textContent('#icx-site-settings .icx-panel-note');
        assert.match(note, /chat bar/, 'says where the chat settings are');

        await page.click('#icx-site-settings [data-accent="forest"]');
        await page.click('#icx-site-settings [data-pref="theme"] [data-value="dark"]');
        const r = await page.evaluate(() => ({
            accent: document.documentElement.dataset.icxAccent,
            theme: document.documentElement.dataset.icxTheme,
            barAccent: document.querySelector('#icx-chat-settings [data-accent="forest"]').getAttribute('aria-checked'),
            barTheme: document.querySelector('#icx-chat-settings [data-pref="theme"] [data-value="dark"]').getAttribute('aria-checked'),
        }));
        assert.deepStrictEqual(r, { accent: 'forest', theme: 'dark', barAccent: 'true', barTheme: 'true' });
        await page.evaluate(() => localStorage.clear());
    } finally {
        await browser.close();
    }
});

// ── PMs: docked or floating ─────────────────────────────────────────────────

// The site's PM window, as its jQuery UI tabs widget leaves it: absolutely
// positioned where the old layout wanted it, two conversations, alice open.
// Tab clicks are recorded (the widget's job on the real site).
function addPmWindow() {
    const convo = (name, open) => `
        <div id="pmtab_${name}" class="ui-tabs-panel ui-widget-content" aria-hidden="${!open}">
          <div class="pm_convo"><div><b>${name}:</b> hi there</div></div>
          <div class="pm_outgoing"><input type="text" id="txt_to_${name}"></div>
        </div>`;
    document.getElementById('pm_container').innerHTML = `
      <div id="tabs" class="ui-tabs ui-widget ui-widget-content" style="position:absolute; left:600px; top:80px; width:400px; height:300px;">
        <ul class="ui-tabs-nav ui-helper-reset ui-widget-header" role="tablist">
          <li id="pm_alice" role="tab" aria-selected="true"><a href="#pmtab_alice" class="ui-tabs-anchor">alice</a><span class="ui-icon ui-icon-close">Remove Tab</span></li>
          <li id="pm_bob" role="tab" aria-selected="false"><a href="#pmtab_bob" class="ui-tabs-anchor">bob</a><span class="ui-icon ui-icon-close">Remove Tab</span></li>
        </ul>${convo('alice', true)}${convo('bob', false)}
      </div>`;
    window.__tabClicks = [];
    document.querySelectorAll('#tabs .ui-tabs-anchor').forEach(a => a.addEventListener('click', e => {
        e.preventDefault();
        window.__tabClicks.push(a.textContent);
    }));
}

function pmBox(page) {
    return page.evaluate(() => {
        const t = document.getElementById('tabs').getBoundingClientRect();
        const log = document.getElementById('txt').getBoundingClientRect();
        return {
            x: Math.round(t.left), y: Math.round(t.top), w: Math.round(t.width), h: Math.round(t.height),
            position: getComputedStyle(document.getElementById('tabs')).position,
            log: Math.round(log.height),
            mode: document.documentElement.dataset.icxPm || 'docked',
            clicks: [...window.__tabClicks],
        };
    });
}

test('pms: pop out into a floating window that the site can\'t move, and it\'s remembered', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
        await page.goto(ROOM);
        await page.evaluate(() => localStorage.clear());
        await openRoom(page, { setup: addPmWindow });
        const docked = await pmBox(page);
        assert.strictEqual(docked.mode, 'docked');
        assert.notStrictEqual(docked.position, 'fixed');

        await page.click('#icx-pm-mode');
        const floating = await pmBox(page);
        assert.strictEqual(floating.mode, 'floating');
        assert.strictEqual(floating.position, 'fixed');
        assert.ok(floating.log > docked.log + 50, `the chat log takes back the space (${docked.log} → ${floating.log})`);
        assert.ok(floating.w >= 260 && floating.h >= 200, 'a usable size');

        // The site rewrites the window's inline position and size.
        await page.evaluate(() => Object.assign(document.getElementById('tabs').style, { left: '5px', top: '5px', width: '120px', height: '90px' }));
        const after = await pmBox(page);
        assert.deepStrictEqual([after.x, after.y, after.w, after.h], [floating.x, floating.y, floating.w, floating.h], 'the site can\'t move it');

        // Reload: still floating, in the same place.
        await openRoom(page, { setup: addPmWindow });
        const again = await pmBox(page);
        assert.strictEqual(again.mode, 'floating');
        assert.deepStrictEqual([again.x, again.y, again.w, again.h], [floating.x, floating.y, floating.w, floating.h]);
        await page.evaluate(() => localStorage.clear());
    } finally {
        await browser.close();
    }
});

test('pms: drag the strip to move it, the corner to resize it; a tab click is still a click', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
        await page.goto(ROOM);
        await page.evaluate(() => localStorage.clear());
        await openRoom(page, { setup: addPmWindow });
        await page.click('#icx-pm-mode');
        const start = await pmBox(page);

        // A plain click on a tab reaches the site.
        await page.click('#pm_bob a');
        assert.deepStrictEqual((await pmBox(page)).clicks, ['bob']);

        // Dragging from that same tab moves the window and isn't a click.
        const tab = await page.locator('#pm_bob a').boundingBox();
        await page.mouse.move(tab.x + 10, tab.y + 8);
        await page.mouse.down();
        await page.mouse.move(tab.x - 60, tab.y + 48, { steps: 6 });
        await page.mouse.move(tab.x - 110, tab.y + 88, { steps: 6 });
        await page.mouse.up();
        const moved = await pmBox(page);
        assert.deepStrictEqual([moved.x - start.x, moved.y - start.y], [-120, 80], 'moved with the pointer');
        assert.deepStrictEqual(moved.clicks, ['bob'], 'the drag was not a tab click');

        // The corner grip resizes it, no smaller than its minimum.
        const grip = await page.locator('#icx-pm-grip').boundingBox();
        await page.mouse.move(grip.x + 8, grip.y + 8);
        await page.mouse.down();
        await page.mouse.move(grip.x + 8 + 60, grip.y + 8 + 40, { steps: 5 });
        await page.mouse.up();
        const bigger = await pmBox(page);
        assert.deepStrictEqual([bigger.w - moved.w, bigger.h - moved.h], [60, 40]);
        await page.mouse.move(grip.x + 68, grip.y + 48);
        await page.mouse.down();
        await page.mouse.move(grip.x - 900, grip.y - 900, { steps: 5 });
        await page.mouse.up();
        const smallest = await pmBox(page);
        assert.deepStrictEqual([smallest.w, smallest.h], [260, 200]);
        await page.evaluate(() => localStorage.clear());
    } finally {
        await browser.close();
    }
});

// The site's PM delivery, bW(color, from, message, tab, explicit), cut down
// from scripts122826.js: an existing conversation gets the line; otherwise a
// tab and panel are built (hint, then the line, if there's a message), and
// the new tab is colored unread. Every call plays the PM sound (bH(dC.gY)),
// counted here.
function fakeSitePms() {
    Object.assign(window.dC, { eU: 'me', fk: '336699', gY: ['ding.mp3'] });
    // Signed in as "me" (the site header's account name).
    const account = document.getElementById('userID');
    if (account) { account.textContent = 'me'; }
    window.__sounds = 0;
    const line = (color, from, msg) => {
        const p = document.createElement('p');
        p.className = 'line';
        p.style.color = `#${color}`;
        p.innerHTML = `<font color="#${color}">${from}</font>: ${msg}`;
        return p;
    };
    window.siteFakes.pm = function (c, l, k, g) {
        if (window.dC.gY && window.dC.gY.length) { window.__sounds++; }
        if (g === undefined) { g = l; }
        const tabs = document.getElementById('tabs');
        tabs.style.display = '';
        const msgs = document.getElementById(`msgs_${g}`);
        if (msgs) { msgs.append(line(c, l, k)); return; }
        const li = document.createElement('li');
        li.id = `pm_${g}`;
        li.setAttribute('role', 'tab');
        li.innerHTML = `<a href="#from_${g}">${g}</a> <span class="ui-icon ui-icon-close">Remove Tab</span>`;
        li.style.color = 'red';
        tabs.querySelector('ul').append(li);
        const panel = document.createElement('div');
        panel.id = `from_${g}`;
        panel.innerHTML = `<div id="msgs_${g}" class="pm_convo"><div>Click on the tab name to minimize</div></div>` +
            `<div class="pm_outgoing"><input type="text" id="txt_to_${g}"></div>`;
        if (k) { panel.firstChild.append(line(c, l, k)); }
        tabs.append(panel);
    };
    window.togglePMPrefs = window.sitePMPrefs;   // with it, page.js's settings bridge starts and the chat bar shows
    document.getElementById('pm_container').innerHTML = '<div id="tabs" style="display:none"><ul role="tablist"></ul></div>';
}

test('pms: Keep PMs brings conversations back after a reload; nicknames only for the session', async () => {
    const browser = await chromium.launch();
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        const setup = () => {
            // Keep PMs on (the old browser-wide switch, which the first
            // account to sign in takes over); alice's profile already checked (not a nickname),
            // nick1 known to be one.
            localStorage.setItem('icx_pmKeep', 'true');
            sessionStorage.setItem('icx_pmNotNick', JSON.stringify(['alice']));
            sessionStorage.setItem('icx_nicks', JSON.stringify(['nick1']));
        };
        await openRoom(page, { setup: `(${setup})(); (${fakeSitePms})();` });
        await page.evaluate(() => {
            window.bW('aa0000', 'alice', 'hello <b>there</b> <img src="x" onerror="window.__pwned=1">');
            window.bW('336699', 'me', 'hi alice', 'alice');
            window.bW('0000aa', 'nick1', 'hey');
        });
        await page.waitForTimeout(900);
        const stored = () => page.evaluate(() => ({
            long: Object.keys(JSON.parse(localStorage.getItem('icx_pmLogs') || '{}').me || {}),
            session: Object.keys(JSON.parse(sessionStorage.getItem('icx_pmLogs') || '{}').me || {}),
        }));
        assert.deepStrictEqual(await stored(), { long: ['alice'], session: ['nick1'] }, 'a nickname is kept for the session only');

        // Reload: both come back, without a sound or an unread mark.
        await page.reload();
        await openRoom(page, { setup: `(${fakeSitePms})();` });
        const after = await page.evaluate(() => {
            const earlier = name => [...document.querySelectorAll(`#msgs_${name} > .icx-pm-earlier > p.line`)].map(p => p.textContent);
            return {
                alice: earlier('alice'),
                nick1: earlier('nick1'),
                sounds: window.__sounds,
                unread: document.getElementById('pm_alice')?.style.color || '',
                bold: !!document.querySelector('#msgs_alice .icx-pm-earlier b'),
                img: document.querySelectorAll('#msgs_alice .icx-pm-earlier img').length,
                handler: document.querySelector('#msgs_alice [onerror]') !== null,
                pwned: !!window.__pwned,
            };
        });
        assert.deepStrictEqual(after.alice, ['alice: hello there ', 'me: hi alice']);
        assert.deepStrictEqual(after.nick1, ['nick1: hey']);
        assert.strictEqual(after.sounds, 0, 'restoring plays no PM sound');
        assert.strictEqual(after.unread, '', 'restored tabs are not marked unread');
        assert.ok(after.bold, 'formatting kept');
        assert.ok(!after.img && !after.handler && !after.pwned, 'a picture from elsewhere, and its script, are dropped');

        assert.deepStrictEqual(await page.evaluate(() => document.querySelectorAll('#tabs li.icx-pm-closed').length), 0,
            'after a reload, open conversations come back open');

        // A new visit (another tab: same browser storage, new session):
        // alice is back, closed (in the Closed menu); the nickname isn't.
        const later = await context.newPage();
        await openRoom(later, { setup: `(${fakeSitePms})();` });
        const tabsNow = await later.evaluate(() => [...document.querySelectorAll('#tabs > ul > li')]
            .map(li => `${li.id}${li.classList.contains('icx-pm-closed') ? ' (closed)' : ''}`));
        assert.deepStrictEqual(tabsNow, ['pm_alice (closed)']);
        // A message from her opens it, with the earlier lines above.
        const reopened = await later.evaluate(() => {
            window.bW('aa0000', 'alice', 'back again');
            return {
                closed: document.getElementById('pm_alice').classList.contains('icx-pm-closed'),
                lines: [...document.querySelectorAll('#msgs_alice p.line')].map(p => p.textContent),
            };
        });
        assert.strictEqual(reopened.closed, false);
        assert.deepStrictEqual(reopened.lines, ['alice: hello there ', 'me: hi alice', 'alice: back again']);

        // Someone else signed in on the same browser sees none of it, and
        // what they save is filed apart.
        const other = await context.newPage();
        await openRoom(other, { setup: `(${fakeSitePms})(); window.dC.eU = 'Bob'; document.getElementById('userID').textContent = 'Bob'; sessionStorage.setItem('icx_pmNotNick', '["alice"]');` });
        assert.deepStrictEqual(await other.evaluate(() => document.querySelectorAll('#tabs > ul > li').length), 0,
            'another account gets none of the saved conversations');
        // Their Keep PMs starts off (the setting is per account); they turn it on.
        await other.click('#icx-chat-settings-btn');
        assert.strictEqual(await other.getAttribute('[data-pref="pmKeep"]', 'aria-checked'), 'false');
        await other.click('[data-pref="pmKeep"]');
        assert.strictEqual(await other.getAttribute('[data-pref="pmKeep"]', 'aria-checked'), 'true');
        await other.click('#icx-chat-settings-btn');
        await other.evaluate(() => window.bW('aa0000', 'alice', 'hi bob'));
        assert.deepStrictEqual(await other.evaluate(() => document.querySelectorAll('#msgs_alice .icx-pm-earlier').length), 0,
            'nor the earlier lines when the same person messages them');
        await other.waitForTimeout(900);
        assert.deepStrictEqual(await other.evaluate(() => {
            const bob = JSON.parse(localStorage.getItem('icx_pmLogs') || '{}').bob || {};
            return Object.fromEntries(Object.entries(bob).map(([n, c]) => [n, c.lines.length]));
        }), { alice: 1 }, 'saved under their own name, without the other account\'s lines');
        await other.close();

        // Switching it off deletes what was saved: yours only. The other
        // account keeps its setting and its conversations.
        await later.click('#icx-chat-settings-btn');
        await later.click('[data-pref="pmKeep"]');
        assert.deepStrictEqual(await later.evaluate(() => ({
            saved: Object.keys(JSON.parse(localStorage.getItem('icx_pmLogs') || '{}')),
            mineInTab: JSON.parse(sessionStorage.getItem('icx_pmLogs') || '{}').me || null,
            keeping: JSON.parse(localStorage.getItem('icx_pmKeeps') || '{}'),
        })), { saved: ['bob'], mineInTab: null, keeping: { bob: true } });
        await later.evaluate(() => localStorage.clear());
    } finally {
        await browser.close();
    }
});

test('pms: Keep PMs switches on when you\'re on a nick (filed under your account) or signed out (under your room name)', async () => {
    const browser = await chromium.launch();
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const turnOn = async (page, setup) => {
            await openRoom(page, { setup: `(${fakeSitePms})(); ${setup}` });
            await page.click('#icx-chat-settings-btn');
            await page.click('[data-pref="pmKeep"]');
            return page.evaluate(() => ({
                on: document.querySelector('[data-pref="pmKeep"]').getAttribute('aria-checked'),
                keeps: JSON.parse(localStorage.getItem('icx_pmKeeps') || '{}'),
            }));
        };
        // On a nick: the site's chat code hasn't a name to give (or gives
        // the nick); the header still names the account.
        const nick = await turnOn(await context.newPage(), "document.getElementById('userID').textContent = 'Tim'; window.dC.eU = '';");
        assert.deepStrictEqual(nick, { on: 'true', keeps: { tim: true } });
        // Signed out: no account in the header; the room name it is.
        const guest = await turnOn(await context.newPage(), "document.getElementById('userID').remove(); window.dC.eU = 'GuestFox';");
        assert.deepStrictEqual(guest, { on: 'true', keeps: { tim: true, guestfox: true } });
    } finally {
        await browser.close();
    }
});

test('pms: drop it on the top of the chat to dock; the chat bar\'s setting follows; narrow windows dock', async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
        await page.goto(ROOM);
        await page.evaluate(() => localStorage.clear());
        await openRoom(page, { setup: addPmWindow });
        await page.click('#icx-pm-mode');
        const chosen = () => page.evaluate(() =>
            document.querySelector('#icx-chat-settings [data-pref="pmMode"] [aria-checked="true"]')?.dataset.value);
        assert.strictEqual(await chosen(), 'floating');

        // Drag it by the strip's empty end onto the top of the chat card.
        const strip = await page.locator('#tabs > ul').boundingBox();
        const chat = await page.locator('#chat_container').boundingBox();
        await page.mouse.move(strip.x + strip.width - 60, strip.y + strip.height / 2);
        await page.mouse.down();
        await page.mouse.move(chat.x + chat.width / 2, chat.y + 300, { steps: 8 });
        await page.mouse.move(chat.x + chat.width / 2, chat.y + 30, { steps: 8 });
        assert.ok(await page.evaluate(() => document.getElementById('chat_container').classList.contains('icx-pm-dock-target')), 'shows where it will dock');
        await page.mouse.up();
        const docked = await pmBox(page);
        assert.strictEqual(docked.mode, 'docked');
        assert.notStrictEqual(docked.position, 'fixed');
        assert.strictEqual(await chosen(), 'docked');

        // Floating again, then a narrow window: docked layout, no pop-out button.
        await page.click('#icx-pm-mode');
        await page.setViewportSize({ width: 800, height: 900 });
        await page.waitForTimeout(100);
        const narrow = await page.evaluate(() => ({
            position: getComputedStyle(document.getElementById('tabs')).position,
            button: !document.getElementById('icx-pm-mode').hidden,
        }));
        assert.deepStrictEqual(narrow, { position: 'relative', button: false });
        await page.evaluate(() => localStorage.clear());
    } finally {
        await browser.close();
    }
});

test('emotimemes: built-in smileys are listed, exact codes come first, and Enter on one still sends', async () => {
    const memePage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
        await memePage.route(/^https?:/, route => route.abort());   // no thumbnails needed
        await openRoom(memePage, {
            setup: () => {
                localStorage.clear();
                const memes = [':party,a.gif,60', ':happy,b.gif,60', ':pizza,c.gif,60', ':success,d.gif,60', ':Dance,e.gif,60'];
                document.body.append(Object.assign(document.createElement('input'),
                    { type: 'hidden', id: 'hdnMemes', value: '|' + memes.join('|') }));
                // Stands in for the site's Enter-to-send: did the key get through?
                window.sent = [];
                document.getElementById('txtMsg').addEventListener('keydown', e => {
                    if (e.key === 'Enter' && !e.defaultPrevented) { window.sent.push(e.target.value); }
                });
            },
        });
        const codes = () => memePage.$$eval('#icx-memes:not([hidden]) .icx-meme-code', els => els.map(e => e.textContent));
        const typeFresh = async text => {
            await memePage.fill('#txtMsg', '');
            await memePage.focus('#txtMsg');
            await memePage.keyboard.type(text);
        };

        // ":P": the smiley first; one letter only matches codes that start with it.
        await typeFresh(':P');
        assert.deepStrictEqual(await codes(), [':P', ':party', ':pizza']);
        // Enter sends ":P" as typed, rather than swapping in a meme.
        await memePage.keyboard.press('Enter');
        assert.deepStrictEqual(await memePage.evaluate(() => window.sent), [':P']);
        assert.strictEqual(await memePage.inputValue('#txtMsg'), ':P');
        assert.deepStrictEqual(await codes(), [], 'list closed');

        // Lowercase ":p" isn't a code on the site: Enter picks ":P".
        await typeFresh(':p');
        await memePage.keyboard.press('Enter');
        assert.strictEqual(await memePage.inputValue('#txtMsg'), ':P ');
        assert.strictEqual(await memePage.evaluate(() => window.sent.length), 1, 'not sent');

        // ":D" before the room's ":Dance"; the built-in memes are there too.
        await typeFresh(':D');
        assert.deepStrictEqual((await codes()).slice(0, 2), [':D', ':Dance']);
        await typeFresh(':face');
        assert.deepStrictEqual(await codes(), [':facepalm']);
        // Two or more letters still match inside a code.
        await typeFresh(':ucc');
        assert.deepStrictEqual(await codes(), [':success']);
    } finally {
        await memePage.close();
    }
});
