/**
 * The web snippet, served by the Worker itself at GET /sda.js.
 *
 * Serving it from here rather than copying a file into thirteen repositories means the sites
 * are edited ONCE. Every later change to how the browser reports is a deploy, not a rollout.
 * That is the whole reason it is a string in the Worker instead of a file in each project.
 *
 * Install:
 *   <script defer src="https://analytics.superduperai.co/sda.js" data-source="superduperai"></script>
 *
 * Optional attributes: `data-endpoint` to point elsewhere, `data-version` to stamp a release.
 * Custom events: `sda("signup_started", {plan: "pro"}, {seats: 3})`, or in the markup alone:
 *   <a href="…" data-sda-event="app_store_opened" data-sda-placement="hero">
 *
 * ── Why it is written the way it is ────────────────────────────────────────────────────────
 *
 * NO CLIENT STATE. No cookie, no localStorage, no sessionStorage. The `anon` id is derived at
 * the edge from IP + user agent + the UTC date (see anon.ts), so the browser is handed nothing
 * to keep and no consent banner becomes necessary. The snippet never even mentions `anon`.
 *
 * One exception, and only the visitor can make it: opening any page with `?sda=off` stores
 * `sda_off` in that site's localStorage, and from then on this browser's events go out as
 * `auto` — bots, not people, still visible when checking that the counter works. `?sda=on`
 * removes it. It exists for the owner, whose own visits were half of a small site's «people»
 * (airsignal.app, 24 Oct 2026). Storage the visitor explicitly asked for needs no consent; an
 * ordinary visit only READS the key, and writes nothing.
 *
 * NO CORS PREFLIGHT. The body goes as `text/plain` inside a Blob, which makes it a "simple
 * request" that browsers send without an OPTIONS round trip. Ingest accepts text/plain for
 * exactly this reason. A JSON content-type would double the request count and force an
 * origin allow-list into existence.
 *
 * NEVER DELAY THE PAGE. Events are buffered and flushed through `sendBeacon`, which the
 * browser delivers after the page is gone. The flush hangs off `visibilitychange`, not
 * `unload` — several browsers refuse to send beacons from `unload`.
 *
 * SPA ROUTES COUNT. `pushState` and `replaceState` are wrapped, because otherwise a
 * single-page site reports one visit and then silence forever.
 *
 * IT DECLARES AUTOMATION AND ENGAGEMENT. `navigator.webdriver` and a headless user agent are
 * sent as `auto`, which ingest folds into `ua_kind` — that catches the scrapers that DO run
 * JavaScript and would otherwise look exactly like people. A one-off `page_engaged` event
 * fires on the first scroll, pointer or key press, because loading a page is what a crawler
 * does and interacting with it is what a person does. Neither needs a new blob slot: `auto`
 * folds into an existing one and `page_engaged` is just an event name, and event names were
 * left open for exactly this.
 *
 * IT DOES NOT DECIDE WHETHER IT COUNTS. Development traffic and preview deploys are dropped at
 * the edge, not here: the beacon is a cross-origin POST, so the browser attaches `Origin` for
 * free, and the registry already knows which host each source lives on. Doing it in the browser
 * would cost every visitor bytes to carry a list that the server has anyway — and would only
 * catch the hostnames somebody remembered to name.
 *
 * IT CARRIES THE CAMPAIGN, NOT THE QUERY STRING. Three utm tags are read by name at load and
 * kept in a variable for the life of the page — including across SPA routes, where the tags are
 * gone from the URL but the visit is still the same arrival. Nothing is stored: no cookie, no
 * localStorage, so the rule that keeps the consent banner away is untouched. The rest of the
 * query string is never sent, because that is where reset tokens and email addresses live.
 *
 * A FILE LINK IS A GOAL WITHOUT MARKUP. A click on a link ending in pdf, dmg, zip and the
 * like fires `file_downloaded` with the extension as placement — no attribute needed, which
 * matters because half these downloads live inside markdown, where attributes cannot go. The
 * marked-up path wins when both apply: an explicit `data-sda-event` says what the author meant,
 * and guessing over it would be rude.
 *
 * CLICKS ARE MARKUP, NOT CODE. A `data-sda-event` attribute anywhere on the page is reported
 * on click, with `data-sda-placement` as a prop. Thirteen sites would otherwise each grow
 * their own copy of the same four-line listener, and the outbound click — the store button,
 * the signup — is the one event a landing page exists to produce. The listener captures, so a
 * handler that calls stopPropagation cannot hide a click from us, and it walks up from the
 * target, because the click always lands on the icon inside the button and never on the
 * button. It costs ~150 bytes raw and ~60 served; see the budget in the tests.
 *
 * IT DOES NOT TRUST `document.currentScript`. Host frameworks inject scripts their own way —
 * `next/script` builds the element in JavaScript — and a snippet that reads its configuration
 * from `currentScript` alone silently does nothing when it guesses wrong. The fallback finds
 * its own tag by `src`, so the same one line works in plain HTML, Astro and Next alike.
 *
 * The comments live here rather than inside the string because the string is what every
 * visitor downloads. Keeping them out is the difference between 2.2 KB and 1.5 KB.
 *
 * NO BACKSLASHES IN THE STRING. It is a template literal, so `\/` collapses to `/` before the
 * browser ever sees it. A regex written as `/…|Electron\//i` therefore shipped as
 * `/…|Electron//i` — terminating early and turning the rest into a division by `i`. The tests
 * that execute the snippet caught it; nothing else would have.
 */

