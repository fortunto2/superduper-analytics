import { PAGE_SCRIPT } from "../pages/script";
import { PAGE_STYLE } from "../pages/style";

/** /dashboard/channels: every place we post to, how it does there and what it brought to our sites. */
export const CHANNELS_PAGE = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Channels · superduper analytics</title><link rel="icon" href="/favicon.ico">
<style>
${PAGE_STYLE}h2{font-size:15px;font-weight:600;margin:28px 0 10px}
td a{color:var(--series);text-decoration:none}
td button{appearance:none;border:0;background:none;color:inherit;font:inherit;font-weight:600;padding:0;cursor:pointer;text-align:left}
td button::before{content:"\\25B8";color:var(--muted);display:inline-block;width:16px}
td button[aria-expanded=true]::before{content:"\\25BE"}
.bars{display:block;width:158px;height:26px;margin-left:auto}
.bars rect{fill:var(--series)}.bars .none{fill:var(--grid)}.bars .hit{fill:transparent}.bars g:hover .hit{fill:color-mix(in srgb,var(--series) 18%,transparent)}
td.n .sub{white-space:nowrap}
.alive::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--muted);margin-right:6px}
.alive.week::before{background:#1f9d55}.alive.month::before{background:var(--warn)}
.tip{position:fixed;pointer-events:none;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:6px 10px;font-size:12.5px;box-shadow:0 6px 20px rgba(0,0,0,.14);z-index:9}
tr.post td{border-top:0;padding:4px 10px 4px 16px;font-size:13px}
</style>
</head><body>
<div class="wrap">
<header><h1><a href="/dashboard" id="back">superduper analytics /</a> Channels</h1>
  <div class="range" role="group" aria-label="Time range">
    <button data-d="7">7d</button><button data-d="30">30d</button><button data-d="90">90d</button><button data-d="365">1y</button>
  </div>
</header>
<div class="bar" id="bar"></div>
<div id="app"><p class="empty">Loading…</p></div>
<footer>
  Each bar is a day (7d, 30d) or a week (90d, 1y), today's on the right. <b>Posts</b> = how many came out, <b>Views</b> = what
  the posts of that day or week have collected by now. Every small chart has its own height: compare the shape between channels
  and the number for size. <b>Typical</b> = the views the next post will probably get: a weighted median, fresh posts weigh more,
  posts under two days old left out. The dot by <b>Last post</b>: green within a week, yellow within a month, grey longer.
  <b>Visits</b> and <b>actions</b> = on our sites, by the tag in the link or the referrer; the YouTube app sends no referrer, so
  only tagged links count there. A dash = the network gives no such number: X charges for reading, LinkedIn and the newsletter
  have no public one, Instagram hides the views of photos. Read once a day.
</footer>
</div>
<div class="tip" id="tip" hidden></div>
<script>
${PAGE_SCRIPT}var app=document.getElementById('app'),bar=document.getElementById('bar'),tip=document.getElementById('tip'),q=new URLSearchParams(location.search);
var rows=[],visits=null,visitsDays=0,net=q.get('network')||'',days=[7,30,90,365].indexOf(+q.get('days'))<0?30:+q.get('days'),open={},asked=0;
function bars(c,what){
  var list=c.now.bars,w=158/list.length,gap=w>8?2:1,top=Math.max.apply(null,list.map(function(b){return b[what]}));
  return '<svg class="bars" viewBox="0 0 158 26" role="img" aria-label="'+esc(c.name)+': '+num(c.now[what])+' '+what+' in the window">'+list.map(function(b,i){
    var h=b[what]?Math.max(2,b[what]/top*24):1,x=i*w,r=Math.min(2,h/2);
    return '<g data-t="'+esc((list.length===7||list.length===30?b.from:'Week of '+b.from)+': '+num(b.posts)+(b.posts===1?' post, ':' posts, ')+num(b.views)+' views')+'"><rect class="hit" x="'+x+'" y="0" width="'+w+'" height="26"/>'+
      '<rect'+(b[what]?'':' class="none"')+' x="'+(x+gap/2)+'" y="'+(26-h)+'" width="'+(w-gap)+'" height="'+h+'" rx="'+r+'"/></g>'}).join('')+'</svg>';
}
function last(at){
  var d=Math.floor((Date.now()-at)/864e5);
  return '<span class="alive '+(d<=7?'week':d<=30?'month':'')+'" title="'+new Date(at).toISOString().slice(0,10)+'">'+(d<1?'today':d+'d ago')+'</span>';
}
function table(title,list){
  if(!list.length)return '';
  var h='<h2>'+title+'</h2><div class="card"><table><thead><tr><th>Channel</th><th class="n">Followers</th><th class="n">Posts</th><th class="n">Views</th><th class="n">Typical</th><th class="n">Last post</th><th class="n">Visits'+(visitsDays<days?' ('+visitsDays+'d)':'')+'</th><th class="n">Actions</th></tr></thead><tbody>';
  list.forEach(function(c){
    var n=c.now,v=visits&&visits[c.id],id=c.network+'/'+c.name,posts=n?n.latest:[],on=open[id]&&posts.length;
    h+='<tr><td>'+(posts.length?'<button data-id="'+esc(id)+'" aria-expanded="'+!!on+'">'+esc(c.name)+'</button>':'<b>'+esc(c.name)+'</b>')+
      '<div class="sub">'+(c.url?link(c.url,c.network):esc(c.network))+(c.lang?' \\u00b7 '+esc(c.lang):'')+'</div></td>'+
      '<td class="n">'+num(n&&n.followers)+(c.gained?'<div class="sub">'+(c.gained.followers>0?'+':'')+num(c.gained.followers)+' since '+esc(c.gained.since.slice(5))+'</div>':'')+'</td>'+
      '<td class="n">'+(n?num(n.posts)+bars(c,'posts'):'\\u2014')+'</td><td class="n">'+(n?num(n.views)+bars(c,'views'):'\\u2014')+'</td><td class="n">'+num(n&&n.typical)+'</td>'+
      '<td class="n">'+(posts.length?last(posts[0].at):'\\u2014')+'</td><td class="n">'+num(v&&v.page_views)+'</td><td class="n">'+num(v&&v.goals)+'</td></tr>';
    if(on)posts.forEach(function(p){h+='<tr class="post"><td colspan="3">'+link(p.url,p.title)+'</td><td class="n">'+num(p.views)+'</td><td></td><td class="n">'+new Date(p.at).toISOString().slice(0,10)+'</td><td colspan="2"></td></tr>'});
  });
  return h+'</tbody></table></div>';
}
function draw(){
  var nets=rows.map(function(c){return c.network}).filter(function(n,i,a){return a.indexOf(n)===i}).sort();
  bar.innerHTML=[''].concat(nets).map(function(n){return '<button class="chip'+(n===net?' on':'')+'" data-n="'+esc(n)+'">'+(esc(n)||'All')+'</button>'}).join('');
  var views=function(c){return c.now?c.now.views:-1};
  var kept=rows.filter(function(c){return !net||c.network===net}).sort(function(a,b){return views(b)-views(a)});
  tip.hidden=true;
  app.innerHTML=(visits?'':'<div class="note">Visits to our sites could not be read just now; the rest is complete.</div>')+
    table('Ours',kept.filter(function(c){return c.id}))+table('We watch',kept.filter(function(c){return !c.id}));
}
function address(){q.set('days',days);if(net)q.set('network',net);else q.delete('network');history.replaceState(null,'','?'+q)}
function load(){
  document.querySelectorAll('.range button').forEach(function(b){b.setAttribute('aria-pressed',String(+b.dataset.d===days))});
  address();var mine=++asked;
  fetch(keyed('/v1/channels?days='+days)).then(function(r){if(!r.ok)throw new Error(r.status);return r.json()})
    .then(function(r){if(mine!==asked)return;rows=r.channels;visits=r.visits;visitsDays=r.visits_days;draw()})
    .catch(function(){if(mine===asked)app.innerHTML='<p class="empty">Could not read the channels.</p>'});
}
document.querySelector('.range').addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;days=+b.dataset.d;load()});
bar.addEventListener('click',function(e){var b=e.target.closest('.chip');if(!b)return;net=b.dataset.n;address();draw()});
app.addEventListener('click',function(e){var b=e.target.closest('td button');if(!b)return;var id=b.dataset.id;open[id]=!open[id];draw();
  [].forEach.call(app.querySelectorAll('td button'),function(x){if(x.dataset.id===id)x.focus()})});
app.addEventListener('mousemove',function(e){
  var g=e.target.closest('.bars g');tip.hidden=!g;if(!g)return;
  tip.textContent=g.dataset.t;tip.style.left=Math.min(e.clientX+12,innerWidth-tip.offsetWidth-8)+'px';tip.style.top=(e.clientY+16)+'px';
});
app.addEventListener('mouseleave',function(){tip.hidden=true});
load();
</script>
</body></html>
`;
