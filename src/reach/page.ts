import { CHART_CSS } from "../chart";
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
${PAGE_STYLE}${CHART_CSS}h2{font-size:15px;font-weight:600;margin:28px 0 10px}
td a{color:var(--series);text-decoration:none}
td button{appearance:none;border:0;background:none;color:inherit;font:inherit;font-weight:600;padding:0;cursor:pointer;text-align:left}
td button::before{content:"\\25B8";color:var(--muted);display:inline-block;width:16px}
td button[aria-expanded=true]::before{content:"\\25BE"}
.bars{display:block;width:158px;height:26px;margin-left:auto}
.bars rect{fill:var(--c,var(--series))}.bars .none{fill:var(--grid)}.bars .hit{fill:transparent}.bars g:hover .hit{fill:color-mix(in srgb,var(--c,var(--series)) 18%,transparent)}
td.n .sub{white-space:nowrap}
.alive::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--muted);margin-right:6px}
.alive.week::before{background:#1f9d55}.alive.month::before{background:var(--warn)}
.tip{opacity:1;max-width:none}
.kind{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--border);border-radius:99px;padding:1px 9px;font-size:12px;font-weight:600;white-space:nowrap}
.kind::before{content:"";width:8px;height:8px;border-radius:3px;background:var(--c)}
tr.part td{border-top:0;padding-top:2px}tr.part td:first-child{padding-left:26px}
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
  <b>YouTube</b> is split the way YouTube splits it: <b>Shorts</b> live by the swipe feed and are paid from a shared pool,
  <b>long</b> videos live by search and suggestions and are paid for the ads on them, so their numbers are never one level.
  Each bar is a day (7d, 30d) or a week (90d, 1y), today's on the right. <b>Posts</b> = how many came out, <b>Views</b> = what
  the posts of that day or week have collected by now. Every small chart has its own height: compare the shape between channels
  and the number for size. <b>Typical</b> = the views the next post will probably get: a weighted median, fresh posts weigh more,
  posts under two days old left out. The dot by <b>Last post</b>: green within a week, yellow within a month, grey longer.
  <b>Visits</b> and <b>actions</b> = on our sites, by the tag in the link or the referrer; the YouTube app sends no referrer, so
  only tagged links count there; they belong to the whole channel, so under a format filter they are a dash. A dash elsewhere = the network gives no such number: X charges for reading, LinkedIn and the newsletter
  have no public one, Instagram hides the views of photos. Read once a day.
