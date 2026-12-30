import { PAGE_STYLE } from "../pages/style";

/**
 * The errors page at /dashboard/errors. Reads /v1/errors and draws; one self-contained string,
 * no framework — same as the dashboard, same colour tokens.
 *
 * What it answers: what broke for people, how often (exact, last 24 h and the window), how many
 * people it hit (a lower bound from AE), since when, and the stack of the latest occurrence.
 * Bots are hidden by default: crawlers that run JavaScript throw constantly and are not who the
 * fix is for.
 */
export const ERRORS_PAGE = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Errors · superduper analytics</title><link rel="icon" href="/favicon.ico">
<style>
${PAGE_STYLE}label.bots{font-size:13px;color:var(--ink-2);margin-left:auto;display:flex;gap:6px;align-items:center}
tr.g{cursor:pointer}
tr.g:hover td{background:color-mix(in srgb,var(--series) 5%,transparent)}
.msg{font-weight:500;word-break:break-word}
.k{display:inline-block;font-size:11px;font-weight:600;border:1px solid var(--border);border-radius:4px;padding:0 5px;margin-right:6px;color:var(--ink-2)}
.new{display:inline-block;font-size:11px;font-weight:700;color:#fff;background:var(--crit);border-radius:4px;padding:0 5px;margin-right:6px}
pre{background:var(--code);border:1px solid var(--border);border-radius:8px;padding:10px 12px;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;
  white-space:pre-wrap;word-break:break-all;margin:6px 0 4px;max-height:360px;overflow:auto}
</style>
</head><body>
<div class="wrap">
<header>
  <h1><a href="/dashboard" id="back">superduper analytics /</a> Errors</h1>
  <div class="range" role="group" aria-label="Time range">
    <button data-d="1">24h</button><button data-d="7">7d</button><button data-d="30">30d</button>
  </div>
</header>
<div class="bar" id="bar"></div>
<div id="app"><p class="empty">Loading…</p></div>
<footer>
  Counts are exact (D1, not sampled) and exclude bots unless the box is ticked. <b>People</b> is a
  lower bound of distinct daily visitors from Analytics Engine, browsers only; server errors have
  none. <b>New</b> = first seen in the last 24 hours. Samples are scrubbed at the edge: no query
  strings, e-mails or tokens. Kept 30 days.
</footer>
</div>
<script>
var q=new URLSearchParams(location.search),key=q.get('k'),days=+(q.get('days')||7),source=q.get('source')||'',bots=q.get('bots')==='1';
var app=document.getElementById('app'),bar=document.getElementById('bar'),known=[];
var esc=function(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})};
if(key)document.getElementById('back').href='/dashboard?k='+encodeURIComponent(key);
function ago(t){var s=(Date.now()-t)/1e3;return s<90?Math.round(s)+'s':s<5400?Math.round(s/60)+'m':s<172800?Math.round(s/3600)+'h':Math.round(s/86400)+'d'}
function drawBar(){
  var h='<button class="chip'+(source?'':' on')+'" data-s="">All</button>';
  known.forEach(function(s){h+='<button class="chip'+(s===source?' on':'')+'" data-s="'+esc(s)+'">'+esc(s)+'</button>'});
  h+='<label class="bots"><input type="checkbox" id="bots"'+(bots?' checked':'')+'> include bots</label>';
  bar.innerHTML=h;
}
function render(r){
  r.groups.forEach(function(g){if(known.indexOf(g.source)<0)known.push(g.source)});
  if(source&&known.indexOf(source)<0)known.push(source);
  known.sort();drawBar();
  var h='';
  if(!r.people_read&&r.groups.some(function(g){return g.platform!=='server'}))
    h+='<div class="note">People could not be read from Analytics Engine; counts are complete.</div>';
  if(!r.groups.length){app.innerHTML=h+'<div class="card"><p class="empty">No errors in this window'+(source?' for '+esc(source):'')+'. </p></div>';return}
  h+='<div class="card"><table><thead><tr><th>Error</th><th>Where</th><th class="n">24h</th><th class="n">'+r.days+'d</th>'+
    '<th class="n">People</th><th class="n">Last</th><th class="n">First</th></tr></thead><tbody>';
  r.groups.forEach(function(g,i){
    h+='<tr class="g" data-i="'+i+'"><td class="msg">'+(g.new?'<span class="new">NEW</span>':'')+'<span class="k">'+esc(g.kind)+'</span>'+esc(g.message)+'</td>'+
      '<td><b>'+esc(g.source)+'</b><div class="sub">'+esc(g.path||'')+'</div></td>'+
      '<td class="n">'+g.count_24h+'</td><td class="n">'+g.count_window+'</td>'+
      '<td class="n">'+(g.people==null?'\\u2014':g.people)+'</td>'+
      '<td class="n">'+ago(g.last_seen)+'</td><td class="n">'+ago(g.first_seen)+'</td></tr>'+
      '<tr hidden id="d'+i+'"><td colspan="7"><pre>'+esc(g.stack||'(no stack)')+'</pre><div class="sub">'+
      'fingerprint <code>'+esc(g.fingerprint)+'</code> \\u00b7 '+esc(g.platform)+' \\u00b7 sample from '+esc(g.ua_kind)+
      (g.release?' \\u00b7 release '+esc(g.release):'')+' \\u00b7 last '+new Date(g.last_seen).toISOString().slice(0,16).replace('T',' ')+' UTC</div></td></tr>';
  });
  app.innerHTML=h+'</tbody></table></div>';
}
function load(){
  document.querySelectorAll('.range button').forEach(function(b){b.setAttribute('aria-pressed',String(+b.dataset.d===days))});
  var u='/v1/errors?days='+days+(source?'&source='+encodeURIComponent(source):'')+(bots?'&bots=1':'')+(key?'&k='+encodeURIComponent(key):'');
  var s=new URLSearchParams();s.set('days',days);if(source)s.set('source',source);if(bots)s.set('bots','1');if(key)s.set('k',key);
  history.replaceState(null,'','?'+s);
  fetch(u).then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
    .then(function(x){x.ok?render(x.j):app.innerHTML='<div class="note"><b>'+esc(x.j.error||'error')+'</b> '+esc(x.j.message||'')+'</div>'})
    .catch(function(){app.innerHTML='<p class="empty">Could not reach the API.</p>'});
}
app.addEventListener('click',function(e){var t=e.target.closest('tr.g');if(!t)return;var d=document.getElementById('d'+t.dataset.i);d.hidden=!d.hidden});
bar.addEventListener('click',function(e){var b=e.target.closest('.chip');if(!b)return;source=b.dataset.s;load()});
bar.addEventListener('change',function(e){if(e.target.id==='bots'){bots=e.target.checked;load()}});
document.querySelector('.range').addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;days=+b.dataset.d;load()});
drawBar();load();
</script>
</body></html>
`;
