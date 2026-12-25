'use strict';
const $=id=>document.getElementById(id);
const icons={
  plus:'M12 5v14M5 12h14', history:'M3 5v5h5M3 10a9 9 0 1 1 2.5 8M12 7v5l3 2',
  pulse:'M1 12h5l3-9 4 18 3-13 3 4h4',play:'M6 3L21 12 6 21Z',pause:'M5 4h4v16H5zM15 4h4v16h-4z',
  prev:'M20 4L8 12l12 8zM4 4h2v16H4z',next:'M4 4l12 8L4 20zM18 4h2v16h-2z',stop:'M5 5h14v14H5z',
  queue:'M3 5h17M3 11h11M3 17h7M17 19V9l5-1M17 19a3 2 0 1 1-6 0 3 2 0 1 1 6 0',
  tune:'M3 6h3m4 0h11M3 12h11m4 0h3M3 18h5m4 0h9M8 4a2 2 0 1 1 0 4 2 2 0 1 1 0-4M16 10a2 2 0 1 1 0 4 2 2 0 1 1 0-4M10 16a2 2 0 1 1 0 4 2 2 0 1 1 0-4',
  info:'M12 2a10 10 0 1 1 0 20 10 10 0 1 1 0-20M12 11v5M12 7v.5',
  lock:'M6 9h12q2 0 2 2v9H4v-9q0-2 2-2zM8 9V6a4 4 0 0 1 8 0v3M12 13v3',
  close:'M5 5l14 14M19 5L5 19', loop:'M3 12V9a4 4 0 0 1 4-4h13l-3-3m3 3-3 3M21 12v3a4 4 0 0 1-4 4H4l3 3m-3-3 3-3',
  shuffle:'M3 5h2c7 0 7 14 14 14h2l-3-3m3 3-3 3M3 19h2c3 0 4-2 5-4m4-6c2-3 3-4 6-4h1l-3-3m3 3-3 3',
  bars:'M4 10v5m5-10v14m5-12v10m5-7v4',download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5'
};
icons.one=icons.loop+'M11 11l2-2v6';
function icon(name){
  const el=document.createElement('i'),fill=['play','pause','next','prev','stop'].includes(name);
  el.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="'+(fill?'currentColor':'none')+'" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="'+(fill?1.1:1.9)+'" d="'+icons[name]+'"/></svg>';
  return el;
}
document.querySelectorAll('i[data-icon]').forEach(el=>el.replaceWith(icon(el.dataset.icon)));
document.querySelectorAll('[data-close]').forEach(el=>el.onclick=()=>el.closest('dialog').close());
const audio=$('audio'),order=new PlayOrder(),control=new Tempo();
const modes=['单曲循环','列表循环','随机播放'], fixedBeats=1, defaultPrefs={policy:-1,mode:0,awake:true,delay:0,rate:168,active:'',id:'',lists:[]};
const native=window.webkit?.messageHandlers?.stride;
const state=Object.assign({},defaultPrefs);
try{Object.assign(state,JSON.parse(localStorage.getItem('stride-3')||'{}'))}catch{}
delete state.grid; // Ignore the retired v3 detector preference, even if explicitly set to adaptive.
const hasMotion=!!native||(window.isSecureContext&&!!window.DeviceMotionEvent);
const hasWake=!!native||!!navigator.wakeLock;
let db,tracks=[],url=null,active=false,loading=false,unlocked=false,wake,toastTimer,source='manual',routeSeq=0;
let motion=new Motion(),reading=null,trace=null,begin=0,elapsed=0,lastTick=-500,preparing=false,rec=null,calibrating=false;
let scope=new ScopeTrace(),scopeFrame=0;
let samples=[],actions=[],notes=[],prevClock=null,prevAction=0,lastStep=0,graphicTime=0,seekDrag=false;
const text=(id,v)=>{if($(id).textContent!==String(v))$(id).textContent=v};
const format=x=>new Date(Math.min(86399,Math.max(0,Number(x)||0))*1000).toISOString().slice(x>=3600?11:14,19);
const fmt=x=>x?Number(x.toFixed(1)).toString():'—';
const track=()=>tracks.find(t=>t.id===state.id);
const items=()=>state.lists.find(l=>l.id===state.active)?.ids||tracks.map(t=>t.id);
function elem(tag,str,cls){const e=document.createElement(tag);if(str!=null)e.textContent=str;if(cls)e.className=cls;return e}
function button(str,fn,cls){const b=elem('button',str,cls);b.onclick=fn;return b}
function toast(msg){text('notice',msg);$('notice').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('notice').hidden=true,4000)}
function save(){try{localStorage.setItem('stride-3',JSON.stringify(state))}catch{toast('浏览器阻止了设置保存')}}
function fillRange(el){el.style.setProperty('--progress',100*(el.value-el.min)/(el.max-el.min)+'%')}
function sheet(title,...els){text('sheetTitle',title);$('body').replaceChildren(...els);$('sheet').showModal()}
function openDB(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('stridepulse3',1);
    req.onupgradeneeded=()=>{for(const s of ['tracks','files','records'])req.result.createObjectStore(s)};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
}
function read(table,key){
  return new Promise((resolve,reject)=>{
    const store=db.transaction(table).objectStore(table),req=key?store.get(key):store.getAll();
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
}
function write(data,key,partial=null){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(Object.keys(data),'readwrite');
    if(partial)tx.objectStore('files').delete(partial);
    for(const [table,obj] of Object.entries(data))tx.objectStore(table).put(obj,key);
    tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error);
  });
}
const handle=()=>Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);
function runScan(input,hz){
  if(!window.Worker)return Promise.resolve(analyse(input,hz));
  return new Promise((resolve,reject)=>{
    const code='onmessage=e=>postMessage(('+analyse.toString()+')(e.data.input,e.data.hz));';
    const href=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
    let worker;
    function end(){worker?.terminate();URL.revokeObjectURL(href)}
    try{
      worker=new Worker(href);
      worker.onmessage=e=>{end();resolve(e.data)};
      worker.onerror=e=>{end();reject(new Error('节拍分析线程不可用'))};
      worker.postMessage({input,hz},[input.buffer]);
    }catch{end();resolve(analyse(input,hz))}
  });
}
async function analyseFile(file){
  if(file.size>500*1024*1024)throw new Error('单曲超过 500 MB');
  const ctx=new (window.AudioContext||window.webkitAudioContext)();
  try{
    const pcm=await ctx.decodeAudioData(await file.arrayBuffer());
    const levels=waveform(pcm.getChannelData(0));
    const input=new Float32Array(Math.min(pcm.length,Math.floor(pcm.sampleRate/100)*18000));
    for(let i=0;i<pcm.numberOfChannels;i++){
      const channel=pcm.getChannelData(i);
      for(let j=0;j<input.length;j++)input[j]+=channel[j]/pcm.numberOfChannels;
    }
    return {...await runScan(input,pcm.sampleRate),duration:pcm.duration,levels};
  }finally{ctx.close().catch(()=>{})}
}
async function storeTrack(file,title,id=handle(),created=Date.now(),grid=null,partial=null){
  const info=grid||await analyseFile(file);
  const t={...info,id,title,detected:info.bpm,original:info.offset,created};
  if(db)await write({tracks:t,files:file},id,partial);
  else t.temp=file;
  tracks.push(t);
  return t;
}
async function presetPresent(p){
  if(tracks.some(t=>t.id===p.id))return true;
  // Preserve the ID, playlists and tempo edits of an identical manual import.
  if(!p.sha256||!crypto.subtle||!p.info)return false;
  for(const t of tracks){
    if(Math.abs(t.duration-p.info.duration)>.5)continue;
    const file=t.temp||await read('files',t.id);
    if(file?.size===p.size&&await fileHash(file)===p.sha256)return true;
  }
  return false;
}
const downloads=new Map();
function sizeLabel(n){
  return n>=1e6?(n/1e6).toFixed(2)+' MB':Math.floor(n/1000)+' KB';
}
function transferPanel(){
  const empty=!track()&&downloads.size>0;
  $('downloads').hidden=!downloads.size;
  $('player').classList.toggle('waiting',empty);
  if(empty){
    const pending=[...downloads.values()].some(v=>v.busy);
    text('title',pending?'正在准备音乐':'内置歌曲未下载');
    text('metadata',pending?'任意一首下载完成即可播放':'可以重试或导入本地歌曲');
  }
}
function queuePreset(p){
  const el=elem('div',null,'transfer'),heading=elem('div',null,'transferHead');
  const name=elem('strong',p.title),status=elem('span'),amount=elem('small');
  const meter=elem('progress'),retry=button('重试',()=>start(),'retry');
  meter.setAttribute('aria-label',p.title+' 下载进度');retry.setAttribute('aria-label','重试下载 '+p.title);
  heading.append(name,status,retry);el.append(heading,meter,amount);$('downloads').append(el);
  const entry={busy:false,failed:false};
  downloads.set(p.id,entry);
  const part=db&&p.sha256&&p.size&&crypto.subtle?'partial:'+p.id+':'+p.sha256:null;
  let lastUpdate=-Infinity,redraw,restored=false;
  function notify(n,total,label){
    // Avoid layout work on every tiny network packet during a workout.
    const now=performance.now();
    clearTimeout(redraw);
    if(label==='下载中'&&status.textContent===label&&n!==total&&now-lastUpdate<80){
      redraw=setTimeout(()=>notify(n,total,label),Math.ceil(80-(now-lastUpdate)));return;
    }
    lastUpdate=now;status.textContent=label;
    if(total){
      meter.max=total;meter.value=n;
      amount.textContent=Math.floor(100*n/total)+'%　'+sizeLabel(n)+' / '+sizeLabel(total);
    }else{
      meter.removeAttribute('value');amount.textContent=sizeLabel(n);
    }
  }
  const job=new SongDownload(p,notify,part?blob=>write({files:blob},part):null);
  async function start(){
    if(entry.busy)return;
    entry.busy=true;entry.failed=false;retry.hidden=true;el.classList.remove('failed');
    transferPanel();notify(job.received,job.total,'连接中');
    try{
      if(part&&!restored){
        restored=true;
        const old=await read('files',part).catch(()=>null);
        if(old instanceof Blob&&old.size>0&&old.size<p.size)job.reset(old);
      }
      const file=await job.start();
      job.report('保存中');
      if(!await presetPresent(p)){
        await storeTrack(file,p.title,p.id,p.created,p.info,part);
        tracks.sort((a,b)=>a.created-b.created);
        if(!state.active)order.reset();
      }
      downloads.delete(p.id);el.remove();
      // A new track must never interrupt a playing or paused track, or change a playlist.
      if(!track()&&tracks.length)await select(tracks[0].id,false);
      else renderLibrary();
    }catch(e){
      entry.failed=true;el.classList.add('failed');retry.hidden=false;
      const why=!navigator.onLine?'已离线':e.name==='QuotaExceededError'?'空间不足':
        e.name==='AbortError'?'连接超时':e.message==='integrity'?'校验失败':e.message==='size'?'下载不完整':
        /^HTTP \d+$/.test(e.message)?e.message:'连接中断';
      notify(job.received,job.total,why);
      console.warn('Preset download',p.id,e.name,e.message,job.received,job.total);
    }finally{entry.busy=false;transferPanel()}
  }
  entry.start=start;
  return start();
}
async function syncPresets(){
  const data=document.body.dataset.presets||document.documentElement.dataset.presets;
  if(native||!data)return;
  try{
    const jobs=[];
    for(const p of JSON.parse(data)){
      if(!downloads.has(p.id)&&!await presetPresent(p))jobs.push(queuePreset(p));
    }
    return Promise.all(jobs);
  }catch{toast('内置歌曲暂时无法载入，仍可使用本地曲库')}
}
window.addEventListener('online',()=>{
  for(const entry of downloads.values())if(entry.failed&&!entry.busy)entry.start();
});
async function addFiles(files){
  if(loading||active||!files.length)return;
  loading=true;$('import').disabled=true;
  const added=[],errors=[];
  for(const [i,file] of Array.from(files).entries()){
    text('progress','分析节拍 '+(i+1)+' / '+files.length+'　'+file.name);
    try{
      added.push(await storeTrack(file,file.name.replace(/\.[^.]+$/,'')));
    }catch(e){errors.push(file.name+' · '+(e.name==='QuotaExceededError'?'本地空间不足':e.message||'解码失败'))}
  }
  loading=false;$('import').disabled=false;
  if(added.length){state.active='';order.reset();await select(added[0].id,false)}
  text('progress',errors.length?errors.join(' / '):'');
  toast('已导入 '+added.length+' 首'+(errors.length?'，'+errors.length+' 首失败':''));
  renderLibrary();
}
$('import').onclick=()=>{if(active){toast('请结束本次记录后再导入');return}$('files').click()};
$('files').onchange=async e=>{const files=[...e.target.files];e.target.value='';await addFiles(files)};
for(const event of ['dragover','drop'])document.addEventListener(event,e=>{
  e.preventDefault();
  if(event==='drop'){if(active)toast('请先结束本次记录');else addFiles([...e.dataTransfer.files])}
});
function mode(){
  const k=state.mode;
  $('mode').replaceChildren(icon(['one','loop','shuffle'][k]),modes[k]);
  audio.loop=k===0||items().length<2;
  $('mode').title='当前为'+modes[k]+'，点按切换';
}
$('mode').onclick=()=>{state.mode=(state.mode+1)%3;order.reset();mode();save()};
function renderLibrary(){
  const t=track(),queue=items(),list=$('list');
  list.replaceChildren(new Option('全部歌曲',''),...state.lists.map(l=>new Option(l.name,l.id)));
  list.value=state.active;$('edit').hidden=!state.active;text('count',queue.length+' 首');
  const songs=$('songs');songs.replaceChildren();
  if(!queue.length)songs.append(elem('div','将音乐拖到这里，或点击「导入歌曲」','empty'));
  for(const id of queue){
    const song=tracks.find(o=>o.id===id);if(!song)continue;
    const activeSong=t===song;
    const b=button('',()=>{order.reset();if(!activeSong)select(id,active&&!audio.paused);else toggle()},'song'+(activeSong?' selected':''));
    b.title=song.title;
    const thumb=elem('div',null,'thumb'),info=elem('div');
    thumb.append(elem('div',null,'disc'),icon('pulse'));
    info.append(elem('strong',song.title),elem('small',fmt(song.bpm)+' BPM　·　'+format(song.duration)));
    b.append(thumb,info,icon(activeSong?'bars':'play'));songs.append(b);
  }
  mode();text('title',t?.title||'添加本地歌曲');
  $('title').title='点按修正 BPM';$('title').tabIndex=0;
  text('metadata',t?(t.bpm?fmt(t.bpm)+' BPM　·　'+(t.offset<0?'手动节奏':beatCount(t)+' 个拍点'):'点歌名设置 BPM'):'支持音频和带音轨的 MP4');
  text('length',format(t?.duration));$('seek').max=t?.duration||1;
  for(const k of ['prev','next'])$(k).disabled=queue.length<2;
  text('gridNote',!t?'导入后自动分析音乐节奏':t.offset<0?'无可靠拍点，仅跟随速度':
    '固定拍点 · 按原曲 BPM 排列，调速策略决定播放速度');
  transferPanel();drawWave();
}
function discontinuity(){
  control.reset();notes=[];prevClock=null;lastStep=performance.now();
}
async function select(id,resume){
  const token=++routeSeq;
  audio.pause();state.id=id;save();discontinuity();renderLibrary();
  if(url)URL.revokeObjectURL(url);url=null;
  audio.removeAttribute('src');audio.load();
  const t=track();if(!t)return;
  try{
    const file=t.temp||await read('files',id);
    if(token!==routeSeq)return;
    url=URL.createObjectURL(file);audio.src=url;
    audio.preservesPitch=true;audio.webkitPreservesPitch=true;audio.playbackRate=1;
    eventRow('track_'+id);
    if(resume)await audio.play();
  }catch(e){toast('请点播放继续 · '+e.message)}
}
function activate(id){
  state.active=id;order.reset();const ids=items();
  if(!ids.includes(state.id))select(ids[0],active&&!audio.paused);
  else {save();renderLibrary()}
}
function skip(dir,auto=false){
  const id=order.move(items(),state.id,state.mode,dir,auto);
  if(id)select(id,active&&(auto||!audio.paused));
}
$('list').onchange=e=>activate(e.target.value);
$('prev').onclick=()=>skip(-1);$('next').onclick=()=>skip(1);
audio.onended=()=>{if(active)skip(1,true)};
audio.onseeked=()=>{notes=[];prevClock=null;control.reset()};
audio.onerror=()=>{if(audio.getAttribute('src'))toast('浏览器无法播放该文件，请使用本地 AAC、MP3 或 WAV')};
function editList(existing){
  if(!tracks.length){toast('请先导入歌曲');return}
  const ids=existing?[...existing.ids]:[];
  text('editTitle',existing?'编辑歌单':'新建歌单');$('name').value=existing?.name||'';
  function show(){
    const choices=$('choices');choices.replaceChildren();
    for(const id of [...ids,...tracks.filter(t=>!ids.includes(t.id)).map(t=>t.id)]){
      const t=tracks.find(o=>o.id===id),row=elem('div',null,'choice'),label=elem('label'),cb=elem('input');
      cb.type='checkbox';cb.checked=ids.includes(id);label.append(cb,t.title);row.append(label);
      const idx=ids.indexOf(id);
      cb.onchange=()=>{if(cb.checked)ids.push(id);else ids.splice(idx,1);show()};
      if(idx>=0)for(const dir of [-1,1]){
        const k=idx+dir,b=button(dir<0?'↑':'↓',()=>{[ids[idx],ids[k]]=[ids[k],ids[idx]];show()});
        b.setAttribute('aria-label',(dir<0?'上移':'下移')+t.title);b.disabled=k<0||k>=ids.length;row.append(b);
      }
      choices.append(row);
    }
  }
  $('deleteList').hidden=!existing;
  $('deleteList').onclick=()=>{
    if(!confirm('删除此歌单？歌曲仍会保留在曲库。'))return;
    state.lists=state.lists.filter(l=>l!==existing);activate('');$('editor').close();
  };
  $('name').oninput=()=>$('name').setCustomValidity('');
  $('saveList').onclick=()=>{
    const name=$('name').value.trim();
    const error=!name||name==='全部歌曲'||state.lists.some(l=>l!==existing&&l.name===name)?'请输入未重复的名称':!ids.length?'至少勾选一首歌曲':'';
    $('name').setCustomValidity(error);if(error){$('name').reportValidity();return}
    const list=existing||{id:handle()};list.name=name;list.ids=ids;
    if(!existing)state.lists.push(list);activate(list.id);$('editor').close();
  };
  show();$('editor').showModal();
}
$('create').onclick=()=>editList(null);
$('edit').onclick=()=>editList(state.lists.find(l=>l.id===state.active));
$('title').onclick=()=>{
  if(!track()||active){toast('可在运动开始前修正 BPM');return}
  const t=track(),v=elem('input');v.type='number';v.min=40;v.max=300;v.step=.01;v.value=t.bpm.toFixed(2);
  async function set(restore){
    if(!restore&&(+v.value<40||+v.value>300)){v.reportValidity();return}
    t.bpm=restore?t.detected:+v.value;t.offset=restore?t.original:-1;
    if(db)await write({tracks:t},t.id);
    $('sheet').close();renderLibrary();
  }
  const row=elem('div',null,'line');
  row.append(button('恢复自动',()=>set(true)),button('保存',()=>set(false),'primary'));
  sheet('修正 BPM',v,elem('p','手动设置后仅匹配速度，恢复自动后重新使用歌曲拍点。'),row);
};
$('title').onkeydown=e=>{if(e.key==='Enter')$('title').click()};