</footer>
</div>
<div class="tip" id="tip" hidden></div>
<script>
${PAGE_SCRIPT}var app=document.getElementById('app'),bar=document.getElementById('bar'),tip=document.getElementById('tip'),q=new URLSearchParams(location.search);
var rows=[],visits=null,visitsDays=0,net=q.get('network')||'',kind=net==='youtube'&&/^(shorts|long|live)$/.test(q.get('kind'))?q.get('kind'):'',days=[7,30,90,365].indexOf(+q.get('days'))<0?30:+q.get('days'),open={},asked=0;
var KIND={shorts:['Shorts','c2'],long:['Long','c1'],live:['Live','c3']};
function pill(k){return KIND[k]?'<span class="kind '+KIND[k][1]+'">'+KIND[k][0]+'</span>':''}
function bars(c,p,what){
  var list=p.bars,w=158/list.length,gap=w>8?2:1,top=Math.max.apply(null,list.map(function(b){return b[what]}));
  return '<svg class="bars '+(KIND[p.kind]||['',''])[1]+'" viewBox="0 0 158 26" role="img" aria-label="'+esc(c.name)+' '+p.kind+': '+num(p[what])+' '+what+' in the window">'+list.map(function(b,i){
    var h=b[what]?Math.max(2,b[what]/top*24):1,x=i*w,r=Math.min(2,h/2);
    return '<g data-t="'+esc((list.length===7||list.length===30?b.from:'Week of '+b.from)+': '+num(b.posts)+(b.posts===1?' post, ':' posts, ')+num(b.views)+' views')+'"><rect class="hit" x="'+x+'" y="0" width="'+w+'" height="26"/>'+
      '<rect'+(b[what]?'':' class="none"')+' x="'+(x+gap/2)+'" y="'+(26-h)+'" width="'+(w-gap)+'" height="'+h+'" rx="'+r+'"/></g>'}).join('')+'</svg>';
}
function last(at){
  var d=Math.floor((Date.now()-at)/864e5);
  return '<span class="alive '+(d<=7?'week':d<=30?'month':'')+'" title="'+new Date(at).toISOString().slice(0,10)+'">'+(d<1?'today':d+'d ago')+'</span>';
}
function partsOf(c){return c.now?c.now.parts.filter(function(p){return !kind||p.kind===kind}):[]}
function idOf(c,p){return c.network+'/'+c.name+'/'+p.kind}
function toggle(c,p,label){return '<button data-id="'+esc(idOf(c,p))+'" aria-expanded="'+!!open[idOf(c,p)]+'">'+label+'</button>'}
function numbers(c,p){
  return '<td class="n">'+num(p.posts)+bars(c,p,'posts')+'</td><td class="n">'+num(p.views)+bars(c,p,'views')+'</td><td class="n">'+num(p.typical)+'</td><td class="n">'+last(p.latest[0].at)+'</td>';
}
function posts(c,p){
  return !open[idOf(c,p)]?'':p.latest.map(function(x){return '<tr class="post"><td colspan="3">'+link(x.url,x.title)+'</td><td class="n">'+num(x.views)+'</td><td></td><td class="n">'+new Date(x.at).toISOString().slice(0,10)+'</td><td colspan="2"></td></tr>'}).join('');
}
function table(title,list){
  if(!list.length)return '';
  var h='<h2>'+title+'</h2><div class="card"><table><thead><tr><th>Channel</th><th class="n">Followers</th><th class="n">Posts</th><th class="n">Views</th><th class="n">Typical</th><th class="n">Last post</th><th class="n">Visits'+(visitsDays<days?' ('+visitsDays+'d)':'')+'</th><th class="n">Actions</th></tr></thead><tbody>';
  list.forEach(function(c){
    var n=c.now,v=visits&&visits[c.id],parts=partsOf(c),one=parts.length===1?parts[0]:null,whole=!n||parts.length===n.parts.length;
    var sum=function(what){return parts.reduce(function(s,p){return s+p[what]},0)};
    var newest=parts.length?Math.max.apply(null,parts.map(function(p){return p.latest[0].at})):0;
    h+='<tr><td>'+(one?toggle(c,one,esc(c.name)):'<b>'+esc(c.name)+'</b>')+
      '<div class="sub">'+(c.url?link(c.url,c.network):esc(c.network))+(c.lang?' \\u00b7 '+esc(c.lang):'')+(one&&one.kind?' '+pill(one.kind):'')+'</div></td>'+
      '<td class="n">'+num(n&&n.followers)+(c.gained?'<div class="sub">'+(c.gained.followers>0?'+':'')+num(c.gained.followers)+' since '+esc(c.gained.since.slice(5))+'</div>':'')+'</td>'+
      (one?numbers(c,one):'<td class="n">'+(parts.length?num(sum('posts')):'\\u2014')+'</td><td class="n">'+(parts.length?num(sum('views')):'\\u2014')+'</td><td class="n">'+(parts.length?'':'\\u2014')+'</td><td class="n">'+(newest?last(newest):'\\u2014')+'</td>')+
      '<td class="n">'+num(whole?v&&v.page_views:null)+'</td><td class="n">'+num(whole?v&&v.goals:null)+'</td></tr>';
    if(one)h+=posts(c,one);
    else parts.forEach(function(p){h+='<tr class="part"><td>'+toggle(c,p,pill(p.kind))+'</td><td></td>'+numbers(c,p)+'<td></td><td></td></tr>'+posts(c,p)});
  });
  return h+'</tbody></table></div>';
}
function draw(){
  var nets=rows.map(function(c){return c.network}).filter(function(n,i,a){return a.indexOf(n)===i}).sort();
  var chip=function(n,k,label){return '<button class="chip'+(n===net&&k===kind?' on':'')+'" data-n="'+esc(n)+'" data-k="'+k+'">'+label+'</button>'};
  bar.innerHTML=chip('','','All')+nets.map(function(n){
    return chip(n,'',esc(n))+(n==='youtube'?Object.keys(KIND).map(function(k){return chip(n,k,'youtube '+KIND[k][0].toLowerCase())}).join(''):'')}).join('');
  var views=function(c){return c.now?partsOf(c).reduce(function(s,p){return s+p.views},0):-1};
  var kept=rows.filter(function(c){return(!net||c.network===net)&&(!kind||partsOf(c).length)}).sort(function(a,b){return views(b)-views(a)});
  tip.hidden=true;
  app.innerHTML=(visits?'':'<div class="note">Visits to our sites could not be read just now; the rest is complete.</div>')+
    table('Ours',kept.filter(function(c){return c.id}))+table('We watch',kept.filter(function(c){return !c.id}));
}
function address(){q.set('days',days);if(net)q.set('network',net);else q.delete('network');if(kind)q.set('kind',kind);else q.delete('kind');history.replaceState(null,'','?'+q)}
function load(){
  document.querySelectorAll('.range button').forEach(function(b){b.setAttribute('aria-pressed',String(+b.dataset.d===days))});
  address();var mine=++asked;
  fetch(keyed('/v1/channels?days='+days)).then(function(r){if(!r.ok)throw new Error(r.status);return r.json()})
    .then(function(r){if(mine!==asked)return;rows=r.channels;visits=r.visits;visitsDays=r.visits_days;draw()})
    .catch(function(){if(mine===asked)app.innerHTML='<p class="empty">Could not read the channels.</p>'});
}
document.querySelector('.range').addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;days=+b.dataset.d;load()});
bar.addEventListener('click',function(e){var b=e.target.closest('.chip');if(!b)return;net=b.dataset.n;kind=b.dataset.k;address();draw()});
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
