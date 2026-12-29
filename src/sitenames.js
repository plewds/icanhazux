// Finds the site's own functions and settings by what they do, not by name.
// Runs in the page's world, just before page.js, which is the only user.
//
// Most of the site's globals are named by its minifier (dC, cZ, bW…), and
// every time the site redeploys the names are dealt out again. An old name
// usually still exists; it just belongs to something else. In December 2026
// the name of the function that opens a PM became the one that throws you
// out of the room ("You have Died of Dysentry"), and restoring saved PMs
// called it. So a name on its own is never trusted.
//
// What doesn't change is the code around the names: the site's readable
// functions (onChatHistoryScroll, togglePMPrefs…), its messages and its
// markup. Each step below is a piece of that code with the minified names
// left as @blanks. Matching it against the function's source fills them in.
// A function has to match all its pieces, and be the only one that does;
// otherwise its name stays unknown, and page.js leaves that feature alone.
//
//   @longname  kept, and must be the same everywhere it appears
//   @a         one letter: a local variable, the same within its step only
//   @S         the site's big settings object
//
// `npm run check:site` tries this on the site's live script.
(function () {
    'use strict';

    // In a function whose name is readable.
    const inside = (fn, ...pieces) => ({ fn, pieces });
    // In a function whose name is minified: found by its source, then named.
    const find = (role, params, ...pieces) => ({ role, pieces: [`function @${role}(${params}){`, ...pieces] });

    const STEPS = [
        // Chat: following or paused.
        inside('onChatHistoryScroll',
            'if(@S.@log===null){',
            '@S.@scrolledTop=!@S.@log.scrollTop;scrollOff()}}else{if(!@S.@following){@resume()}}'),
        inside('scrollOff', '{if(!@S.@following){return}'),
        find('resume', '@b', '"Pause Text Window Scrolling"', 'var @c=@S.@held;@S.@held="";'),
        // Settings.
        inside('togglePMPrefs', '{@S.@pmPref++;if(@S.@mod&&@S.@pmPref>2)', ';@focus()}'),
        find('focus', '', 'if(@S.@input){@S.@input.focus()}'),
        inside('toggleNotifications', '{@S.@notices++;'),
        inside('toggleChatSound', '{@S.@sound=!@S.@sound;'),
        inside('toggleEmoticons', '{@S.@emoticons=@S.@emoticons?0:1;'),
        inside('setLineStyles', '{if(@a){@S.@lineStyle++}'),
        inside('onColorSave', '@S.@color=$.farbtastic('),
        inside('toggleCams', '{@S.@camsOff=!@S.@camsOff'),
        // PMs: deliver one (or open a conversation), and go to a tab.
        find('pm', '@a,@b,@c,@d,@e', 'show_pms(0);@f(@S.@pmSound);', "class='pm_convo' onscroll='onPMScroll("),
        find('pmTab', '@a', 'if(@a<@S.@n){', '.tabs({active:false})}'),
        // Someone changed nick; and the marker after a mod's name.
        find('nick', '@a', 'botNickChange(', '@c=@bare(@c);@d=@bare(@d);', '=(@S.@me===@c);if(', '=@S.@camNames.indexOf(@c)'),
        find('bare', '@b', 'var @a=@b.indexOf(@S.@modMark);if(@a>=0){@b=@b.substring(0,@a)}'),
        // Cams: the full list, one added, one up, one down.
        find('camList', '@e', 'if(@S.@camsOff){return}if(@S.@webrtc){', '=@S.@webrtc?"<video":"<object"', '.length===1){@camAdd('),
        find('camAdd', '@a,@b', 'if(!@a){return}', '@S.@camNames[@p]=@s;@S.@camEntries[@p]=@c;'),
        find('camUp', '@d', '=@camAdd(@d);', 'botCamUp('),
        find('camDown', '@a', 'botCamDown('),
        // A cam's "start" button, and the size of the names on cams.
        find('camStart', '@a,@b,@c,@d,@e,@f', 'var @g=@S.@h.indexOf(@a);if(@g>-1){@S.@h.splice(@g,1)}@b.innerHTML="";', ';@focus();return false}'),
        find('labelSize', '@a', 'if(document.fullscreenElement){@a=', '".cam-report"'),
    ];

    const NAME = '[A-Za-z_$][\\w$]*';
    const quote = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // One piece of code against a source. Returns the names it fills in, or
    // null if it isn't there (or disagrees with a name already known).
    function match(piece, source, known) {
        const blanks = [];
        const pattern = piece.split(/(@[A-Za-z]+)/).map(part => {
            if (part[0] !== '@') { return quote(part); }
            const key = part.slice(1);
            if (known[key]) { return `(?<![\\w$])${quote(known[key])}(?![\\w$])`; }
            const seen = blanks.indexOf(key);
            if (seen >= 0) { return `\\${seen + 1}(?![\\w$])`; }
            blanks.push(key);
            return `(?<![\\w$])(${NAME})(?![\\w$])`;
        }).join('');
        const m = new RegExp(pattern).exec(source);
        return m && Object.fromEntries(blanks.map((key, i) => [key, m[i + 1]]));
    }

    function matchAll(pieces, source, known) {
        let names = { ...known };
        for (const piece of pieces) {
            const found = match(piece, source, names);
            if (!found) { return null; }
            names = { ...names, ...found };
        }
        return names;
    }

    // sources: { function name: its source }. Returns { names, missing }:
    // what was found, and the steps that didn't match.
    function resolve(sources) {
        let names = {};
        const missing = [];
        for (const step of STEPS) {
            let hits;
            if (step.fn) {
                hits = [matchAll(step.pieces, sources[step.fn] || '', names)].filter(Boolean);
            } else {
                hits = Object.keys(sources)
                    .map(name => {
                        const hit = matchAll(step.pieces, sources[name], names);
                        return hit && hit[step.role] === name ? hit : null;
                    }).filter(Boolean);
            }
            if (hits.length !== 1) {
                missing.push(step.fn || step.role);
                // Another function named it, but it doesn't look like it.
                if (step.role) { delete names[step.role]; }
                continue;
            }
            names = Object.fromEntries(Object.entries(hits[0]).filter(([key]) => key === 'S' || key.length > 1));
        }
        return { names, missing };
    }

    // For the tests and `npm run check:site`.
    if (typeof module === 'object' && module.exports) {
        module.exports = { resolve, STEPS };
        return;
    }

    if (window.__icxSite) { return; }

    let result = null;   // worked out once, before page.js wraps anything
    function names() {
        if (result) { return result.names; }
        if (typeof window.onChatHistoryScroll !== 'function') { return {}; }   // not loaded yet
        const sources = {};
        for (const name of Object.getOwnPropertyNames(window)) {
            // Minified names are short; the rest are only needed by name.
            if (name.length > 4 && !STEPS.some(s => s.fn === name)) { continue; }
            let value;
            try { value = window[name]; } catch (_) { continue; }
            if (typeof value === 'function') { sources[name] = Function.prototype.toString.call(value); }
        }
        const found = resolve(sources);
        const settings = found.names.S && window[found.names.S];
        // The functions exist as soon as the script starts; the settings
        // object only once it's run.
        if (found.names.S && settings === undefined) { return {}; }
        if (!settings || typeof settings !== 'object') { found.names = {}; }
        result = found;
        if (found.missing.length) {
            console.warn('icanhazux: the site has changed, so some features are off. Not recognized:', found.missing.join(', '));
        }
        return result.names;
    }

    Object.defineProperty(window, '__icxSite', { value: {
        // Are all of these known? (functions or settings)
        has: (...keys) => { const n = names(); return keys.every(key => !!n[key]); },
        // A function, as it is now (wrapped or not); undefined if unknown.
        fn: key => window[names()[key]],
        // Put a wrapper in its place. The site calls these by global name.
        replace(key, wrapper) {
            const name = names()[key];
            if (name) { window[name] = wrapper; }
        },
        // A setting: undefined if unknown, and then never written.
        get: key => { const n = names(); return n[key] ? window[n.S][n[key]] : undefined; },
        set(key, value) {
            const n = names();
            if (n[key]) { window[n.S][n[key]] = value; }
        },
    } });
})();