// Accept Android's deflated session ZIP or the raw CSV. Only extract one known
// entry, bounded in both compressed and decompressed bytes, entirely on-device.
async function loadTrace(file){
  const limit=96*1024*1024;
  if(!file||file.size>limit)throw Error('请选择小于 96 MB 的运动记录');
  let data;
  if(/\.zip$/i.test(file.name)){
    const bytes=await file.arrayBuffer(),v=new DataView(bytes);
    let end=bytes.byteLength-22;
    for(;end>=0&&end>=bytes.byteLength-65557;end--)if(v.getUint32(end,true)===0x06054b50)break;
    if(end<0||v.getUint32(end,true)!==0x06054b50)throw Error('无效的 ZIP');
    const n=v.getUint16(end+10,true);
    let p=v.getUint32(end+16,true);
    for(let i=0;i<n;i++){
      if(v.getUint32(p,true)!==0x02014b50)break;
      const nl=v.getUint16(p+28,true);
      if(new TextDecoder().decode(new Uint8Array(bytes,p+46,nl))==='sensors.csv'){
        const h=v.getUint32(p+42,true),c=v.getUint32(p+20,true),method=v.getUint16(p+10,true);
        const start=h+30+v.getUint16(h+26,true)+v.getUint16(h+28,true);
        if(start+c>bytes.byteLength||v.getUint32(p+24,true)>limit)throw Error('记录过大或不完整');
        const blob=new Blob([bytes.slice(start,start+c)]);
        if(method===0)data=await blob.text();
        else{
          const stream=blob.stream().pipeThrough(new DecompressionStream('deflate-raw'));
          let count=0;const parts=[];
          const reader=stream.getReader();
          while(true){
            const r=await reader.read();if(r.done)break;
            count+=r.value.length;if(count>limit){reader.cancel();throw Error('请使用较短的记录')}
            parts.push(r.value);
          }
          data=await new Blob(parts).text();
        }
        break;
      }
      p+=46+nl+v.getUint16(p+30,true)+v.getUint16(p+32,true);
    }
  }else data=await file.text();
  if(!data?.trimStart().startsWith('us,type,x,y,z'))throw Error('请选择踏频 ZIP 或 sensors.csv');
  const rows=[];
  for(const line of data.trim().split(/\r?\n/).slice(1)){
    const [us,c,x,y,z]=line.split(','),v=[Number(us)/1000,c==='G'?1:0,+x,+y,+z];
    if((c==='G'||c==='A')&&v.every(Number.isFinite))rows.push(v);
  }
  if(rows.length<10)throw Error('没有可用的传感器样本');
  return {rows,end:rows[rows.length-1][0],i:0,rot:0,name:file.name};
}
function setSource(s){
  source=s;$('source').value=s;$('manual').hidden=s!=='manual';$('sourceNote').hidden=s==='manual';
  $('calibration').hidden=s!=='device';
  text('metricTitle',s==='manual'?'模拟步频':s==='file'?'回放频率':'动作频率');
  text('markLabel',s==='manual'?'模拟动作':s==='file'?'回放动作':'检测动作');
  text('sourceNote',s==='file'&&trace?format(trace.end/1000)+' · 换记录':'开始时授权运动传感器');
  if(!active){scope=new ScopeTrace();samples=[];notes=[];actions=[];reading=null;elapsed=0}
}
$('source').onchange=e=>{
  if(e.target.value==='file'){$('source').value=source;$('trace').click()}
  else setSource(e.target.value);
};
$('sourceNote').onclick=()=>{if(!active&&source==='file')$('trace').click()};
$('trace').onchange=async e=>{
  const f=e.target.files[0];e.target.value='';if(!f||active)return;
  loading=true;
  try{trace=await loadTrace(f);setSource('file');toast('已载入 '+trace.rows.length+' 条传感器数据')}
  catch(err){toast(err.message)}
  finally{loading=false}
};
// Keep sensor delivery and drawing independent of the three spectral searches.
// The in-page Motion still holds the recent samples for immediate fallback.
let detector=null,pending=[],inFlight=null;
function stopDetector(){
  detector?.terminate();detector=null;pending=[];inFlight=null;
}
function startDetector(){
  if(!window.Worker||native||source!=='device'||location.protocol==='file:')return;
  try{
    const w=new Worker(document.querySelector('script[src^="engine.js"]').src);
    detector=w;
    w.onerror=e=>{e.preventDefault();if(w===detector)stopDetector()};
    w.onmessage=({data})=>{
      if(w!==detector||!active)return;
      inFlight=null;
      const time=performance.now()-begin;
      if(time-data.at>350||data.at!==lastTick)return;
      acceptReading(data.result,track(),time,audio.currentTime*1000);
    };
    if(motion.windows.some(w=>w.base))w.postMessage({base:motion.windows.map(w=>w.base)});
  }catch{stopDetector()}
}
function requestReading(time){
  if(!detector)return false;
  if(inFlight!=null){
    // Allow time for a cold worker script to load. Coalesce incoming samples
    // into the next batch instead of queueing out-of-date tempo changes.
    if(time-inFlight<1800)return true;
    stopDetector();return false;
  }
  try{
    detector.postMessage({batch:pending,at:time});
    pending=[];inFlight=time;return true;
  }catch{stopDetector();return false}
}
function sample(t,x,y,z,rotation){
  if(detector)pending.push([t,x,y,z,rotation]);
  const amp=motion.sample(t,x,y,z,rotation);
  const coarse=[x,y,z].every(v=>Math.abs(v*10-Math.round(v*10))<1e-6);
  scope.push(t,amp,coarse);
  samples.push(t);
  if(source==='device'&&rec)rec.raw.push([Math.round(t*1000),x,y,z,rotation].join(','));
}
let deviceCount=0,deviceHz=0;
// Use the recent continuous part of the waveform. Chrome can suspend sensors in the background.
function updateSensorStatus(time){
  const end=samples.length-1;
  deviceHz=0;
  if(!deviceCount)return false;
  if(end<0||time-samples[end]>350){
    text('sourceNote','信号中断，请保持前台');
    return false;
  }
  let start=end;
  while(start>0&&samples[start-1]>=time-5000&&samples[start]-samples[start-1]<=350)start--;
  const span=samples[end]-samples[start];
  if(span>=500)deviceHz=Math.round(1000*(end-start)/span);
  text('sourceNote','正在采集');
  return true;
}
function deviceSample(x,y,z,g){
  if(!active||source!=='device'||![x,y,z].every(Number.isFinite))return;
  const t=performance.now()-begin;
  if(deviceCount++===0)text('sourceNote','正在采集');
  sample(t,x,y,z,g);
}
function deviceEvent(e){
  const a=e.accelerationIncludingGravity||e.acceleration,r=e.rotationRate;
  if(a)deviceSample(a.x,a.y,a.z,r?Math.hypot(r.alpha,r.beta,r.gamma)*Math.PI/180:0);
}
let motionOrigin=null;
window.strideBatch=rows=>{
  if(!active||source!=='device'||!rows.length)return;
  if(motionOrigin==null)motionOrigin=rows[rows.length-1][0]-(performance.now()-begin);
  if(!deviceCount)text('sourceNote','正在采集');
  for(const [stamp,x,y,z,rot] of rows){
    const t=stamp-motionOrigin;
    if(t>=0){deviceCount++;sample(t,x,y,z,rot)}
  }
};
async function allowMotion(){
  if(native){native.postMessage('start');return}
  if(!window.DeviceMotionEvent)throw Error('此设备无法读取运动数据，请选模拟步频或记录回放');
  if(typeof DeviceMotionEvent.requestPermission==='function'&&await DeviceMotionEvent.requestPermission()!=='granted')throw Error('运动权限未开启');
  window.addEventListener('devicemotion',deviceEvent);
}
function detach(){
  stopDetector();
  window.removeEventListener('devicemotion',deviceEvent);native?.postMessage('stop');
}
window.strideError=message=>toast(message);
function eventRow(event){
  if(rec)rec.events.push([Math.round((performance.now()-begin)*1000),event].join(','));
}
function setRunUI(){
  $('lamp').classList.toggle('on',active);
  $('stop').disabled=!active;$('source').disabled=active;$('calibrate').disabled=active;
  $('play').replaceChildren(icon(audio.paused||!active?'play':'pause'));
  $('play').setAttribute('aria-label',!active?'开始运动并播放':audio.paused?'继续播放':'暂停音乐');
}
async function toggle(){
  if(preparing)return;
  if(loading){toast('正在读取文件，请稍候');return}
  if(track()&&!url){toast('歌曲正在准备，请稍候');return}
  if(!track()||!url){$('files').click();return}
  if(active){
    try{
      if(audio.paused){await audio.play();eventRow('play')}else{audio.pause();eventRow('pause')}
    }catch{toast('无法继续播放')}
    return;
  }
  preparing=true;
  try{
    if(source==='device')await allowMotion();
    active=true;elapsed=0;deviceCount=0;deviceHz=0;motionOrigin=null;begin=performance.now();reading=null;prevAction=0;lastTick=-500;
    scope=new ScopeTrace();samples=[];actions=[];discontinuity();motion=new Motion();
    if(trace){trace.i=0;trace.rot=0}
    audio.playbackRate=1;
    rec={id:handle(),date:Date.now(),source,track:track().title,events:[],raw:[],rows:[]};
    calibrating=source==='device'&&$('calibrate').checked;eventRow(calibrating?'calibrate_begin':'start');
    if(!calibrating){startDetector();await audio.play()}
    else{audio.muted=true;await audio.play();audio.pause();audio.currentTime=0;audio.muted=false}
    if(source==='device')text('sourceNote',deviceCount?'正在采集':'等待手机信号');
    setRunUI();keepAwake();animateScope();
  }catch(err){
    audio.muted=false;active=false;detach();rec=null;setRunUI();toast(err.message||'无法播放');
  }finally{preparing=false}
}
audio.onplay=audio.onpause=setRunUI;
$('play').onclick=()=>{if(calibrating&&active){toast('空转校准中');return}toggle()};
async function finish(){
  if(!active)return;
  elapsed=performance.now()-begin;
  cancelAnimationFrame(scopeFrame);active=false;detach();audio.pause();audio.currentTime=0;audio.playbackRate=1;calibrating=false;setRunUI();eventRow('stop');
  const row=rec;rec=null;row.duration=elapsed;
  text('sourceNote',source==='file'?format(trace.end/1000)+' · 换记录':'开始时授权运动传感器');
  try{
    if(!db)throw Error();
    await write({records:row},row.id);toast('已保存 · 在记录中查看或导出');
  }catch{toast('本地存储不可用，已尝试导出记录');exportRow(row)}
}
$('stop').onclick=finish;
function download(name,data){
  if(native){native.postMessage({name,csv:data});return}
  const file=new Blob([data],{type:'text/csv;charset=utf-8'}),a=document.createElement('a');
  a.href=URL.createObjectURL(file);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
function exportRow(r){
  const rows=[...r.rows,...r.events].sort((a,b)=>parseInt(a)-parseInt(b));
  download('StridePulse-'+r.id+'.csv','us,event,rate,bpm,speed,lag_ms,position_ms,play_mode,beat_mode,playing,track_id\n'+rows.join('\n'));
}
$('history').onclick=async()=>{
  if(!db)return toast('此浏览器未启用本地存储');
  const records=(await read('records')).sort((a,b)=>b.date-a.date);
  const body=elem('div');
  for(const o of records){
    const block=elem('div',null,'choice'),d=elem('div');d.style.flex='1';
    d.append(elem('strong',o.track),elem('p',new Date(o.date).toLocaleString('zh-CN')+' · '+format(o.duration/1000)+' · '+({manual:'模拟',device:'传感器',file:'回放'})[o.source]));
    block.append(d,button('导出',()=>exportRow(o)));
    if(o.raw.length)block.append(button('传感器',()=>download('sensors.csv','us,type,x,y,z\n'+o.raw.map(s=>{
      const [us,x,y,z,r]=s.split(',');return us+',G,'+r+',0,0\n'+us+',A,'+[x,y,z].join(',');
    }).join('\n'))));
    body.append(block);
  }
  if(!records.length)body.append(elem('p','结束运动后会在本机保存记录。'));
  sheet('运动记录',body);
};
function acceptReading(result,t,time,pos){
  if(!active||!t||!rec)return;
  reading=result;
  if(source!=='manual'&&reading){
    const r=reading,dt=60000/r.rate;
    let first=r.impact;
    if(prevAction&&first-prevAction<1200)while(first-dt>prevAction+dt*.56)first-=dt;
    for(let p=first;p<=r.impact;p+=dt)if(p>prevAction+dt*.56)actions.push(prevAction=p);
  }
  control.update(reading,t,state.policy,pos,time,state.delay,audio.playbackRate,!audio.paused);
  rec.rows.push([Math.round(time*1000),'tick',reading?.rate?.toFixed(3)||0,t.bpm,audio.playbackRate.toFixed(5),control.lag?.toFixed(1)||'',Math.round(pos),state.mode,fixedBeats,+!audio.paused,t.id].join(','));
}
function tick(now){
  const t=track(),time=now-begin;
  if(!active||!t)return;
  elapsed=time;
  if(source==='file'){
    while(trace.i<trace.rows.length&&trace.rows[trace.i][0]<=time){
      const [at,isG,x,y,z]=trace.rows[trace.i++];
      if(isG)trace.rot=Math.hypot(x,y,z);else sample(at,x,y,z,trace.rot);
    }
    if(time>=trace.end+220){finish();return}
  }
  if(source==='device'&&!deviceCount&&time>3200){
    text('sourceNote','未收到信号，请检查权限');
    if(time>9000){finish();toast('未收到运动数据，已停止记录。可改用模拟步频。');return}
  }
  const pos=audio.currentTime*1000;
  if(calibrating&&time>=8000){
    motion.analyse(true);calibrating=false;startDetector();eventRow('calibrated');audio.play().catch(()=>toast('请点击播放'));
  }
  if(source==='manual'){
    const period=60000/state.rate;
    if(!actions.length){actions.push(time);prevAction=time}
    while(time-prevAction>=period)actions.push(prevAction+=period);
    reading={rate:state.rate,impact:prevAction,confidence:1,time};
  }
  if(time-lastTick>=350){
    lastTick=time;
    const stale=source==='device'&&!updateSensorStatus(time);
    if(stale||calibrating)acceptReading(null,t,time,pos);
    else if(source==='manual')acceptReading(reading,t,time,pos);
    else if(!requestReading(time))acceptReading(motion.analyse(),t,time,pos);
  }
  if(!audio.paused){
    const dt=Math.min(.09,(now-lastStep)/1000),delta=control.request-audio.playbackRate;
    if(Math.abs(delta)>.0002)audio.playbackRate+=Math.max(-.125*dt,Math.min(.125*dt,delta*(1-Math.exp(-dt/.118))));
    if(t.bpm&&t.offset>=0&&prevClock&&pos>prevClock.pos&&pos-prevClock.pos<1200){
      const step=60000/t.bpm;
      for(let k=Math.max(0,Math.floor((prevClock.pos-t.offset)/step)+1);t.offset+k*step<=pos;k++){
        const beat=beatAt(t,k);
        if(beat>prevClock.pos&&beat<=pos)notes.push(prevClock.time+(time-prevClock.time)*(beat-prevClock.pos)/(pos-prevClock.pos)+state.delay);
      }
    }
    if(!prevClock||pos!==prevClock.pos)prevClock={pos,time};
  }else prevClock=null;
  lastStep=now;
  for(const data of [samples,actions,notes])while(data.length&&data[0]<time-6000)data.shift();
}
function canvas(id){
  const cv=$(id),d=Math.min(window.devicePixelRatio||1,2),w=cv.clientWidth,h=cv.clientHeight;
  if(cv.width!==Math.round(w*d)||cv.height!==Math.round(h*d)){cv.width=Math.round(w*d);cv.height=Math.round(h*d)}
  const c=cv.getContext('2d');c.setTransform(d,0,0,d,0,0);c.clearRect(0,0,w,h);return [c,w,h];
}
function animateScope(){
  if(!active)return;
  drawScope();
  scopeFrame=requestAnimationFrame(animateScope);
}
function drawScope(){
  const now=active?performance.now()-begin:elapsed;
  const [c,w,h]=canvas('scope'),x=t=>w*(1-(now-t)/5000);
  c.fillStyle='#233038';
  for(let i=0;i<20;i++)c.fillRect(i*w/20,0,.7,h);
  for(let i=1;i<5;i++)c.fillRect(0,i*h/5,w,.7);
  const dots=actions.slice(),bars=notes.slice();
  if(!active&&!elapsed&&source==='manual'){
    for(let t=-170;t>-5100;t-=60000/state.rate)dots.push(t);
  }
  const curve=[];
  if(source==='manual'){
    for(let i=0;i<=w;i+=1.5){
      let y=0;
      for(const a of dots){
        const d=(i-x(a))*5000/w;
        if(d>-55&&d<240)y+=.92*Math.exp(-(d*d)/630)+.27*Math.exp(-((d-57)**2)/420)+.11*Math.exp(-((d-105)**2)/760);
      }
      curve.push([i,y]);
    }
  }else{
    let previous;
    for(const [t,value] of scope.points){
      if(t<now-5100)continue;
      curve.push([x(t),Math.min(1,value/scope.scale),previous==null||t-previous>350]);
      previous=t;
    }
  }
  const fade=c.createLinearGradient(0,h*.16,0,h);fade.addColorStop(0,'#c6fb654d');fade.addColorStop(1,'#c6fb6503');
  c.lineWidth=1.6;c.lineJoin='round';c.strokeStyle='#c6fb65';c.fillStyle=fade;
  function finishLine(left,right){
    c.stroke();c.lineTo(right,h);c.lineTo(left,h);c.closePath();c.fill();
  }
  let left,right;
  for(const [u,v,gap] of curve){
    const y=h*.92-v*h*.73;
    if(gap||left==null){
      if(left!=null)finishLine(left,right);
      c.beginPath();c.moveTo(u,y);left=u;
    }else c.lineTo(u,y);
    right=u;
  }
  if(left!=null)finishLine(left,right);
  else{c.beginPath();c.moveTo(0,h*.92);c.lineTo(w,h*.92);c.stroke()}
  for(const at of bars){
    c.fillStyle='#81d9fcb5';c.fillRect(x(at)-.8,7,1.6,h-14);c.fillStyle='#81d9fc';c.fillRect(x(at)-2.5,6,5,5);
  }
  for(const at of dots){
    c.beginPath();c.arc(x(at),h*.14,3.6,0,Math.PI*2);c.strokeStyle='#0e151a';c.stroke();c.fillStyle='#c6fb65';c.fill();
  }
  if(!active&&!elapsed&&source!=='manual'){
    c.fillStyle='#9cabaf';c.font='13px system-ui';c.textAlign='center';
    c.fillText(source==='file'?'点播放，按记录的时间回放':'开始运动后显示传感器波形',w/2,h/2);
  }
}
function drawWave(){
  const [c,w,h]=canvas('wave'),t=track(),at=seekDrag?+$('seek').value:audio.currentTime;
  const end=at/(t?.duration||1)*w;
  for(let i=0;i<w;i+=4){
    const y=t?.levels?.[Math.floor(i/w*t.levels.length)]||0,v=2+(h-3)*Math.sqrt(y/100);
    c.fillStyle=i<end?'#c6fb65':'#526069';c.fillRect(i,(h-v)/2,2.5,v);
  }
  c.fillStyle='#c6fb65';c.fillRect(end,0,2,h);
}
function display(){
  const t=track(),v=audio.playbackRate;
  text('duration',format(elapsed/1000));text('rate',source==='manual'?state.rate:reading?Math.round(reading.rate):'–');
  text('musicBpm',t?.bpm?fmt(t.bpm*v):'–');
  const at=control.lag;
  text('lag',active&&!audio.paused&&at!=null?(at>.5?'+':'')+Math.round(at):'–');
  text('speed',v.toFixed(3)+'×');
  text('status',!active?'待开始':calibrating?'空转校准中':audio.paused?'已暂停':control.status);
  text('chartHint',!active&&source==='manual'?'模拟预览':source==='device'&&active?(deviceHz||'–')+' Hz':'近 5 秒');
  if(!seekDrag){$('seek').value=audio.currentTime;text('position',format(audio.currentTime))}
  drawWave();if(!active)drawScope();
}
$('seek').oninput=e=>{seekDrag=true;text('position',format(+e.target.value));drawWave()};
$('seek').onchange=e=>{if(track())audio.currentTime=+e.target.value;seekDrag=false;eventRow('seek_'+Math.round(1000*audio.currentTime))};
function settings(){
  for(const el of document.querySelectorAll('[data-policy]')){
    el.classList.toggle('active',state.policy===+el.dataset.policy);
    el.setAttribute('aria-pressed',String(state.policy===+el.dataset.policy));
    el.onclick=()=>{state.policy=+el.dataset.policy;control.reset();settings();save()};
  }
  $('awake').disabled=!hasWake;$('awake').checked=hasWake&&state.awake;
  if(!hasWake)text('awakeLabel','屏幕常亮 · 当前不可用');
  for(const [key,id,out,unit] of [['rate','cadence','manualRate',''],['delay','delay','delayValue',' ms']]){
    const el=$(id);el.value=state[key];fillRange(el);text(out,el.value+unit);
    el.oninput=()=>{state[key]=+el.value;fillRange(el);text(out,el.value+unit);save();if(!active)display()};
  }
}
async function keepAwake(explicit=false){
  if(!hasWake)return;
  if(native){native.postMessage(state.awake?'awake':'sleep');return}
  if(!state.awake){if(wake)await wake.release();wake=null;return}
  if(document.hidden||wake&&!wake.released)return;
  try{wake=await navigator.wakeLock.request('screen')}
  catch{if(explicit)toast('浏览器没有授予屏幕常亮权限')}
}
$('awake').onchange=e=>{state.awake=e.target.checked;save();keepAwake(true)};
document.addEventListener('visibilitychange',()=>keepAwake());
$('help').onclick=()=>sheet('使用说明',...[
 '点击播放开始运动并在本机记录。暂停只暂停音乐，点击结束并保存才停止记录。',
 '电脑上可拖动模拟步频，或用回放运动记录打开踏频导出的 ZIP 或 sensors.csv。模拟动作是等间隔参考信号。',
 '手机传感器需要安全来源和运动权限。波形下方显示最近 5 秒连续采样的频率。锁屏或切到后台可能中断采样，请保持页面在前台。跑步机可打开空转校准，在最初 8 秒避免触碰手机。',
 '绿色曲线按时间分段显示振动强度，平滑处理只用于显示。采样率降低时，会结合加速度和陀螺仪的共同节奏。',
 '绿点是估计的动作，蓝线是音乐拍点。正偏差表示音乐拍点较晚。若声音偏晚可增加耳机延迟补偿。',
 '逐拍优先每次动作一拍，差距过大时切换整倍或分拍。轻调最多改变 5%。音高保持由浏览器播放器实现。',
 '根据歌曲前 3 分钟估计 BPM 和首拍，后续拍点等距排列。点歌名可以手动修正 BPM。',
 '导入文件需本机浏览器支持。曲库按浏览器和网址分别保存，清理网站数据将移除本机缓存。'
].map(s=>elem('p',s)));
async function init(){
  loading=true;$('import').disabled=true;$('play').disabled=true;
  $('deviceOption').disabled=!hasMotion;
  if(!hasMotion){
    $('deviceHint').hidden=false;
    text('deviceHint',!window.isSecureContext?'HTTP 可模拟或回放，实测请用 APK 或 HTTPS。':'当前浏览器无法读取运动传感器，可使用模拟步频或记录回放。');
  }
  settings();setSource(native||navigator.maxTouchPoints>0&&hasMotion?'device':'manual');renderLibrary();setRunUI();display();
  if(location.protocol!=='file:'&&'serviceWorker' in navigator&&!native)navigator.serviceWorker.register('./sw.js').catch(()=>{});
  try{db=await openDB();tracks=await read('tracks')}
  catch{toast('本地存储不可用，本次导入只在当前页面有效')}
  tracks.sort((a,b)=>a.created-b.created);
  for(const t of tracks){delete t.delta;delete t.varying}
  for(const l of state.lists)l.ids=l.ids.filter(id=>tracks.some(t=>t.id===id));
  state.lists=state.lists.filter(l=>l.ids.length);
  if(!state.lists.some(l=>l.id===state.active))state.active='';
  if(!items().includes(state.id))state.id=items()[0]||'';
  if(state.id)await select(state.id,false);
  loading=false;$('import').disabled=false;$('play').disabled=false;
  renderLibrary();display();keepAwake();
  void syncPresets();
  window.addEventListener('resize',display);
  setInterval(()=>{const now=performance.now();if(active)tick(now);if(!document.hidden&&now-graphicTime>(active?66:600)){display();graphicTime=now}},40);
}
init();
