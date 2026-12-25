'use strict';

// Keep incomplete audio outside the playable library.
// Always validate the completed bytes before a partial download can enter the library.
async function fileHash(file){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()));
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
}

class SongDownload{
  constructor(song,notify,checkpoint){
    this.song=song;this.notify=notify;this.checkpoint=checkpoint;
    this.type=song.type||'';
    this.reset();
  }
  reset(file=null){
    this.parts=file?[file]:[];
    this.saved=this.received=file?.size||0;
    this.total=this.song.size||0;
  }
  report(status){this.notify(this.received,this.total,status)}
  get blob(){return new Blob(this.parts,{type:this.type})}
  async save(){
    if(!this.checkpoint||!this.total||!this.received||this.received>=this.total||this.saved===this.received)return;
    // Best-effort only. Failure to persist an intermediate chunk must not stop playback.
    try{await this.checkpoint(this.blob);this.saved=this.received}catch{}
  }
  async transfer(){
    const req=new AbortController();
    let timer;
    const arm=ms=>{clearTimeout(timer);timer=setTimeout(()=>req.abort(),ms)};
    arm(40000);
    try{
      const start=this.received;
      const headers=start?{Range:'bytes='+start+'-'}:{};
      const r=await fetch(this.song.src,{mode:'same-origin',signal:req.signal,headers,cache:'no-store'});
      if(!r.ok){
        if(r.status===416)this.reset();
        throw Error('HTTP '+r.status);
      }
      if(r.status===206){
        const m=/^bytes (\d+)-(\d+)\/(\d+)$/i.exec(r.headers.get('Content-Range')||'');
        if(!m||+m[1]!==start||+m[2]<start||+m[2]>=+m[3]||(this.total&&this.total!==+m[3])){
          this.reset();throw Error('range');
        }
        this.total=+m[3];
      }else{
        // A server ignoring Range sends the full file. Never append it to the prefix.
        this.reset();
        this.total=this.song.size||Number(r.headers.get('Content-Length'))||0;
      }
      this.type=this.song.type||r.headers.get('Content-Type')||'';
      this.report('下载中');
      if(r.body?.getReader){
        const reader=r.body.getReader();
        try{
          for(;;){
            // Inactivity timeout, independent of the total transfer time.
            arm(18000);
            const {done,value}=await reader.read();
            clearTimeout(timer);
            if(done)break;
            if(!value?.byteLength)continue;
            this.parts.push(value);this.received+=value.byteLength;
            if(this.total&&this.received>this.total){this.reset();throw Error('size')}
            this.report('下载中');
            if(this.received-this.saved>=768*1024)await this.save();
          }
        }finally{reader.releaseLock()}
      }else{
        const tail=await r.blob();this.parts.push(tail);this.received+=tail.size;
      }
      if(!this.received||this.total&&this.received!==this.total)throw Error('size');
    }finally{clearTimeout(timer);req.abort()}
    this.report('校验中');
    const file=this.blob;
    if(this.song.sha256&&crypto.subtle&&await fileHash(file)!==this.song.sha256){
      this.reset();throw Error('integrity');
    }
    return file;
  }
  async start(){
    if(this.received&&this.received===this.total)this.reset();
    for(let i=0;;i++){
      this.report(i?'正在重连':this.received?'恢复下载':'连接中');
      try{return await this.transfer()}
      catch(e){
        await this.save();
        if(!navigator.onLine||i>=2||/^HTTP (403|404|410)$/.test(e.message))throw e;
        this.report('等待重试 '+(i+1)+'/2');
        await new Promise(resolve=>setTimeout(resolve,i===0?850:2200));
      }
    }
  }
}
