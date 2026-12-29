// Runs in the PAGE's JavaScript world (manifest "world": "MAIN") so it can wrap
// the site's own functions. Each patch is small, guarded, and a no-op if the
// site's scripts change shape.
//
// The site's readable names (onChatHistoryScroll, scrollOff, togglePMPrefs…)
// are used as they are. Its minified ones change with every redeploy, and an
// old one can come back meaning something else, so they're never written here:
// sitenames.js recognizes them by their code, and `site` below goes by role
// ('resume', 'pm', 'camList'). A patch whose roles weren't all recognized
// does nothing.
(function () {
    'use strict';

    const site = window.__icxSite;
    if (!site) { return; }

    // ── Chat pausing is broken once the chat log is taller than 450px ──────
    // The site's scroll handler (bound inline on #txt as onscroll="…
    // onChatHistoryScroll();") decides with a fixed pixel test:
    //     if (log.scrollTop < log.scrollHeight - 450) scrollOff();   // pause
    //     else if (!following) resume();                             // resume
    // That's only right while the log is shorter than 450px. The stage makes
    // it much taller, and then at the very bottom the first test is always
    // true: every scroll pauses chat (new messages are held back
    // until resumed), and the resume branch can never be reached.
    // The handler is replaced with the same logic measured from the bottom of
    // the visible area. scrollOff() and resume() are the site's own; the pause
    // button keeps working because scrollOff() itself is left alone.
    // (resume() with no argument doesn't move focus.)
    const BOTTOM_SLOP = 60;

    function patchChatScroll() {
        if (!site.has('log', 'following', 'scrolledTop', 'resume') || ['onChatHistoryScroll', 'scrollOff'].some(f => typeof window[f] !== 'function')) { return false; }
        if (window.onChatHistoryScroll.__icx) { return true; }
        const replacement = function () {
            if (!site.get('log')) { site.set('log', document.getElementById('txt')); }
            const log = site.get('log');
            if (!log) { return; }
            const fromBottom = log.scrollHeight - log.scrollTop - log.clientHeight;
            if (fromBottom > BOTTOM_SLOP) {
                if (site.get('following')) {
                    site.set('scrolledTop', !log.scrollTop);
                    window.scrollOff();
                }
            } else if (!site.get('following')) {
                site.fn('resume')();
            }
        };
        replacement.__icx = true;
        window.onChatHistoryScroll = replacement;
        keepNewestInView();
        return true;
    }

    // The log changes size (PMs docking above it, the window resizing), and a
    // shrinking scroll box keeps its scroll position, sliding the newest
    // lines out of view until the next message. While chat is following,
    // stay on the newest line. Started only once the handler above is in
    // place: the site's own would take this scroll as scrolling up.
    function keepNewestInView() {
        const log = document.getElementById('txt');
        if (!log || log.__icxPinned || typeof ResizeObserver !== 'function') { return; }
        log.__icxPinned = true;
        new ResizeObserver(() => {
            if (site.get('following')) { log.scrollTop = log.scrollHeight; }
        }).observe(log);
    }

    // ── Chat steals focus ───────────────────────────────────────────────────
    // focus() (and setInputFocus(), the same thing) focuses the chat input; the
    // site calls it after nearly everything: pausing chat, settings, cam
    // actions, closing popups. That dropped you into the chat box whatever
    // you were doing, and on a phone opened the keyboard every time.
    // It now only puts you back if you were just typing there (the box had
    // focus in the last couple of seconds: you clicked Pause mid-sentence),
    // never on a touch screen, and never away from another text field.
    const CHAT_RECENT_MS = 2000;
    let chatLeftAt = 0;      // when the chat box last lost focus
    let touching = false;    // the last press was a finger (Send aside: tapping
                             // it keeps the keyboard up for the next message)
    const NOT_TEXT = /^(button|submit|reset|checkbox|radio|range|color|file|image)$/i;
    function patchFocusSteal() {
        if (!site.has('focus')) { return false; }
        if (site.fn('focus').__icx) { return true; }
        document.addEventListener('focusout', e => { if (e.target.id === 'txtMsg') { chatLeftAt = Date.now(); } }, true);
        document.addEventListener('pointerdown', e => {
            touching = e.pointerType === 'touch' && !e.target.closest?.('#btn');
        }, true);
        const mayFocus = () => {
            try {
                const a = document.activeElement;
                if (a && a.id === 'txtMsg') { return true; }
                const typingElsewhere = a && a !== document.body && (
                    a.isContentEditable || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' ||
                    (a.tagName === 'INPUT' && !NOT_TEXT.test(a.type)));
                if (typingElsewhere || touching) { return false; }
                return Date.now() - chatLeftAt < CHAT_RECENT_MS;
            } catch (_) { return true; }
        };
        const politely = fn => {
            const wrapped = function () {
                if (!mayFocus()) { return; }
                return fn.apply(this, arguments);
            };
            wrapped.__icx = true;
            return wrapped;
        };
        site.replace('focus', politely(site.fn('focus')));
        if (typeof window.setInputFocus === 'function') { window.setInputFocus = politely(window.setInputFocus); }
        return true;
    }

    // ── Chat settings bridge ───────────────────────────────────────────────
    // The site keeps its chat settings in its own globals and changes them
    // through toggle functions that cycle states and only report the result
    // as a line in chat. The chat bar (chatbar.js, isolated world) can't see
    // page globals, so it talks to this over DOM events with JSON strings:
    //   icx:chat-get             → reply with icx:chat-state
    //   icx:chat-set {key,value} → change one setting, then reply
    // Settings are changed through the site's own functions, so it saves them
    // (cookies / server) and posts its usual confirmation line.
    //
    // The settings (site.get / site.set), by role:
    //   following   1 = chat following, 0 = paused   (scrollOff / resume)
    //   held        messages held back while paused
    //   pmPref      0 PMs+whispers, 1 whispers only, 2 PMs only, 3 neither (togglePMPrefs)
    //   mod         you're a room mod (can't pick "neither")
    //   notices     0 no notices, 1 all, 2 nick changes only (toggleNotifications)
    //   sound       notification sounds              (toggleChatSound)
    //   emoticons   graphical emoticons              (toggleEmoticons)
    //   lineStyle   1 striped+box, 2 plain, 3 striped (setLineStyles)
    //   color       your text color, hex without '#' (pickColor / onColorSave)
    //   me          your username
    const call = (name, ...args) => {
        if (typeof window[name] === 'function') { window[name](...args); return true; }
        return false;
    };

    const heldCount = () => (String(site.get('held') || '').match(/<p[\s>]/g) || []).length;

    function readChatState() {
        // Without it there's no telling paused from following: say nothing,
        // and the chat bar stays out of the way.
        if (!site.has('following')) { return null; }
        const log = site.get('log') || document.getElementById('txt');
        const pmToggle = document.getElementById('togglePMViewing');
        const pmText = pmToggle ? pmToggle.textContent : '';
        const pms = readPms();
        return {
            following: !!site.get('following'),
            pm: Number(site.get('pmPref')) || 0,
            isMod: !!site.get('mod'),
            notices: Number(site.get('notices')) || 0,
            sound: !!site.get('sound'),
            emoticons: !!site.get('emoticons'),
            lineStyle: Number(site.get('lineStyle')) || 2,
            fontSize: log ? parseInt(log.style.fontSize, 10) || null : null,
            color: site.get('color') ? '#' + String(site.get('color')).replace(/^#/, '') : null,
            name: site.get('me') || null,
            // Messages the site is holding back while paused.
            held: site.get('following') ? 0 : heldCount(),
            // Show/Hide applies once there are open conversations. (The site
            // leaves its link saying "Hide" after hiding the window itself.)
            pmsVisible: !pms.open ? null : /hide private/i.test(pmText) ? true : /show private/i.test(pmText) ? false : null,
            // Conversations closed from their tab (pms.js keeps them, hidden).
            closedPms: pms.closed,
        };
    }

    // PM conversations: one tab each in #tabs. Closing one from its tab only
    // hides it (pms.js marks it .icx-pm-closed), so it can be reopened.
    function readPms() {
        const win = document.getElementById('tabs');
        const tabs = win && win.style.display !== 'none' ? [...win.querySelectorAll(':scope > ul > li')] : [];
        const closed = tabs.filter(li => li.classList.contains('icx-pm-closed'));
        return { open: tabs.length - closed.length, closed: closed.map(li => li.id.replace(/^pm_/, '')) };
    }

    function emitChatState() {
        const state = readChatState();
        if (state) { document.dispatchEvent(new CustomEvent('icx:chat-state', { detail: JSON.stringify(state) })); }
    }

    function setChatSetting(key, value) {
        switch (key) {
            case 'following': value ? site.fn('resume')?.() : call('scrollOff'); break;
            case 'clear': call('clearChatHistory'); break;
            case 'pm':
                if (![0, 1, 2, 3].includes(value) || (value === 3 && site.get('mod')) || !site.has('pmPref')) { return; }
                site.set('pmPref', value - 1);       // togglePMPrefs() steps once, onto value
                call('togglePMPrefs');
                break;
            case 'notices':
                if (![0, 1, 2].includes(value) || !site.has('notices')) { return; }
                site.set('notices', (value + 2) % 3);    // toggleNotifications() steps once, onto value
                call('toggleNotifications');
                break;
            case 'sound': if (site.has('sound') && !!site.get('sound') !== !!value) { call('toggleChatSound'); } break;
            case 'emoticons': if (site.has('emoticons') && !!site.get('emoticons') !== !!value) { call('toggleEmoticons'); } break;
            case 'lineStyle':
                if (![1, 2, 3].includes(value) || !site.has('lineStyle')) { return; }
                site.set('lineStyle', value - 1);    // setLineStyles(true) steps once, onto value
                call('setLineStyles', true);
                // The site writes the style into each line as it arrives
                // (class odd_row1–3 on every other line) and leaves the lines
                // already shown alone, so a new style seemed not to take until
                // the old lines scrolled away. Plain most of all: the stripes
                // stayed. Restyle the lines already there.
                document.querySelectorAll('#txt p.line[class*="odd_row"], #tabs .pm_convo p.line[class*="odd_row"]').forEach(p => {
                    p.classList.remove('odd_row1', 'odd_row2', 'odd_row3');
                    p.classList.add(`odd_row${value}`);
                });
                break;
            case 'fontSize': {
                const size = Math.round(Number(value));
                const log = site.get('log') || document.getElementById('txt');
                if (!(size >= 9 && size <= 32) || !log) { return; }
                // The site's '/font name size' command saves it server-side.
                // Keep the current family; the command takes a single-word name.
                const family = (log.style.fontFamily || '').replace(/["']/g, '').split(',')[0].trim();
                call('send_command', `/font ${family && !/\s/.test(family) ? family : 'calibri'} ${size}`);
                log.style.fontSize = size + 'px';
                log.style.lineHeight = (size * 1.4) + 'px';
                break;
            }
            case 'color': {
                // Open the site's picker (color wheel and hex box). pickColor()
                // toggles it, so only call it while it's closed; and if it
                // fails or doesn't open it, show it anyway.
                const picker = document.getElementById('colorDiv');
                const isOpen = () => !!picker && getComputedStyle(picker).display !== 'none';
                if (!isOpen()) {
                    try { call('pickColor'); } catch (e) { console.warn('icanhazux: the site\'s color picker failed to open', e); }
                }
                if (picker && !isOpen()) { picker.style.display = 'block'; }
                document.getElementById('colorTxt')?.focus();
                break;
            }
            case 'pmsVisible': value ? call('show_pms', 1) : call('hide_pms'); break;
            case 'refreshPeople': {
                // What the list's own "refresh" link does.
                const list = document.getElementById('activeUserList');
                if (list) { list.innerHTML = ''; }
                call('updateMembers', true);
                return;
            }
            default: return;
        }
        emitChatState();
    }

    // ── PM conversations closed from their tab ──────────────────────────────
    // pm() delivers every PM, and opens a conversation from a profile
    // ("Send Private Message", explicit). For a conversation that was closed
    // it only appends to the hidden tab, so tell pms.js to bring it back.
    // pmTab() is alt+1, alt+2…: count only the conversations on screen.
    function patchPms() {
        if (!site.has('pm', 'pmTab', 'pmSound', 'me')) { return false; }
        if (site.fn('pm').__icx) { return true; }
        const deliver = site.fn('pm');
        const wrappedDeliver = function (color, from, msg, tab, explicit) {
            const out = deliver.apply(this, arguments);
            const name = tab === undefined ? from : tab;
            document.dispatchEvent(new CustomEvent('icx:pm', { detail: JSON.stringify({ name: String(name), explicit: !!explicit }) }));
            return out;
        };
        wrappedDeliver.__icx = true;
        site.replace('pm', wrappedDeliver);
        const goTo = site.fn('pmTab');
        site.replace('pmTab', function (index) {
            const tabs = [...document.querySelectorAll('#tabs > ul > li')];
            const target = tabs.filter(li => !li.classList.contains('icx-pm-closed'))[index];
            // Out of range does nothing (pmTab checks against its own count).
            return goTo.call(this, target ? tabs.indexOf(target) : tabs.length + 1);
        });
        // Kept PMs (pmlog.js): open a saved conversation's tab the site's own
        // way, as if you'd sent them an empty message. pm() builds the tab and
        // its box (so sending from it is the site's code), adds no line for
        // an empty message, and skips the unread flash for your own. Two
        // things it would still do: play the PM sound (muted for the call)
        // and color the new tab as unread (cleared after).
        document.addEventListener('icx:pm-restore', e => {
            let name;
            try { name = String(JSON.parse(e.detail).name || ''); } catch (_) { return; }
            if (!name || document.getElementById(`pm_${name}`)) { return; }
            const sound = site.get('pmSound');
            site.set('pmSound', []);
            try { site.fn('pm')(site.get('color') || '000000', site.get('me'), '', name, false); } catch (_) {
            } finally { site.set('pmSound', sound); }
            const li = document.getElementById(`pm_${name}`);
            [li, li?.querySelector('a')].forEach(n => { if (n) { n.style.color = n.style.backgroundColor = ''; } });
        });
        // With who's signed in, so saved PMs are kept per account:
        // two people on one browser mustn't see each other's.
        const ready = () => document.dispatchEvent(new CustomEvent('icx:pm-ready', {
            detail: JSON.stringify({ me: String(site.get('me') || '') }),
        }));
        document.addEventListener('icx:pm-ping', ready);
        ready();
        return true;
    }

    // ── Who's broadcasting ──────────────────────────────────────────────────
    // The cam grid only shows cams you're watching: hide cams (or idle out)
    // and the site empties it, and stops tracking cams at all. The server
    // keeps telling it, though: a full list (c~ → camList), a cam up
    // (c+ → camUp) and a cam down (c- → camDown). Those are read here, whatever you're
    // watching, and the names reported to the people list.
    //   WebRTC entry: "<stream>-<app>-<host>-<nick>[-x]"; a cam down
    //   names the stream ("<stream>-…"). Flash entry (old): one letter,
    //   12-character id, then "<nick>.<flags>".
    const broadcasting = new Map();   // entry → nick
    // Changing nick on cam keeps the same stream, and its entry still
    // names the old nick. The room is told which stream with the change
    // (below), and that's kept by stream id, so a later full list,
    // which still has the old nick in it, doesn't take the name back.
    const renamed = new Map();        // stream id → nick now
    const streamId = entry => String(entry || '').split('-')[0];
    function entryNick(entry) {
        const e = String(entry || '');
        if (!e) { return ''; }
        if (site.get('webrtc')) { return renamed.get(streamId(e)) || e.split('-')[3] || ''; }
        return e.substring(13).split('.')[0];
    }
    let lastBroadcasters = '';
    function emitBroadcasters() {
        const names = [...new Set(broadcasting.values())].filter(Boolean).sort();
        const now = JSON.stringify(names);
        if (now === lastBroadcasters) { return; }
        lastBroadcasters = now;
        document.dispatchEvent(new CustomEvent('icx:broadcasters', { detail: now }));
    }
    function patchBroadcasters() {
        if (!site.has('camList', 'camAdd', 'camUp', 'camDown', 'camEntries', 'camNames', 'webrtc')) { return false; }
        if (site.fn('camList').__icx) { return true; }
        const wrap = (role, before) => {
            const orig = site.fn(role);
            const wrapped = function (data) {
                try { before(data); } catch (_) {}
                const out = orig.apply(this, arguments);
                emitBroadcasters();
                return out;
            };
            wrapped.__icx = true;
            site.replace(role, wrapped);
        };
        wrap('camList', list => {
            broadcasting.clear();
            String(list || '').split('|').filter(Boolean).forEach(e => broadcasting.set(e, entryNick(e)));
        });
        wrap('camUp', entry => { if (entry) { broadcasting.set(String(entry), entryNick(entry)); } });
        // camList doesn't add its cams itself: it queues one camAdd(entry)
        // per cam, half a second or so apart. Loaded partway through that
        // (a page load, with several cams up), this saw only the cams
        // already added (below) and missed the rest: 7 cams up, "2 on cam".
        // The queued calls look camAdd up by name when they run, so this
        // catches them.
        wrap('camAdd', entry => { if (entry) { broadcasting.set(String(entry), entryNick(entry)); } });
        wrap('camDown', down => {
            const id = site.get('webrtc') ? String(down || '').split('-')[0] : String(down || '');
            if (!id) { return; }
            renamed.delete(id);
            [...broadcasting.keys()].filter(e => e.indexOf(id) === 0 || (!site.get('webrtc') && e.substring(1, 13) === id)).forEach(e => broadcasting.delete(e));
        });
        // Cams already added when this loaded: the site's own list, if it's
        // tracking them (cams shown).
        (site.get('camEntries') || []).forEach((entry, i) => broadcasting.set(String(entry), (site.get('camNames') || [])[i] || entryNick(entry)));
        document.addEventListener('icx:broadcasters-get', () => {
            lastBroadcasters = '';
            emitBroadcasters();
        });
        emitBroadcasters();
        return true;
    }

    // ── Nickname changes ───────────────────────────────────────────────────
    // The server tells every browser in the room when someone changes their
    // nick ("nick" message → nick([old, new, stream])); the site relabels
    // their cam and PM tab. The stream is there when they're on cam: it's
    // how the on-cam list follows them (see "Who's broadcasting"); matching
    // by name alone missed a second change, since the entry still has the
    // first nick. Pass the two names on (icx:nick) so a hidden cam stays
    // hidden under its new name. Only what the room was told: nothing here
    // links a nick to an account.
    function patchNicks() {
        if (!site.has('nick', 'modMark', 'webrtc')) { return false; }
        if (site.fn('nick').__icx) { return true; }
        const orig = site.fn('nick');
        const bare = name => {   // as the site does: drop the mod marker
            const n = String(name || '');
            const mark = site.get('modMark');
            const at = mark ? n.indexOf(mark) : -1;
            return at >= 0 ? n.substring(0, at) : n;
        };
        const wrapped = function (a) {
            const out = orig.apply(this, arguments);
            try {
                const from = bare(a && a[0]);
                const to = bare(a && a[1]);
                if (from && to && from !== to) {
                    const cam = site.get('webrtc') && a[2] ? streamId(a[2]) : '';
                    if (cam) { renamed.set(cam, to); }
                    let found = false;
                    broadcasting.forEach((nick, entry) => {
                        if (nick === from || (cam && streamId(entry) === cam)) { broadcasting.set(entry, to); found = true; }
                    });
                    // On cam but not in the list yet (its camAdd still queued):
                    // the stream is enough for a cam down to remove it.
                    if (cam && !found) { broadcasting.set(String(a[2]), to); }
                    emitBroadcasters();
                    document.dispatchEvent(new CustomEvent('icx:nick', { detail: JSON.stringify({ from, to }) }));
                }
            } catch (_) {}
            return out;
        };
        wrapped.__icx = true;
        site.replace('nick', wrapped);
        return true;
    }

    // ── Is this name a nickname? ───────────────────────────────────────────
    // Asked when you hide a cam (cams.js: icx:nick-check). The same request
    // the site makes when you open that profile, from this page, as you.
    // Only one thing is read from the reply: whether the profile says it's
    // using a nick ("using a nick" or "using a nickname"). Nothing else
    // (account_name included) is looked at or kept.
    function installNickCheck() {
        document.addEventListener('icx:nick-check', e => {
            let name;
            try { name = JSON.parse(e.detail).name; } catch (_) { return; }
            if (!name) { return; }
            const answer = nick => document.dispatchEvent(new CustomEvent('icx:nick-result', { detail: JSON.stringify({ name, nick }) }));
            fetch(`/profile.aspx?embed=1&user=${encodeURIComponent(name)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json;charset=utf-8' },
                body: '{}',
                credentials: 'same-origin',
            }).then(r => r.json()).then(f => {
                const doc = new DOMParser().parseFromString(String((f && f.html) || ''), 'text/html');
                answer(/using a nick(name)?\b/i.test(doc.body.textContent || ''));
            }).catch(() => answer(null));
        });
        return true;
    }

    // ── Refresh after the idle timeout ─────────────────────────────────────
    // When you've been idle a while the site hides the cams (toggleCams(),
    // as the Hide cams button does) and says so in #lurkMessageDiv, with a
    // Restart link (hideLurkMessage(); toggleCams()). refreshCams() only asks
    // the server for the cam list again, which shows nothing while they're
    // hidden. So while that notice is up, refresh restarts them the way the
    // link does. Cams you hid yourself stay hidden.
    function patchIdleRefresh() {
        const refresh = window.refreshCams;
        if (typeof refresh !== 'function' || typeof window.toggleCams !== 'function') { return false; }
        if (refresh.__icx) { return true; }
        const wrapped = function () {
            const notice = document.getElementById('lurkMessageDiv');
            const idledOut = notice && notice.style.visibility === 'visible' && notice.textContent.trim() && site.get('camsOff');
            if (idledOut) {
                call('hideLurkMessage');
                window.toggleCams();
                return undefined;
            }
            return refresh.apply(this, arguments);
        };
        wrapped.__icx = true;
        window.refreshCams = wrapped;
        return true;
    }

    // ── Picking a camera (or mic) to broadcast ─────────────────────────────
    // The broadcast panel's camera list (ichc-rtc.js, ichcWebRTCPublish.js)
    // asks for the chosen device as a preference, not a requirement:
    //     video: { deviceId: id, width: { min: 240, ideal: 320, max: 480 },
    //              height: { min: 180, ideal: 240, max: 360 }, frameRate: 8 }
    // The size limits are hard, the device isn't. A camera that can't offer
    // a size in that range on its own (OBS's virtual camera only runs at
    // its output size) doesn't qualify, so the browser quietly opens one
    // that does: in Firefox, which honors the limits strictly, that's the
    // default camera whatever you pick.
    // So when the site names a device, it becomes required, with the site's
    // size limits as they were: an ordinary webcam opens in the same small
    // mode it always did. Only if that device can't meet the limits is it
    // asked for again with them as a preference (their ideal), and then it
    // runs at its own size. It's never resized once running: changing a live
    // camera's mode in Firefox can hang it (light on, no picture) until it's
    // unplugged. If the device can't be opened either way, the site's own
    // request runs unchanged.
    //
    // The frame rate (the server's, 5 to 8) isn't asked of the camera: on a
    // Mac that sets the device itself to run that slowly, so every app using
    // it goes choppy, and OBS's virtual camera stutters in OBS too, until OBS
    // is restarted (other apps ask for ~30 and are smooth). The camera runs
    // at its own rate and the broadcast is held to the site's rate when it's
    // sent instead (the connection's maxFramerate, set as the site adds the
    // camera to it). The publisher asks for the rate three ways, and all
    // three are covered:
    //   - opening a named camera;
    //   - opening the first camera before it has listed them (no device
    //     named: the panel's first open when no camera is remembered);
    //   - set({ videoFrameRate }) once the server's rate arrives, which
    //     calls applyConstraints() on the camera that's already running.
    //     That one is answered here without touching the camera, since the
    //     rate is all it changes (and a live camera isn't resized; see above).
    //
    // The list also reads each device's id back out of the option's id
    // ("CameraMobile_<id>") by splitting on "_", which cuts short any id
    // that has an underscore in it; such an id is matched back to its device.
    function patchCameraChoice() {
        const md = navigator.mediaDevices;
        if (!md || typeof md.getUserMedia !== 'function') { return false; }
        if (md.getUserMedia.__icx) { return true; }
        const orig = md.getUserMedia.bind(md);

        // The id the site meant, given what it passed.
        async function fullId(id, kind) {
            try {
                const devices = (await md.enumerateDevices()).filter(d => d.kind === kind);
                if (devices.some(d => d.deviceId === id)) { return id; }
                const cut = devices.find(d => d.deviceId.startsWith(id + '_'));
                return cut ? cut.deviceId : id;
            } catch (_) {
                return id;
            }
        }
        const named = c => c && typeof c === 'object' && typeof c.deviceId === 'string' &&
            c.deviceId && c.deviceId !== 'screen';
        const asIdeal = c => (c && typeof c === 'object' && !Array.isArray(c))
            ? { ideal: c.ideal ?? c.max ?? c.min } : c;

        // Camera tracks opened here → the frame rate the site wanted.
        const rates = new WeakMap();
        const wanted = c => {
            const n = parseFloat(c && typeof c === 'object' ? (c.ideal ?? c.max ?? c.exact) : c);
            return n > 0 ? n : 0;
        };
        // Camera tracks opened here (rate or not): applyConstraints() below
        // only steps in for these.
        const ours = new WeakSet();
        const opened = (stream, fps) => {
            const track = stream && stream.getVideoTracks()[0];
            if (track) {
                ours.add(track);
                if (fps) { rates.set(track, fps); }
            }
            return stream;
        };
        // The site's request minus the frame rate.
        const noRate = c => {
            if (!c || !c.video || typeof c.video !== 'object' || !('frameRate' in c.video)) { return c; }
            const video = { ...c.video };
            delete video.frameRate;
            return { ...c, video };
        };

        const wrapped = async function (constraints) {
            const video = constraints && constraints.video;
            const audio = constraints && constraints.audio;
            const isCam = video && typeof video === 'object' && video.deviceId !== 'screen' && !video.mediaSource;
            const fps = isCam ? wanted(video.frameRate) : 0;
            // The site's request as it was, but for the rate.
            const plain = async () => isCam ? opened(await orig(noRate(constraints)), fps) : orig(constraints);
            if (!named(video) && !named(audio)) { return plain(); }
            const asked = noRate(constraints);
            if (named(video)) {
                asked.video = { ...asked.video, deviceId: { exact: await fullId(video.deviceId, 'videoinput') } };
            }
            if (named(audio)) {
                asked.audio = { ...audio, deviceId: { exact: await fullId(audio.deviceId, 'audioinput') } };
            }
            // Permission refused is the answer for the site's request too.
            const refused = e => e && e.name === 'NotAllowedError';
            try {
                return opened(await orig(asked), fps);
            } catch (e) {
                if (refused(e)) { throw e; }
                if (!named(video) || e.name !== 'OverconstrainedError') { return plain(); }
            }
            // The camera can't do the site's sizes: take it at its own.
            const relaxed = { ...asked, video: { ...asked.video } };
            for (const k of ['width', 'height']) { relaxed.video[k] = asIdeal(video[k]); }
            try {
                return opened(await orig(relaxed), fps);
            } catch (e) {
                if (refused(e)) { throw e; }
                return plain();
            }
        };
        wrapped.__icx = true;
        md.getUserMedia = wrapped;

        // Holding the broadcast to that rate. The publisher adds the camera
        // with addTrack() and swaps it with replaceTrack(). Best effort: if
        // the browser won't take it, the site's own bitrate limit still holds
        // the stream down, just at more frames of lower quality.
        async function cap(sender, track) {
            const fps = track && rates.get(track);
            if (!fps || !sender || typeof sender.getParameters !== 'function') { return; }
            try {
                const params = sender.getParameters();
                if (!params.encodings || !params.encodings.length) { return; }
                params.encodings.forEach(enc => { enc.maxFramerate = fps; });
                await sender.setParameters(params);
            } catch (_) {}
        }
        // Senders carrying each of our cameras, to re-cap if the rate changes.
        const senders = new WeakMap();
        const sentBy = (track, sender) => {
            if (!senders.has(track)) { senders.set(track, new Set()); }
            senders.get(track).add(sender);
        };
        const PC = window.RTCPeerConnection;
        if (PC && PC.prototype.addTrack && !PC.prototype.addTrack.__icx) {
            const addTrack = PC.prototype.addTrack;
            const add = function (track) {
                const sender = addTrack.apply(this, arguments);
                if (track && ours.has(track)) {
                    sentBy(track, sender);
                    cap(sender, track);
                    // Some browsers only fill in the encodings once connected.
                    this.addEventListener('connectionstatechange', () => {
                        if (this.connectionState === 'connected') { cap(sender, sender.track); }
                    });
                }
                return sender;
            };
            add.__icx = true;
            PC.prototype.addTrack = add;
        }
        const Sender = window.RTCRtpSender;
        if (Sender && Sender.prototype.replaceTrack && !Sender.prototype.replaceTrack.__icx) {
            const replaceTrack = Sender.prototype.replaceTrack;
            const replace = function (track) {
                return replaceTrack.apply(this, arguments).then(out => {
                    if (track && ours.has(track)) { sentBy(track, this); }
                    cap(this, track);
                    return out;
                });
            };
            replace.__icx = true;
            Sender.prototype.replaceTrack = replace;
        }

        // The server's rate, given to a camera that's already running: kept
        // for the broadcast, never given to the camera. Other changes (none
        // the site makes today) still go through, minus the rate.
        const Track = window.MediaStreamTrack;
        if (Track && Track.prototype.applyConstraints && !Track.prototype.applyConstraints.__icx) {
            const applyConstraints = Track.prototype.applyConstraints;
            const apply = function (c) {
                if (!ours.has(this) || !c || typeof c !== 'object' || !('frameRate' in c)) {
                    return applyConstraints.apply(this, arguments);
                }
                const fps = wanted(c.frameRate);
                if (fps) { rates.set(this, fps); } else { rates.delete(this); }
                (senders.get(this) || []).forEach(s => { if (s.track === this) { cap(s, this); } });
                const rest = { ...c };
                delete rest.frameRate;
                // Only the rate, or the camera's own settings again: nothing to do.
                const settings = this.getSettings ? this.getSettings() : {};
                const same = Object.keys(rest).every(k => k === 'deviceId'
                    ? [].concat(rest[k]?.exact ?? rest[k]).includes(settings.deviceId)
                    : k === 'width' || k === 'height');
                return same ? Promise.resolve() : applyConstraints.call(this, rest);
            };
            apply.__icx = true;
            Track.prototype.applyConstraints = apply;
        }
        return true;
    }

    // ── Cam watermarks after full screen ───────────────────────────────────
    // labelSize(width) sizes every cam's name, buttons and anti-capture watermark
    // (.cam-syms) inline, from a cam width; while anything is full screen it
    // uses 0.8 of the screen's width instead, so they all go huge (the
    // stylesheet keeps the full-screen cam's own in check). Leaving full
    // screen doesn't call it again: they stayed huge until the cams were
    // next laid out. So the last width it was given outside full screen is
    // kept, and given back as soon as full screen ends.
    function patchCamLabelSize() {
        if (!site.has('labelSize')) { return false; }
        const size = site.fn('labelSize');
        if (size.__icx) { return true; }
        // Cams built before this ran: their names were set to width / 15.
        const name = document.querySelector('.name-on-cam');
        let lastWidth = (!document.fullscreenElement && parseFloat(name && name.style.fontSize) * 15) || 0;
        const wrapped = function (width) {
            if (!document.fullscreenElement && width > 0) { lastWidth = width; }
            return size.apply(this, arguments);
        };
        wrapped.__icx = true;
        site.replace('labelSize', wrapped);
        document.addEventListener('fullscreenchange', () => {
            if (!document.fullscreenElement && lastWidth) { size(lastWidth); }
        });
        return true;
    }

    // ── Starting a disabled cam ────────────────────────────────────────────
    // A cam's "start" button (bound when it's disabled, which is how hiding
    // stops a cam) calls camStart(camId, slot, slotNo, camIndex, w, h), with
    // the arguments as they were at that moment. It rebuilds the cam, and looks the cam up again by camIndex: its place in the cam
    // list (camEntries). Anyone camming up or down in between shifts that list,
    // so the index then names someone else's cam, or nothing, and the start
    // does nothing; showing a hidden cam only worked again after a refresh.
    // So the cam's place in the list, and the slot it sits in, are looked up
    // as it runs. A cam that's left the list isn't started at all.
    function patchCamStart() {
        if (!site.has('camStart', 'camEntries', 'webrtc')) { return false; }
        const start = site.fn('camStart');
        if (start.__icx) { return true; }
        const wrapped = function (camId, slot, slotNo, camIndex) {
            const entries = site.get('camEntries');
            if (!site.get('webrtc') || !Array.isArray(entries)) { return start.apply(this, arguments); }
            const index = entries.findIndex(entry => streamId(entry) === String(camId));
            if (index < 0) { return false; }
            const args = [...arguments];
            args[3] = index;
            const now = document.getElementById(`id-${camId}`)?.parentElement;
            const no = now && /^slot(\d+)$/.exec(now.id);
            if (no) { args[1] = now; args[2] = Number(no[1]); }
            return start.apply(this, args);
        };
        wrapped.__icx = true;
        site.replace('camStart', wrapped);
        return true;
    }

    // ── Remembering the camera ─────────────────────────────────────────────
    // When the broadcast panel opens it starts the camera saved in the
    // "cam-id" cookie, else the first in the list (often the built-in one).
    // Two things stop that working, so it opened the first camera every
    // time, and opening it can upset whatever else is using it (a webcam
    // OBS is capturing, under its virtual camera):
    //   - get_cookie() turns every "+" into a space. Firefox's device ids
    //     are base64 and often have a "+", so the saved id never matched.
    //     For "cam-id" the cookie is read as written.
    //   - It's saved only when broadcasting stops (stop_camera()), not when
    //     you pick a camera, so a tab closed mid-broadcast forgot it. It's
    //     now saved, the site's way (set_cookie()), as soon as you pick one.
    function patchCameraMemory() {
        const get = window.get_cookie;
        if (typeof get !== 'function' || typeof window.set_cookie !== 'function') { return false; }
        if (get.__icx) { return true; }
        const wrapped = function (name) {
            if (name === 'cam-id') {
                const m = /(?:^|;\s*)cam-id=([^;]*)/.exec(document.cookie);
                return m ? m[1] : '';
            }
            return get.apply(this, arguments);
        };
        wrapped.__icx = true;
        window.get_cookie = wrapped;
        // The list's options are "CameraMobile_<id>" (or "screen_screen").
        document.addEventListener('change', e => {
            const select = e.target;
            if (!select || select.id !== 'camera-list-select') { return; }
            const value = String(select.value || '');
            const id = value.startsWith('CameraMobile_') ? value.slice('CameraMobile_'.length) : '';
            if (id) { window.set_cookie('cam-id', id); }
        }, true);
        return true;
    }

    function installChatBridge() {
        if (!site.has('following', 'resume') || typeof window.togglePMPrefs !== 'function') { return false; }
        if (window.__icxChatBridge) { return true; }
        window.__icxChatBridge = true;
        document.addEventListener('icx:chat-get', emitChatState);
        document.addEventListener('icx:chat-set', e => {
            let req;
            try { req = JSON.parse(e.detail); } catch (_) { return; }
            if (req && typeof req.key === 'string') { setChatSetting(req.key, req.value); }
        });
        // The color picker's hex box sits in the page's one big form, so
        // Enter there submitted the form: the browser pressed the form's
        // first button, which opened the cam report. Enter is the picker's
        // OK instead, and Escape its Cancel. (The site's own bug.)
        document.addEventListener('keydown', e => {
            if (e.target.id !== 'colorTxt' || e.isComposing) { return; }
            const action = { Enter: 'onColorSave', Escape: 'onColorCancel' }[e.key];
            if (!action) { return; }
            e.preventDefault();
            e.stopPropagation();
            call(action);
        }, true);
        // Pausing and resuming happen all the time (scrolling, sending), so
        // report them as they happen. Both are looked up by global name.
        const reporting = orig => {
            const wrapped = function () {
                const out = orig.apply(this, arguments);
                emitChatState();
                return out;
            };
            Object.keys(orig).forEach(k => { wrapped[k] = orig[k]; });
            return wrapped;
        };
        window.scrollOff = reporting(window.scrollOff);
        site.replace('resume', reporting(site.fn('resume')));
        // The site's own red "Scrolling has been paused" notice: the chat
        // bar's Pause chip already says so, with a count. Marked for the
        // stylesheet by what it says; real errors in the same box stay.
        const notice = document.getElementById('errorMessageDiv');
        if (notice) {
            const mark = () => notice.classList.toggle('icx-paused-notice', /scrolling has been paused/i.test(notice.textContent));
            new MutationObserver(mark).observe(notice, { childList: true, subtree: true, characterData: true });
            mark();
        }
        // While paused, the held-message count grows as messages arrive.
        let lastHeld = -1;
        setInterval(() => {
            if (site.get('following')) { lastHeld = -1; return; }
            const held = heldCount();
            if (held !== lastHeld) { lastHeld = held; emitChatState(); }
        }, 1000);
        // The PM-window toggle and color change outside our calls.
        const pmToggle = document.getElementById('togglePMViewing');
        if (pmToggle) { new MutationObserver(emitChatState).observe(pmToggle, { childList: true, subtree: true }); }
        // Conversations opening, closing and reopening, and the window shown
        // or hidden. Tab classes also change on hover, so only report a change.
        const pmWindow = document.getElementById('tabs');
        if (pmWindow) {
            let last = '';
            const pmObserver = new MutationObserver(() => {
                const now = JSON.stringify([readPms(), pmWindow.style.visibility, pmWindow.style.display]);
                if (now !== last) { last = now; emitChatState(); }
            });
            pmObserver.observe(pmWindow, { attributes: true, attributeFilter: ['style'] });
            const list = pmWindow.querySelector(':scope > ul');
            if (list) { pmObserver.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] }); }
        }
        emitChatState();
        return true;
    }

    // The site's scripts normally load before this runs (document_idle);
    // retry for a while in case they're late. The chat bridge goes last so it
    // wraps the already-patched functions.
    let pending = [patchChatScroll, patchFocusSteal, patchPms, patchIdleRefresh, patchBroadcasters, patchNicks, installNickCheck, patchCameraChoice, patchCameraMemory, patchCamLabelSize, patchCamStart, installChatBridge].filter(p => !p());
    let tries = 0;
    const timer = pending.length && setInterval(() => {
        pending = pending.filter(p => !p());
        if (!pending.length || ++tries > 60) { clearInterval(timer); }
    }, 500);
})();
