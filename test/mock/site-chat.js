// The site's chat scroll/focus functions, transcribed from scripts121226.js
// (de-minified, side effects not needed for the tests dropped). Top-level
// declarations so they're globals, exactly as on the real site.
/* eslint-disable no-var */
var dw = { fp: null, fq: null, eo: 1, en: '', hd: false };

function as() { if (dw.fv) { dw.fv.focus(); } }

function scrollOff() {
    if (!dw.eq) { return; }
    if (!dw.fv) { dw.fv = document.getElementById('txtMsg'); }
    as();
    dw.eq = 0;
}

function cT(b) {
    if (b === 'undefined') { b = 1; }   // sic: the site compares to the string
    if (b) { as(); }
    dw.eq = 1;
    dw.ep = '';
}

function onChatHistoryScroll() {
    if (dw.fu === null) { dw.fu = document.getElementById('txt'); }
    if (dw.fu.scrollTop < dw.fu.scrollHeight - 450) {
        if (dw.eq) { dw.hd = !dw.fu.scrollTop; scrollOff(); }
    } else if (!dw.eq) {
        cT();
    }
}

dw.fv = document.getElementById('txtMsg');
