// B站抽奖维护台 Loon 版 v0.3.6
// 原理同 Biliverse：改写「我的」页面数据塞入口，假地址返回面板，面板接口由本脚本处理。
const STORE_KEY = 'bili-lottery-maintenance-cookie';
const ENTRY_ID = 129515499;
const PANEL_URI = 'bilibili://web/general?url=' + encodeURIComponent('https://app.bilibili.com/lottery-maintenance/');
const FEATURES = 'itemOpusStyle,listOnlyfans,opusBigCover,onlyfansVote,forwardListHidden,decorationCard,commentsNewVersion,onlyfansAssetsV2,ugcDelete,onlyfansQaCard,avatarAutoTheme,sunflowerStyle,cardsEnhance,eva3CardOpus,eva3CardVideo,eva3CardComment,eva3CardUser';

function header(headers, name) {
  if (!headers) return '';
  for (const k of Object.keys(headers)) if (k.toLowerCase() === name) return headers[k] || '';
  return '';
}
function cookieVal(cookie, name) {
  const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]*)').exec(cookie || '');
  return m ? decodeURIComponent(m[1]) : '';
}
function captureCookie() {
  const cookie = header($request.headers, 'cookie');
  if (cookie && cookieVal(cookie, 'SESSDATA') && cookieVal(cookie, 'bili_jct')) {
    $persistentStore.write(cookie, STORE_KEY);
    return cookie;
  }
  return $persistentStore.read(STORE_KEY) || '';
}
function jsonResponse(obj) {
  $done({ response: { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(obj) } });
}
function http(method, url, cookie, body) {
  return new Promise((resolve, reject) => {
    const opts = { url, headers: { Cookie: cookie, Referer: 'https://www.bilibili.com/', 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' }, timeout: 15000 };
    if (body) { opts.body = body; opts.headers['Content-Type'] = 'application/json'; }
    $httpClient[method](opts, (err, resp, data) => {
      if (err) return reject(new Error(String(err)));
      try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('接口返回不是 JSON')); }
    });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hasLotteryNode(item) {
  const dyn = item && item.modules && item.modules.module_dynamic;
  if (!dyn) return false;
  const groups = [dyn.desc && dyn.desc.rich_text_nodes,
    dyn.major && dyn.major.opus && dyn.major.opus.summary && dyn.major.opus.summary.rich_text_nodes];
  return groups.some((nodes) => Array.isArray(nodes) && nodes.some((n) => n && n.type === 'RICH_TEXT_NODE_TYPE_LOTTERY'));
}
function origText(orig) {
  const dyn = orig && orig.modules && orig.modules.module_dynamic;
  if (!dyn) return '';
  const opus = dyn.major && dyn.major.opus;
  if (opus && opus.summary && opus.summary.text) return opus.summary.text;
  if (dyn.desc && dyn.desc.text) return dyn.desc.text;
  return '';
}

async function scanPage(cookie, offset) {
  const uid = cookieVal(cookie, 'DedeUserID');
  if (!uid) throw new Error('没拿到账号 ID，请先在 Safari 打开一次 B 站网页版');
  const url = 'https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/space?offset=' + encodeURIComponent(offset || '') +
    '&host_mid=' + uid + '&timezone_offset=-480&platform=web&web_location=333.1387&features=' + FEATURES;
  const res = await http('get', url, cookie);
  if (res.code !== 0) throw new Error('动态接口报错 code=' + res.code + ' ' + (res.message || ''));
  const list = (res.data && res.data.items) || [];
  const items = [];
  for (const item of list) {
    if (item.type !== 'DYNAMIC_TYPE_FORWARD' || !item.orig) continue;
    const author = (item.orig.modules && item.orig.modules.module_author && item.orig.modules.module_author.name) || '';
    const pubTs = (item.modules && item.modules.module_author && item.modules.module_author.pub_ts) || 0;
    const text = origText(item.orig);
    const lottery = hasLotteryNode(item.orig);
    let category = 'normal';
    if (lottery) category = 'checking';
    else if (/抽奖|开奖|中奖|抽[0-9一二三四五六七八九十]+[位名个]|转发抽|评论抽|抽送|福利抽|抽取|幸运观众|锦鲤/.test(text)) category = 'suspected';
    items.push({ id: item.id_str, origId: item.orig.id_str || '', author, text: text.slice(0, 200),
      drawDate: category === 'suspected' ? parseDrawDate(text, pubTs) : '',
      ageDays: pubTs ? Math.floor((Date.now() / 1000 - pubTs) / 86400) : 0,
      date: pubTs ? new Date(pubTs * 1000).toISOString().slice(0, 10) : '', lottery, category });
  }
  return { seenInPage: list.length, items, offset: (res.data && res.data.offset) || '',
    hasMore: !!(res.data && res.data.has_more && res.data.offset) };
}

async function checkStatus(cookie, origIds) {
  const results = {};
  let idx = 0;
  async function worker() {
    while (idx < origIds.length) {
      const origId = origIds[idx++];
      try {
        const r = await http('get', 'https://api.vc.bilibili.com/lottery_svr/v1/lottery_svr/lottery_notice?business_type=4&business_id=' + origId, cookie);
        if (r.code === 0 && r.data && r.data.status === 2) results[origId] = 'drawn';
        else if (r.code === 0 && r.data && r.data.status === 0) results[origId] = 'pending';
        else results[origId] = 'unknown';
      } catch (e) { results[origId] = 'unknown'; }
      await sleep(120);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker(), worker()]);
  return { results };
}


function fmtDate(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function parseDrawDate(text, pubTs) {
  if (!text) return '';
  const pub = pubTs ? new Date(pubTs * 1000) : new Date();
  const baseYear = pub.getFullYear();
  const windows = [];
  let m;
  const kw = /开奖|抽奖|公布|截止|抽取|揭晓/g;
  while ((m = kw.exec(text))) windows.push(text.slice(Math.max(0, m.index - 30), m.index + 30));
  if (!windows.length) windows.push(text);
  const festivals = { '元旦': [1, 1], '情人节': [2, 14], '妇女节': [3, 8], '劳动节': [5, 1], '五一': [5, 1],
    '儿童节': [6, 1], '七夕': null, '国庆': [10, 1], '十一': [10, 1], '双十一': [11, 11], '双11': [11, 11],
    '双十二': [12, 12], '双12': [12, 12], '圣诞': [12, 25], '跨年': [12, 31] };
  for (const w of windows) {
    let d = w.match(/(20\d{2})\s*[年.\/-]\s*(\d{1,2})\s*[月.\/-]\s*(\d{1,2})/);
    if (d) return d[1] + '-' + String(d[2]).padStart(2, '0') + '-' + String(d[3]).padStart(2, '0');
    d = w.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/);
    if (d && +d[1] >= 1 && +d[1] <= 12 && +d[2] >= 1 && +d[2] <= 31) {
      let y = baseYear;
      if (new Date(y, +d[1] - 1, +d[2]).getTime() < pub.getTime() - 86400000 * 30) y += 1;
      return y + '-' + String(d[1]).padStart(2, '0') + '-' + String(d[2]).padStart(2, '0');
    }
    d = w.match(/(?:^|[^\d])(\d{1,2})[\/.](\d{1,2})(?:[^\d]|$)/);
    if (d && +d[1] >= 1 && +d[1] <= 12 && +d[2] >= 1 && +d[2] <= 31) {
      let y = baseYear;
      if (new Date(y, +d[1] - 1, +d[2]).getTime() < pub.getTime() - 86400000 * 30) y += 1;
      return y + '-' + String(d[1]).padStart(2, '0') + '-' + String(d[2]).padStart(2, '0');
    }
    if (/今晚|今天|今日/.test(w)) return fmtDate(pub);
    if (/明天|明日/.test(w)) return fmtDate(new Date(pub.getTime() + 86400000));
    if (/后天/.test(w)) return fmtDate(new Date(pub.getTime() + 86400000 * 2));
    d = w.match(/(\d{1,2})\s*天后/);
    if (d) return fmtDate(new Date(pub.getTime() + 86400000 * (+d[1])));
    d = w.match(/下周([一二三四五六日天])/);
    if (d) {
      const target = '一二三四五六日'.indexOf(d[1] === '天' ? '日' : d[1]) + 1;
      const cur = pub.getDay() === 0 ? 7 : pub.getDay();
      return fmtDate(new Date(pub.getTime() + 86400000 * (7 - cur + target)));
    }
    for (const name of Object.keys(festivals)) {
      if (festivals[name] && w.includes(name)) {
        let y = baseYear;
        const [mm, dd] = festivals[name];
        if (new Date(y, mm - 1, dd).getTime() < pub.getTime() - 86400000 * 30) y += 1;
        return y + '-' + String(mm).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
      }
    }
  }
  return '';
}

async function checkComments(cookie, origIds) {
  const results = {};
  for (const origId of origIds) {
    try {
      const r = await http('get', 'https://api.bilibili.com/x/v2/reply/main?next=0&type=17&oid=' + origId + '&mode=2&plat=1', cookie);
      let texts = [];
      const data = r.data || {};
      if (data.top && Array.isArray(data.top.replies)) texts = texts.concat(data.top.replies.map((x) => x.content && x.content.message || ''));
      if (data.upper && data.upper.top) texts.push(data.upper.top.content && data.upper.top.content.message || '');
      if (Array.isArray(data.replies)) texts = texts.concat(data.replies.slice(0, 5).map((x) => x.content && x.content.message || ''));
      const joined = texts.join(' ');
      const drawDate = parseDrawDate(joined, 0);
      const announced = /中奖名单|恭喜.{0,10}中奖|已开奖|开奖结果|获奖名单|中奖的|幸运儿|已抽|抽完了|开完了/.test(joined);
      results[origId] = { drawDate, announced };
    } catch (e) { results[origId] = { drawDate: '', announced: false }; }
    await sleep(300);
  }
  return { results };
}

async function deleteChunk(cookie, ids) {
  const csrf = cookieVal(cookie, 'bili_jct');
  let ok = 0; const failed = []; let risk = false;
  for (let i = 0; i < ids.length; i++) { const id = ids[i];
    try {
      const r = await http('post', 'https://api.bilibili.com/x/dynamic/feed/operate/remove?platform=web&csrf=' + csrf,
        cookie, JSON.stringify({ dyn_id_str: id }));
      if (r.code === 0) ok++; else { failed.push({ id, code: r.code, message: r.message || '' });
        if (r.code === -352 || r.code === -412 || r.code === 429) risk = true; }
    } catch (e) { failed.push({ id, code: -1, message: String(e.message || e) }); }
    if (i < ids.length - 1) await sleep(500 + Math.floor(Math.random() * 300));
  }
  return { ok, failed, risk };
}

const PANEL_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<title>抽奖维护</title><style>
*{box-sizing:border-box}html,body{overflow-x:hidden;max-width:100%}
body{font-family:-apple-system,sans-serif;margin:0;padding:16px;background:#f6f7f8;color:#18191c}
h1{font-size:20px;margin:4px 0 12px}.card{background:#fff;border-radius:12px;padding:14px;margin-bottom:12px}
button{background:#00aeec;color:#fff;border:0;border-radius:8px;padding:9px 14px;font-size:15px}
button:disabled{background:#c9ccd0}button.danger{background:#fb7299}
button.ghost{background:#eef1f3;color:#18191c;padding:7px 12px;font-size:14px}
button.chip{background:#eef1f3;color:#61666d;padding:6px 12px;font-size:14px;border-radius:999px}
button.chip.on{background:#00aeec;color:#fff}
select{font-size:15px;padding:8px;border-radius:8px;border:1px solid #e3e5e7;background:#fff;color:#18191c}
#status{color:#61666d;font-size:14px;line-height:1.6;white-space:pre-wrap}
.bar{height:8px;background:#eef1f3;border-radius:999px;overflow:hidden;margin-top:10px;display:none}
.bar>div{height:100%;width:0;background:#00aeec;transition:width .3s}
.item{display:flex;gap:10px;padding:10px 0;min-width:0;border-bottom:1px solid #f1f2f3;font-size:14px;cursor:pointer}
.item:active{background:rgba(0,174,236,.08)}
.open{color:#00aeec;font-size:12px;flex:none}
.tag{flex:none;height:fit-content;padding:2px 8px;border-radius:6px;color:#fff;font-size:12px}
.drawn{background:#0077b6}.pending{background:#7fc8e8}.normal{background:#9499a0}
.unknown{background:#f5a623}.suspected{background:#b79ced}.suspected-done{background:#6d28a8}
button.chip.c-drawn{border:2px solid #0077b6}button.chip.c-pending{border:2px solid #7fc8e8}
button.chip.c-suspected{border:2px solid #8e6cc8}
.meta{color:#9499a0;font-size:12px}
.group{margin-top:12px}.group:first-child{margin-top:0}
.gtitle{font-size:13px;font-weight:600;margin-bottom:6px}
.gtitle.blue{color:#0077b6}.gtitle.purple{color:#6d28a8}.gtitle.gray{color:#61666d}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
@media(prefers-color-scheme:dark){body{background:#17181a;color:#e3e5e7}.card{background:#232427}
.item{border-color:#333}button.ghost,button.chip{background:#33363a;color:#c9ccd0}
button.chip.on{background:#00aeec;color:#fff}select{background:#232427;color:#e3e5e7;border-color:#444}
.bar{background:#33363a}}
</style></head><body>
<h1>B站抽奖维护台 v0.3.6</h1>
<div class="card">
<div class="row"><label>扫描范围</label>
<select id="range"><option value="100">最近 100 条动态</option>
<option value="300" selected>最近 300 条动态</option>
<option value="600">最近 600 条动态</option>
<option value="1200">最近 1200 条动态</option></select></div>
<div id="status" style="margin-top:10px">正在检查登录凭据…</div>
<div class="bar" id="bar"><div id="barFill"></div></div>
<div class="row" style="margin-top:12px"><button id="scan">开始扫描</button>
<button id="del" class="danger" disabled>删除勾选</button></div></div>
<div class="card" id="toolCard" style="display:none">
<div class="group"><div class="gtitle gray">全部</div>
<div class="row" id="f-all"></div></div>
<div class="group"><div class="gtitle blue">官方抽奖</div>
<div class="row" id="f-official"></div>
<div class="row" style="margin-top:8px">
<button class="ghost" data-sel="drawn">勾选已开奖</button></div></div>
<div class="group"><div class="gtitle purple">非官方抽奖</div>
<div class="row" id="f-suspected"></div>
<div class="row" style="margin-top:8px">
<button class="ghost" id="checkComments">查开奖时间</button>
<button class="ghost" data-sel="suspectedDone">勾选疑似已开奖</button>
<button class="ghost" data-sel="suspected">勾选全部疑似</button></div></div>
<div class="group"><div class="gtitle gray">普通转发</div>
<div class="row" id="f-normal"></div>
<div class="row" style="margin-top:8px">
<button class="ghost" data-sel="normal">勾选普通转发</button></div></div>
<div class="group"><div class="gtitle gray">通用</div>
<div class="row">
<button class="ghost" data-sel="visible">全选当前筛选</button>
<button class="ghost" data-sel="invert">反选</button>
<button class="ghost" data-sel="none">清空勾选</button>
</div></div></div>
<div class="card" id="listCard" style="display:none"><div id="list"></div></div>
<script>
var items=[],filter='all',statusEl=document.getElementById('status'),
scanBtn=document.getElementById('scan'),delBtn=document.getElementById('del'),
bar=document.getElementById('bar'),barFill=document.getElementById('barFill');
var names={drawn:'已开奖',pending:'未开奖·锁定',suspected:'疑似非官方',normal:'普通转发',unknown:'状态未知'};
function api(path,body){return fetch('/lottery-maintenance/api/'+path,{method:body?'POST':'GET',
headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json()})}
function setStatus(t){statusEl.textContent=t}
function progress(done,total){bar.style.display='block';
 barFill.style.width=(total?Math.min(100,Math.round(done/total*100)):0)+'%'}
function isSuspectedDone(it){return !!(it.announced||(it.drawDate&&it.drawDate<=todayStr()))}
function todayStr(){var d=new Date();return d.getFullYear()+'-'+
 String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function counts(){var c={all:items.length};items.forEach(function(i){c[i.category]=(c[i.category]||0)+1});return c}
api('status').then(function(s){
 if(s.hasCookie)setStatus('登录凭据已就绪，选好扫描范围点「开始扫描」。只删已开奖，未开奖自动锁定。');
 else setStatus('还没拿到登录凭据。请先用 Safari 打开 bilibili.com 并登录，然后回到这里重新打开面板。');
}).catch(function(e){setStatus('检查失败：'+e)});
scanBtn.onclick=function(){
 var max=+document.getElementById('range').value;
 scanBtn.disabled=true;delBtn.disabled=true;items=[];filter='all';
 document.getElementById('toolCard').style.display='none';
 document.getElementById('listCard').style.display='none';
 var seen=0,offset='';
 function page(){
  progress(seen,max);setStatus('扫描动态中…已看 '+seen+'/'+max+' 条，转发候选 '+items.length+' 条');
  api('scan-page',{offset:offset}).then(function(r){
   if(r.error)throw new Error(r.error);
   seen+=r.seenInPage;items=items.concat(r.items);offset=r.offset;
   if(r.hasMore&&seen<max&&r.seenInPage>0){page();return}
   check();
  }).catch(fail)}
 function check(){
  var cand=items.filter(function(i){return i.category==='checking'});
  var done=0;
  function chunk(){
   progress(done,cand.length);
   setStatus('确认开奖状态中…'+done+'/'+cand.length+' 条官方抽奖');
   if(done>=cand.length){finish();return}
   var part=cand.slice(done,done+40);
   api('check',{origIds:part.map(function(i){return i.origId})}).then(function(r){
    if(r.error)throw new Error(r.error);
    part.forEach(function(i){i.category=r.results[i.origId]||'unknown'});
    done+=part.length;chunk();
   }).catch(fail)}
  chunk()}
 function finish(){
  progress(1,1);scanBtn.disabled=false;
  var c=counts();
  setStatus('扫描完成。共看 '+seen+' 条动态，转发 '+(c.all||0)+' 条：已开奖 '+(c.drawn||0)+
   '，未开奖 '+(c.pending||0)+'（锁定），疑似非官方 '+(c.suspected||0)+
   '，普通转发 '+(c.normal||0)+'，状态未知 '+(c.unknown||0)+'。');
  items.forEach(function(i){i.checked=i.category==='drawn'});
  render()}
 function fail(e){scanBtn.disabled=false;bar.style.display='none';setStatus('扫描失败：'+e.message)}
 page()};
function render(){
 var c=counts();
 ['f-all','f-official','f-suspected','f-normal'].forEach(function(id){
  document.getElementById(id).innerHTML=''});
 [['all','全部','f-all'],['drawn','已开奖','f-official'],['pending','未开奖·锁定','f-official'],
  ['suspected','疑似非官方','f-suspected'],['normal','普通转发','f-normal'],
  ['unknown','状态未知','f-normal']].forEach(function(f){
  if(f[0]!=='all'&&!c[f[0]])return;
  var b=document.createElement('button');b.className='chip c-'+f[0]+(filter===f[0]?' on':'');
  b.textContent=f[1]+' '+(c[f[0]]||0);
  b.onclick=function(){filter=f[0];render()};
  document.getElementById(f[2]).appendChild(b)});
 document.getElementById('toolCard').style.display='block';
 var list=document.getElementById('list');list.innerHTML='';
 document.getElementById('listCard').style.display='block';
 items.forEach(function(it){
  if(filter!=='all'&&it.category!==filter)return;
  var d=document.createElement('div');d.className='item';
  d.innerHTML='<input type="checkbox" '+(it.checked?'checked':'')+
   (it.category==='pending'?' disabled':'')+'>'+
   '<span class="tag '+(it.category==='suspected'&&isSuspectedDone(it)?'suspected-done':it.category)+'">'+
   (it.category==='suspected'&&isSuspectedDone(it)?'疑似已开奖':names[it.category])+'</span>'+
   '<div style="flex:1;min-width:0;overflow-wrap:anywhere;word-break:break-word"><div class="meta"></div><div class="txt"></div></div>'+
   '<span class="open">查看 ›</span>';
  var meta=it.author+' · '+it.date;
  if(it.category==='suspected'){
   meta+=' · 转发'+it.ageDays+'天前';
   if(it.announced)meta+=' · 评论区已公布中奖';
   else if(it.drawDate)meta+=' · 开奖日 '+it.drawDate+(it.drawDate<=todayStr()?'（已过）':'（未到）');
   else meta+=' · 开奖日未知';
  }
  d.querySelector('.meta').textContent=meta;
  d.querySelector('.txt').textContent=it.text||'（无文字）';
  d.querySelector('input').onchange=function(e){it.checked=e.target.checked;updateDel()};
  d.onclick=function(e){if(e.target.tagName==='INPUT')return;
   window.location.href='https://t.bilibili.com/'+it.id};
  list.appendChild(d)});
 updateDel()}
document.querySelectorAll('[data-sel]').forEach(function(b){
 b.onclick=function(){var mode=b.dataset.sel;
  items.forEach(function(it){
   if(it.category==='pending'){it.checked=false;return}
   if(mode==='none')it.checked=false;
   else if(mode==='invert')it.checked=!it.checked;
   else if(mode==='visible'){if(filter==='all'||it.category===filter)it.checked=true}
   else if(mode==='suspectedDone'){
    if(it.category==='suspected'&&(it.announced||(it.drawDate&&it.drawDate<=todayStr())))it.checked=true}
   else if(it.category===mode)it.checked=true});
  render()}});
document.addEventListener('click',function(e){
 if(e.target.id!=='checkComments')return;
 var cand=items.filter(function(i){return i.category==='suspected'&&!i.drawDate&&!i.announced});
 if(!cand.length){setStatus('疑似条目都已有开奖日期，不用查评论区。');return}
 var done=0;
 function chunk(){progress(done,cand.length);
  setStatus('查评论区开奖时间…'+done+'/'+cand.length);
  if(done>=cand.length){setStatus('查完了。点「勾选疑似已开奖」可勾选已过开奖日或已公布中奖的。');render();return}
  var part=cand.slice(done,done+10);
  api('comments',{origIds:part.map(function(i){return i.origId})}).then(function(r){
   if(r.error)throw new Error(r.error);
   part.forEach(function(i){var x=r.results[i.origId]||{};
    if(x.drawDate)i.drawDate=x.drawDate;if(x.announced)i.announced=true});
   done+=part.length;chunk()})
  .catch(function(err){setStatus('查评论区失败：'+err.message)})}
 chunk()});
function selected(){return items.filter(function(i){return i.checked&&i.category!=='pending'})
 .map(function(i){return i.id})}
function updateDel(){var n=selected().length;
 delBtn.disabled=!n;delBtn.textContent='删除勾选（'+n+' 条）'}
delBtn.onclick=function(){var ids=selected();if(!ids.length)return;
 if(!confirm('确定删除勾选的 '+ids.length+' 条动态吗？删除不可恢复，未开奖的不在其中。'))return;
 delBtn.disabled=true;scanBtn.disabled=true;var done=0,ok=0,fail=0,deletedIds={};
 function next(){progress(done,ids.length);
  if(done>=ids.length){
   items=items.filter(function(i){return !deletedIds[i.id]});
   setStatus('删除完成：成功 '+ok+' 条，失败 '+fail+' 条。列表已更新，剩 '+items.length+' 条转发。');
   scanBtn.disabled=false;render();return}
  var chunk=ids.slice(done,done+1);
  setStatus('删除中 '+done+'/'+ids.length+'…保持页面打开');
  api('delete',{ids:chunk}).then(function(r){
   if(r.error){setStatus('删除中断：'+r.error);scanBtn.disabled=false;return}
   ok+=r.ok;fail+=r.failed.length;done+=chunk.length;
   if(r.ok)deletedIds[chunk[0]]=true;
   if(r.risk){progress(done,ids.length);
    items=items.filter(function(i){return !deletedIds[i.id]});render();
    setStatus('触发 B 站风控，已自动停止。成功 '+ok+' 条，失败 '+fail+' 条，剩 '+(ids.length-done)+' 条没删。过段时间再继续。');
    scanBtn.disabled=false;return}
   next()})
  .catch(function(e){setStatus('删除中断：'+e);scanBtn.disabled=false})}
 next()};
</script></body></html>`;

(async () => {
  const url = $request.url;
  try {
    if (url.includes('/x/v2/account/mine')) {
      captureCookie();
      const body = JSON.parse($response.body);
      const sections = body && body.data && body.data.sections_v2;
      if (Array.isArray(sections)) {
        for (const sec of sections) {
          if (Array.isArray(sec.items)) sec.items = sec.items.filter((i) => i.id !== ENTRY_ID && i.uri !== PANEL_URI);
        }
        let target = sections.find((s) => s.title === '更多服务');
        if (!target) { target = { title: '更多服务', items: [] }; sections.push(target); }
        if (!Array.isArray(target.items)) target.items = [];
        const settingsIdx = target.items.findIndex((i) => i.uri === 'bilibili://user_center/setting');
        target.items.splice(settingsIdx < 0 ? target.items.length : settingsIdx + 1, 0, {
          id: ENTRY_ID, title: '抽奖维护',
          icon: 'https://www.bilibili.com/favicon.ico',
          uri: PANEL_URI, common_op_item: {},
        });
      }
      return $done({ body: JSON.stringify(body) });
    }
    if (url.includes('/lottery-maintenance/api/')) {
      const cookie = captureCookie();
      if (url.includes('/api/status')) {
        return jsonResponse({ hasCookie: !!(cookie && cookieVal(cookie, 'SESSDATA')), uid: cookieVal(cookie, 'DedeUserID') });
      }
      if (!cookie) return jsonResponse({ error: '还没拿到登录凭据，请先用 Safari 打开 bilibili.com 并登录' });
      const payload = $request.body ? JSON.parse($request.body) : {};
      if (url.includes('/api/scan-page')) return jsonResponse(await scanPage(cookie, payload.offset || ''));
      if (url.includes('/api/check')) return jsonResponse(await checkStatus(cookie, (payload.origIds || []).slice(0, 40)));
      if (url.includes('/api/comments')) return jsonResponse(await checkComments(cookie, (payload.origIds || []).slice(0, 10)));
      if (url.includes('/api/delete')) return jsonResponse(await deleteChunk(cookie, (payload.ids || []).slice(0, 20)));
      return jsonResponse({ error: '未知接口' });
    }
    if (url.includes('/lottery-maintenance')) {
      captureCookie();
      return $done({ response: { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body: PANEL_HTML } });
    }
    captureCookie();
    return $done({});
  } catch (e) {
    if (url.includes('/lottery-maintenance/api/')) return jsonResponse({ error: String(e.message || e) });
    return $done({});
  }
})();