/** Bumped when the served snippet changes. It is the ETag, so a stale browser revalidates
 * with a 304 instead of downloading the string again — see the /sda.js route. */
export const SNIPPET_VERSION = "11";

/** An hour: long enough to be free in practice, short enough that a fix lands the same day. */
export const SNIPPET_CACHE_SECONDS = 3600;

/**
 * A plain string, not a built artefact: there is no compile step between this repository and
 * what a visitor executes. What you read here is what runs.
 */
export const SNIPPET = `(function(w,d){
var s=d.currentScript||d.querySelector('script[data-source][src*="/sda.js"]');
var src=s&&s.dataset.source;
if(!src){console.warn("[sda] missing data-source");return}
var api=s.dataset.endpoint||"https://analytics.superduperai.co/e";
var ver=s.dataset.version||undefined;
var buf=[],timer,queued=w.sda&&w.sda.q,engaged;
var FILES=/[.](pdf|zip|dmg|exe|pkg|apk)$/i;
var nav=navigator,ua=nav.userAgent||"";
var q=new URLSearchParams(location.search),x=q.get("sda"),me;
try{var ls=localStorage;if(x=="off"||x=="on"){ls[x=="on"?"removeItem":"setItem"]("sda_off",1);alert("sda "+x+": "+location.host)}me=ls.getItem("sda_off")}catch(e){}
var auto=!!(me||nav.webdriver||/HeadlessChrome|PhantomJS|Electron/i.test(ua))||undefined;
function path(){return location.pathname||"/"}
var utm=function(){var o={},n;
["source","medium","campaign"].forEach(function(k){var v=q.get("utm_"+k);if(v){o[k]=v.slice(0,64);n=1}});
return n?o:undefined}();
function ref(){var r=d.referrer;return r.split("/")[2]!=location.host&&r||undefined}
function flush(){
if(!buf.length)return;
var body=JSON.stringify({events:buf});buf=[];clearTimeout(timer);timer=null;
try{
var blob=new Blob([body],{type:"text/plain"});
if(!(nav.sendBeacon&&nav.sendBeacon(api,blob)))throw 0
}catch(e){
try{fetch(api,{method:"POST",body:body,keepalive:true,mode:"no-cors"}).catch(function(){})}catch(e2){}
}
}
function push(name,props,metrics,error){
buf.push({source:src,platform:"web",name:name,ts:Date.now(),path:path(),referrer:ref(),version:ver,auto:auto,utm:utm,props:props,metrics:metrics,error:error});
if(buf.length>=50)return flush();
if(!timer)timer=setTimeout(flush,2000)
}
function engage(){if(engaged)return;engaged=1;push("page_engaged")}
["scroll","pointerdown","keydown"].forEach(function(e){
w.addEventListener(e,engage,{passive:true})
});
d.addEventListener("click",function(e){
var t=e.target,c=t&&t.closest&&t.closest("[data-sda-event]"),a=c&&c.dataset;
if(a)return push(a.sdaEvent,{placement:a.sdaPlacement||"unknown"});
var l=t&&t.closest&&t.closest("a[href]"),u=l&&l.getAttribute("href")||"";
var m=u.split("?")[0].match(FILES);
if(m)push("file_downloaded",{placement:m[0].slice(1)})
},true);
d.addEventListener("visibilitychange",function(){if(d.hidden)flush()});
w.addEventListener("pagehide",flush);
var seen=path();
function route(){var p=path();if(p!==seen){seen=p;engaged=0;push("page_viewed")}}
["pushState","replaceState"].forEach(function(m){
var orig=history[m];
history[m]=function(){var r=orig.apply(this,arguments);route();return r}
});
w.addEventListener("popstate",route);
var own=location.origin,allow=(s.dataset.errorsAllow||"").split(","),errs=0,eseen={};
function ours(u){if(!u)return 1;if(/extension:/.test(u))return 0;var o=u.match(/^[a-z]+:[/][/]([^/]+)/);return !o||o[0]==own||allow.indexOf(o[1])>=0}
function clean(t){return String(t||"").slice(0,3000).replace(/^( *at [^/]*[/][ -"$->@-~]*|[^ @]*( code)?@[ -"$->@-~]*)[?#][^ ]*?(:[0-9]+:[0-9]+[)]?)(?=,? |$)/gm,"$1$3").replace(/(data:([a-z0-9;][a-z0-9_/+.;= -]*)?),.*?(:[0-9]+:[0-9]+[)]?)?$/gim,"$1$3").replace(/(([/][a-z0-9][!-"$->@-~]*|[/-~])[?#](?! |$)|(['"])[?](?=[a-z0-9])|[?#&](?!<)[!-<>-~]{1,99}=).*?(?= |$)/gim,"$2$3").replace(/[a-z0-9_][a-z0-9._%+'-]{0,63}(@|%40)[a-z0-9-]+([.][a-z0-9-]+)+/gi,"<email>")}
function em(x,f){return x&&x.message?(x.name||"Error")+": "+x.message:f}
function rep(kind,msg,stack,file){
msg=clean(msg);stack=clean(stack);
var top=(stack.replace(msg,"").match(/[a-z-]+:[/][/][^ )]+/)||[])[0];
if(errs>4||!msg||msg=="Script error."||!ours(file)||!ours(top)||/extension:/.test(stack))return;
var k=kind+msg+top;if(eseen[k])return;eseen[k]=errs+=1;
push("js_error",undefined,undefined,{kind:kind,message:msg.slice(0,1000),stack:stack||undefined})
}
if(s.dataset.errors!="off"){
w.addEventListener("error",function(e){
var t=e.target,u,er=e.error;
if(t&&t.tagName){u=matchMedia(t.media||"").matches&&(t.currentSrc||t.src||t.href);return u&&rep("resource",t.tagName.toLowerCase()+" failed to load: "+u.replace(own,""),"",u)}
rep("error",em(er,e.message),er&&er.stack,e.filename)
},true);
w.addEventListener("unhandledrejection",function(e){var r=e.reason;rep("rejection",em(r,String(r)),r&&r.stack)})
}
w.sda=push;
if(queued)[].forEach.call(queued,function(a){push.apply(null,a)});
push("page_viewed")
})(window,document);
`;
