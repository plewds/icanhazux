// Unit tests for src/sitenames.js, on the mock's excerpts of the site's code.
// For the site's real script: npm run check:site
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { resolve } = require('../src/sitenames.js');
const { functionsIn } = require('../scripts/check-site.js');

const mock = fs.readFileSync(path.join(__dirname, 'mock', 'site-chat.js'), 'utf8');

test('finds every function and setting by its code', () => {
    const { names, missing } = resolve(functionsIn(mock));
    assert.deepStrictEqual(missing, []);
    assert.strictEqual(names.S, 'dC');
    assert.strictEqual(names.pm, 'bW');
    assert.strictEqual(names.resume, 'cZ');
    assert.strictEqual(names.following, 'ex');
});

test('follows the names when they are dealt out again', () => {
    // bW ↔ bQ: the PM function takes the name of the one that kicks you.
    const swapped = mock.replace(/\b(bW|bQ|dC|dw|ex|ew)\b/g, n => ({ bW: 'bQ', bQ: 'bW', dC: 'dw', dw: 'dC', ex: 'ew', ew: 'ex' }[n]));
    const { names, missing } = resolve(functionsIn(swapped));
    assert.deepStrictEqual(missing, []);
    assert.deepStrictEqual([names.S, names.pm, names.following, names.held], ['dw', 'bQ', 'ew', 'ex']);
});

test('leaves a role unknown when nothing matches, or two things do', () => {
    const gone = functionsIn(mock.replace('show_pms(0)', 'show_pms(1)'));
    assert.strictEqual(resolve(gone).names.pm, undefined);
    assert.deepStrictEqual(resolve(gone).missing, ['pm']);
    const twice = functionsIn(mock);
    twice.zz = twice.bW.replace('function bW', 'function zz');
    assert.strictEqual(resolve(twice).names.pm, undefined);
});

test('a function named elsewhere still has to look right', () => {
    const wrong = functionsIn(mock);
    wrong.cZ = 'function cZ(a){return 1}';
    assert.strictEqual(resolve(wrong).names.resume, undefined);
});
