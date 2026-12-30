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
tr.post td{border-top:0;padding:4px 10px 4px 16px;font-size:13px}
</style>
</head><body>
<div class="wrap">
<header><h1><a href="/dashboard" id="back">superduper analytics /</a> Channels</h1></header>
<div class="bar" id="bar"></div>
<div id="app"><p class="empty">Loading…</p></div>
<footer>
  Everything here is the last 30 days. <b>Views</b> = what the posts of these 30 days have collected by now; on Instagram only
  Reels count. <b>Typical</b> = the views the next post will probably get: a weighted median, fresh posts weigh more, posts under
  two days old left out. <b>Visits</b> and <b>actions</b> = on our sites, by the tag in the link or the referrer; the YouTube app
  sends no referrer, so only tagged links count there. A dash = the network gives no such number: X charges for reading,
  LinkedIn and the newsletter have no public one. Read once a day.
</footer>
</div>
<script>
${PAGE_SCRIPT}var app=document.getElementById('app'),bar=document.getElementById('bar'),rows=[],visits=null,net='',open={};
function table(title,list){
  if(!list.length)return '';
  var h='<h2>'+title+'</h2><div class="card"><table><thead><tr><th>Channel</th><th class="n">Followers</th><th class="n">Posts</th><th class="n">Views</th><th class="n">Typical</th><th class="n">Last post</th><th class="n">Visits</th><th class="n">Actions</th></tr></thead><tbody>';
  list.forEach(function(c){
    var n=c.now||{},v=visits&&visits[c.id],id=c.network+'/'+c.name,posts=n.latest||[],on=open[id]&&posts.length;
    h+='<tr><td>'+(posts.length?'<button data-id="'+esc(id)+'" aria-expanded="'+!!on+'">'+esc(c.name)+'</button>':'<b>'+esc(c.name)+'</b>')+
      '<div class="sub">'+(c.url?link(c.url,c.network):esc(c.network))+(c.lang?' \\u00b7 '+esc(c.lang):'')+'</div></td>'+
      '<td class="n">'+num(n.followers)+(c.gained?'<div class="sub">'+(c.gained.followers>0?'+':'')+num(c.gained.followers)+' since '+esc(c.gained.since.slice(5))+'</div>':'')+'</td>'+
      '<td class="n">'+num(n.month_posts)+'</td><td class="n">'+num(n.month_views)+'</td><td class="n">'+num(n.typical)+'</td>'+
      '<td class="n">'+(posts.length?esc(posts[0].at):'\\u2014')+'</td><td class="n">'+num(v&&v.page_views)+'</td><td class="n">'+num(v&&v.goals)+'</td></tr>';
    if(on)posts.forEach(function(p){h+='<tr class="post"><td colspan="3">'+link(p.url,p.title)+'</td><td class="n">'+num(p.views)+'</td><td></td><td class="n">'+esc(p.at)+'</td><td colspan="2"></td></tr>'});
  });
  return h+'</tbody></table></div>';
}
function draw(){
  var nets=rows.map(function(c){return c.network}).filter(function(n,i,a){return a.indexOf(n)===i});
  bar.innerHTML=[''].concat(nets).map(function(n){return '<button class="chip'+(n===net?' on':'')+'" data-n="'+esc(n)+'">'+(esc(n)||'All')+'</button>'}).join('');
  var kept=rows.filter(function(c){return !net||c.network===net}).sort(function(a,b){return((b.now||{month_views:-1}).month_views)-((a.now||{month_views:-1}).month_views)});
  app.innerHTML=(visits?'':'<div class="note">Visits to our sites could not be read just now; the rest is complete.</div>')+
    table('Ours',kept.filter(function(c){return c.id}))+table('We watch',kept.filter(function(c){return !c.id}));
}
bar.addEventListener('click',function(e){var b=e.target.closest('.chip');if(!b)return;net=b.dataset.n;draw()});
app.addEventListener('click',function(e){var b=e.target.closest('td button');if(!b)return;var id=b.dataset.id;open[id]=!open[id];draw();
  [].forEach.call(app.querySelectorAll('td button'),function(x){if(x.dataset.id===id)x.focus()})});
fetch(keyed('/v1/channels')).then(function(r){if(!r.ok)throw new Error(r.status);return r.json()})
  .then(function(r){rows=r.channels;visits=r.visits;draw()})
  .catch(function(){app.innerHTML='<p class="empty">Could not read the channels.</p>'});
</script>
</body></html>
`;
