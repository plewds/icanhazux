// Does the extension still recognize the site's code? Downloads the script
// icanhazchat.com is using now and looks for everything page.js needs in it
// (src/sitenames.js). Run it when something in a room stops working, or when
// the site has changed:
//
//   npm run check:site
//   node scripts/check-site.js saved-script.js      (a saved copy instead)
//
// Only reads public files; nothing about you or the extension is sent.
'use strict';

const fs = require('fs');
const { resolve, STEPS } = require('../src/sitenames.js');

const SITE = 'https://www.icanhazchat.com/';

// { name: source } for the functions in a script.
function functionsIn(script) {
    const out = {};
    for (const m of script.matchAll(/(?<![\w$.])function ([\w$]+)\(/g)) {
        const end = Math.min(script.length, m.index + 60000);
        let depth = 0;
        let i = script.indexOf('{', m.index);
        for (; i < end; i++) {
            if (script[i] === '{') { depth++; }
            if (script[i] === '}' && !--depth) { break; }
        }
        // Repeats: the last one wins, as in the browser.
        out[m[1]] = script.slice(m.index, i + 1);
    }
    return out;
}

async function get(url) {
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok) { throw new Error(`${url} answered ${r.status}`); }
    return r.text();
}

async function main() {
    let name = process.argv[2];
    let script;
    if (name) {
        script = fs.readFileSync(name, 'utf8');
    } else {
        name = (/scripts\d+\.js/.exec(await get(SITE + 'chat')) || [])[0];
        if (!name) { throw new Error("couldn't find the site's script on its room page"); }
        script = await get(SITE + name);
    }
    const { missing } = resolve(functionsIn(script));
    if (missing.length) {
        console.log(`${name}: not recognized: ${missing.join(', ')}. Those features are off until src/sitenames.js is updated.`);
        process.exitCode = 1;
    } else {
        console.log(`${name}: all ${STEPS.length} recognized.`);
    }
}

module.exports = { functionsIn };
if (require.main === module) {
    main().catch(e => { console.error(e.message); process.exitCode = 1; });
}
