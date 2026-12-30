import { PAGE_STYLE } from "../pages/style";
import { STAGES } from "./store";

/** /dashboard/creators: the channels we watch, then every creator with where the talk with them stands. */
export const CREATORS_PAGE = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Creators · superduper analytics</title><link rel="icon" href="/favicon.ico">
<style>
${PAGE_STYLE}h2{font-size:15px;font-weight:600;margin:28px 0 10px}
td a{color:var(--series);text-decoration:none}
th button{appearance:none;border:0;background:none;color:inherit;font:inherit;padding:0;cursor:pointer}
.st{--c:var(--muted)}.st-sent{--c:var(--series)}.st-drafted{--c:#8b5cf6}.st-replied{--c:var(--warn)}.st-agreed{--c:#1f9d55}.st-dropped{--c:var(--crit)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--c);margin-right:6px}
select.st{appearance:none;font:inherit;font-size:13px;font-weight:600;color:var(--ink);cursor:pointer;padding:3px 10px;border-radius:20px;
  border:1px solid var(--c);background:color-mix(in srgb,var(--c) 20%,var(--surface))}
tr.off td{opacity:.55}
input{font:inherit;font-size:13px;padding:5px 12px;border:1px solid var(--border);border-radius:20px;background:var(--surface);color:var(--ink);margin-left:auto}
</style>
</head><body>
<div class="wrap">
<header><h1><a href="/dashboard" id="back">superduper analytics /</a> Creators</h1></header>
<div id="channels"></div>
<h2>Who we talk to</h2>
<div class="bar" id="bar"></div>
<p class="note" id="fail" role="alert" hidden></p>
<div id="app"><p class="empty">Loading…</p></div>
<footer>
  <b>Typical</b> = the views the next video will probably get: a weighted median, fresh videos weigh more,
  videos under two days old left out. <b>Views</b> of a channel = sum over its newest 50 videos.
  <b>Letter</b> = our first letter; empty means never written to. Updated once a day;
  a status you pick is saved at once. <b>Skipped</b> = not interested, nobody writes to them.
</footer>
</div>
<script>
var key=new URLSearchParams(location.search).get('k'),app=document.getElementById('app'),bar=document.getElementById('bar');
var esc=function(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})};
var num=function(n){return n==null?'\\u2014':Number(n).toLocaleString('en-US')};
var link=function(u,t){return /^https:/.test(u)?'<a href="'+esc(u)+'" target="_blank" rel="noopener">'+esc(t)+'</a>':esc(t)};
if(key)document.getElementById('back').href='/dashboard?k='+encodeURIComponent(key);
var STAGES=${JSON.stringify(STAGES)},rows=[],stage='',find='',by='stage_at',dir=-1;
var COLS=[['handle','Creator'],['stage','Status'],['stage_at','Since'],['letter_at','Letter'],['brand','For'],['verdict','Verdict'],['typical','Typical',1],['asks_usd','Asks, $',1]];
function drawChannels(list){
  if(!list.length)return;
  var h='<h2>Channels we watch</h2><div class="card"><table><thead><tr><th>Channel</th><th class="n">Followers</th><th class="n">Videos</th><th class="n">Views</th><th class="n">Since last reading</th><th class="n">Typical</th></tr></thead><tbody>';
  list.forEach(function(c){
    var past=c.history[c.history.length-2],d=past?c.views-past.views:null;
    h+='<tr><td><b>'+esc(c.name)+'</b><div class="sub">'+esc(c.network)+' \\u00b7 read '+esc(c.day)+'</div></td><td class="n">'+num(c.followers)+'</td><td class="n">'+num(c.videos)+'</td><td class="n">'+num(c.views)+'</td><td class="n">'+(d==null?'\\u2014':(d>0?'+':'')+num(d))+'</td><td class="n">'+num(c.typical)+'</td></tr>'+
      c.latest.map(function(v){return '<tr><td colspan="3">'+link(v.url,v.title)+'</td><td class="n">'+num(v.views)+'</td><td class="n sub" colspan="2">'+esc(v.at)+'</td></tr>'}).join('');
  });
  document.getElementById('channels').innerHTML=h+'</tbody></table></div>';
}
function drawBar(){
  var n={};rows.forEach(function(r){n[r.stage]=(n[r.stage]||0)+1});
  var h='<button class="chip'+(stage?'':' on')+'" data-s="">All '+rows.length+'</button>';
  Object.keys(n).sort(function(a,b){return n[b]-n[a]}).forEach(function(s){h+='<button class="chip'+(s===stage?' on':'')+'" data-s="'+esc(s)+'"><span class="dot st st-'+esc(s)+'"></span>'+esc(s)+' '+n[s]+'</button>'});
  bar.innerHTML=h+'<input id="find" placeholder="Find a creator" aria-label="Find a creator" value="'+esc(find)+'">';
}
function draw(){
  var kept=rows.filter(function(r){return(!stage||r.stage===stage)&&r.handle.toLowerCase().indexOf(find.toLowerCase())>=0}).sort(function(a,b){
    var x=a[by],y=b[by];if(x==null||y==null)return(x==null)-(y==null);return dir*(typeof x==='number'?x-y:String(x).localeCompare(String(y)))});
  if(!kept.length){app.innerHTML='<div class="card"><p class="empty">No creators here.</p></div>';return}
  app.innerHTML='<div class="card"><table><thead><tr>'+COLS.map(function(c){return '<th'+(c[2]?' class="n"':'')+'><button data-c="'+c[0]+'">'+c[1]+(by===c[0]?(dir<0?' \\u2193':' \\u2191'):'')+'</button></th>'}).join('')+'</tr></thead><tbody>'+
    kept.map(function(r){return '<tr'+(r.stage==='skipped'||r.stage==='dropped'?' class="off"':'')+'><td><b>'+esc(r.handle)+'</b><div class="sub">'+esc(r.network)+'</div></td><td><select class="st st-'+esc(r.stage)+'" data-h="'+esc(r.handle)+'" aria-label="Status of '+esc(r.handle)+'">'+STAGES.map(function(s){return '<option'+(s===r.stage?' selected':'')+'>'+s+'</option>'}).join('')+'</select></td><td>'+esc(r.stage_at)+'</td><td>'+esc(r.letter_at)+'</td><td>'+esc(r.brand)+'</td><td>'+esc(r.verdict)+'<div class="sub">'+esc(r.why)+'</div></td><td class="n">'+num(r.typical)+'</td><td class="n">'+num(r.asks_usd)+'</td></tr>'}).join('')+'</tbody></table></div>';
}
bar.addEventListener('click',function(e){var b=e.target.closest('.chip');if(!b)return;stage=b.dataset.s;drawBar();draw()});
bar.addEventListener('input',function(e){find=e.target.value;draw()});
app.addEventListener('click',function(e){var b=e.target.closest('th button');if(!b)return;dir=by===b.dataset.c?-dir:-1;by=b.dataset.c;draw()});
app.addEventListener('change',function(e){
  var s=e.target;if(!s.dataset.h)return;
  var r=rows.filter(function(x){return x.handle===s.dataset.h})[0],to=s.value;s.disabled=true;
  fetch('/v1/creators/stage'+(key?'?k='+encodeURIComponent(key):''),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({handle:r.handle,stage:to})})
    .then(function(x){if(!x.ok)throw new Error(x.status);r.stage=to;r.stage_at=new Date().toISOString().slice(0,10);document.getElementById('fail').hidden=true})
    .catch(function(){var f=document.getElementById('fail');f.textContent='Not saved: '+r.handle+' is still '+r.stage+'. Reload the page and try again.';f.hidden=false})
    .then(function(){drawBar();draw()});
});
fetch('/v1/creators'+(key?'?k='+encodeURIComponent(key):'')).then(function(r){if(!r.ok)throw new Error(r.status);return r.json()})
  .then(function(r){rows=r.creators;drawChannels(r.channels);drawBar();draw()})
  .catch(function(){app.innerHTML='<p class="empty">Could not read the creators.</p>'});
</script>
</body></html>
`;
