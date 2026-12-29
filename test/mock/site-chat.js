// The site's functions page.js hooks, under their minified names and in their
// minified shape, from scripts122826.js: sitenames.js finds them by that
// code, so the lines it looks for are kept as they are on the site. The chat
// ones work; the rest hand over to window.siteFakes (set by a test) and never
// reach the excerpt after the return. Top-level declarations so they're
// globals, exactly as on the real site.
/* eslint-disable */
var dC = { fB: null, fC: null, ex: 1, ew: '', ho: false, fq: 0, en: 0, eC: 1, eE: 0, eW: 1, gc: 2, fk: '336699', eU: '', eM: false, ec: 1, fF: [], fG: [], gY: [], gs: '~' };
var siteFakes = {};
function $get(id) { return document.getElementById(id); }

function as(){if(dC.fC){dC.fC.focus()}}
function setInputFocus(){if(dC.fC){dC.fC.focus()}}
function scrollOff(){if(!dC.ex){return}if(!dC.fC){dC.fC=$get("txtMsg")}as();dC.ex=0;scrollPauseCountDownCallBack()}
function scrollPauseCountDownCallBack(){var a=$get("errorMessageDiv");if(a){a.style.visibility="visible";a.innerHTML="Scrolling has been paused. &nbsp; <a href='javascript:cZ();'>(Click here to resume scrolling)</a>"}}
function hideErrorMessage(){var a=$get("errorMessageDiv");if(a){a.style.visibility="hidden";a.innerHTML=""}}
function ao(){}
function cZ(b){ao("","scrollOff","control_pause_blue.png","Pause Text Window Scrolling");if(b==="undefined"){b=1}if(b){as()}hideErrorMessage();dC.ex=1;var c=dC.ew;dC.ew="";}
function onChatHistoryScroll(){if(dC.fB===null){dC.fB=$get("txt")}if(dC.fB.scrollTop<dC.fB.scrollHeight-450){if(dC.ex){dC.ho=!dC.fB.scrollTop;scrollOff()}}else{if(!dC.ex){cZ()}}}

// Not a global here: with it page.js's settings bridge starts and the chat bar
// shows, which only some tests want (window.togglePMPrefs = window.sitePMPrefs).
var sitePMPrefs = function togglePMPrefs(){dC.fq++;if(dC.en&&dC.fq>2){dC.fq=0}if(dC.fq>3){dC.fq=0}dC.ex=1;as()};
function toggleNotifications(){dC.eC++;if(dC.eC>2){dC.eC=0}}
function toggleChatSound(){dC.eE=!dC.eE;as()}
function toggleEmoticons(){dC.eW=dC.eW?0:1;as()}
function setLineStyles(b){if(b){dC.gc++}if(dC.gc>3){dC.gc=1}as()}
function onColorSave(){return;dC.fk=$.farbtastic(pT).color.substring(1)}
function toggleCams(){dC.eM=!dC.eM||dC.eX;as()}

function bW(c,l,k,e,b){if(siteFakes.pm){return siteFakes.pm(c,l,k,e,b)}return;show_pms(0);bH(dC.gY);var i="' class='pm_convo' onscroll='onPMScroll(\""}
function bU(c){return;if(c<dC.gG){var d=$(oV);if(b===c){d.tabs({active:false})}d.tabs({active:c})}}
function cc(b){var a=b.indexOf(dC.gs);if(a>=0){b=b.substring(0,a)}return b}
function cy(a){return;c=cc(c);d=cc(d);var g=(dC.eU===c);if(g){dC.eU=d}if(dC.dF&&botNickChange!==undefined){botNickChange(c,d)}b=dC.fF.indexOf(c)}
function bn(e){return;if(dC.eM){return}if(dC.ec){dC.ei=[]}var b=dC.ec?"<video":"<object";if(d.length===1){bh(d[a])}}
function bh(r,q){return;if(!r){return}dC.fF[p]=s;dC.fG[p]=b;}
function cC(d){return;e=bh(d);if(e){botCamUp(e)}}
function cD(a){return;if(b){botCamDown(b)}}
function bb(b,f,g,c,d,e){if(siteFakes.camStart){return siteFakes.camStart(b,f,g,c,d,e)}return false;var a=dC.eh.indexOf(b);if(a>-1){dC.eh.splice(a,1)}f.innerHTML="";ba(f,g,c,d,e);as();return false}
function aT(a){return;if(document.fullscreenElement){a=0.8*screen.width}$(".cam-button").css(d,1);$(".cam-report").css(d,1)}

// What the names 1.3.11 used mean in this version: other things entirely.
// Calling bQ is how you leave the room ("You have Died of Dysentry").
window.__wrongCalls = [];
function dw(d,b,c){__wrongCalls.push("dw")}
function bQ(){__wrongCalls.push("bQ")}
function bO(){__wrongCalls.push("bO")}
function cT(a){__wrongCalls.push("cT")}

dC.fC = document.getElementById('txtMsg');
