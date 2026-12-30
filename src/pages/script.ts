/** What the scripts of the pages under /dashboard share: the key they were opened with, escaping, numbers, links. */
export const PAGE_SCRIPT = `var key=new URLSearchParams(location.search).get('k');
var keyed=function(u){return key?u+(u.indexOf('?')<0?'?':'&')+'k='+encodeURIComponent(key):u};
var esc=function(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})};
var num=function(n){return n==null?'\\u2014':Number(n).toLocaleString('en-US')};
var link=function(u,t){return /^https:/.test(u)?'<a href="'+esc(u)+'" target="_blank" rel="noopener">'+esc(t)+'</a>':esc(t)};
document.getElementById('back').href=keyed('/dashboard');
`;
