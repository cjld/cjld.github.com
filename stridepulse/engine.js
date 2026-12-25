/* Shared with the iOS WebView. The worker only receives up to three minutes of PCM. */
'use strict';
function waveform(samples) {
  // Preserve the full song overview without sending the full recording to the DSP worker.
  const levels=new Float32Array(300),stride=Math.max(1,Math.floor(samples.length/300000));
  for(let j=0;j<samples.length;j+=stride){
    const bin=Math.floor(j*levels.length/samples.length);
    levels[bin]=Math.max(levels[bin],Math.abs(samples[j]));
  }
  const max=Math.max(.00001,...levels);
  return Array.from(levels,v=>Math.round(100*v/max));
}
function analyse(input,hz) {
  const tau=2*Math.PI,frame=Math.floor(hz/100),count=Math.min(18000,Math.floor(input.length/frame));
  const onset=new Float64Array(count);
  const prev=[0,0,0], f1=1-Math.exp(-tau*160/hz),f2=1-Math.exp(-tau*2600/hz);
  let lo=0,mid=0,total=0;
  for(let i=0;i<count;i++){
    let a=0,b=0,c=0;
    for(let j=i*frame;j<(i+1)*frame;j++){
      const v=input[j];lo+=f1*(v-lo);mid+=f2*(v-mid);
      a+=lo*lo;b+=(mid-lo)**2;c+=(v-mid)**2;
    }
    const band=[a,b,c];let u=0;
    for(let j=0;j<3;j++){
      const z=Math.log1p(band[j]*2000/frame), rise=Math.max(0,z-prev[j]);prev[j]=z;
      u+=rise*(j===2?1.3:1);
    }
    total+=onset[i]=Math.min(5,u);
  }
  const result={bpm:0,offset:-1};
  if(count<650||total<.1)return result;
  let re,im;
  function amplitude(bpm){
    const theta=tau*bpm*frame/(60*hz),c=Math.cos(theta),s=Math.sin(theta);
    let x=1,y=0;re=im=0;
    for(let i=0;i<count;i++){re+=onset[i]*x;im+=onset[i]*y;const z=x*c-y*s;y=x*s+y*c;x=z}
    return Math.hypot(re,im);
  }
  const spec=new Float64Array(4000);
  for(let i=350;i<4000;i++)spec[i]=amplitude(i*.1);
  let score=0,bpm=0;
  for(let i=720;i<=1940;i++){
    let v=(spec[i]+.64*spec[i*2]+.15*spec[i>>1])*(1-.15*Math.abs(i-1250)/680);
    if(i>1550&&spec[i>>1]>spec[i]*.56)v*=.75;
    if(v>score){score=v;bpm=i*.1}
  }
  if(score/total<.028)return result;
  let chosen=bpm,best=0;
  for(let j=-18;j<=18;j++){
    const b=bpm+j*.01,v=amplitude(b)+.64*amplitude(2*b);
    if(v>best){best=v;chosen=b}
  }
  if(Math.abs(chosen-Math.round(chosen))<.026)chosen=Math.round(chosen);
  amplitude(chosen);
  const step=60000/chosen;
  let phase=Math.atan2(im,re)/tau;
  if(phase<0)phase+=1;
  return {bpm:chosen,offset:phase*step+5};
}

class PlayOrder{
  constructor(){this.reset()}
  reset(){this.bag=[];this.past=[];this.future=[];this.first=true}
  move(items,id,mode,dir,auto=false){
    const i=items.indexOf(id);
    if(i<0||items.length<2)return items[0];
    if(mode===0&&auto)return id;
    if(mode!==2)return items[(i+dir+items.length)%items.length];
    if(dir<0){
      if(!this.past.length)return id;
      this.future.push(id);return this.past.pop();
    }
    this.past.push(id);if(this.past.length>500)this.past.shift();
    if(this.future.length)return this.future.pop();
    if(!this.bag.length){
      this.bag=items.filter(k=>!this.first||k!==id);this.first=false;
      for(let i=this.bag.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[this.bag[i],this.bag[j]]=[this.bag[j],this.bag[i]]}
      if(this.bag[this.bag.length-1]===id)this.bag.unshift(this.bag.pop());
    }
    return this.bag.pop();
  }
}
function beatCount(track){
  if(!track?.bpm||track.offset<0)return 0;
  // Count only the complete 10 ms analysis frames, as in the offline scanner.
  const end=Math.floor(track.duration*100)*10;
  return Math.max(0,1+Math.floor((end-track.offset)*track.bpm/60000));
}
function beatAt(track,k){
  return track.offset+k*(60000/track.bpm);
}
function nearestBeat(track,ms){
  if(!track?.bpm||track.offset<0)return null;
  return beatAt(track,Math.max(0,Math.round((ms-track.offset)*track.bpm/60000)));
}
class Tempo{
  constructor(){this.reset()}
  reset(){this.steps=0;this.beats=0;this.request=1;this.good=-Infinity;this.error=0;this.lag=null;this.status='等待动作'}
  update(r,track,policy,ms,now,delay,speed,playing){
    this.lag=null;
    if(!playing||!track?.bpm||!policy){
      this.reset();this.status=!playing?'已暂停':!track?.bpm?'待设置 BPM':'原速播放';return;
    }
    if(!r||!r.rate||r.confidence<.3||now-r.time>900){
      if(now-this.good<1800){this.status='短暂保持';return}
      this.reset();return;
    }
    this.good=now;
    const ratio=r.rate/track.bpm,prior=ratio*this.beats/this.steps;
    if(!((this.steps===1&&this.beats===1&&prior>=.68&&prior<=1.48)||
        (prior>=.79&&prior<=1.24&&!(ratio>.79&&ratio<1.38)))){
      let best=Infinity;
      for(const n of [1,2,3,4,5,6,8,10,12,16,-2,-3,-4]){
        const a=n<0?-n:1,b=n>0?n:1,v=ratio*b/a;
        const d=n===1&&v>=.69&&v<=1.42?0:Math.abs(Math.log(v));
        if(d<best){best=d;this.steps=a;this.beats=b}
      }
    }
    const v=ratio*this.beats/this.steps;
    let requested=v;
    const capped=policy===5&&Math.abs(v-1)>.05;
    const pos=ms-speed*(now-r.impact+delay),beat=nearestBeat(track,pos);
    if(beat!=null)this.lag=(beat-pos)/speed;
    if(!capped&&Math.abs(v-speed)<.07&&beat!=null&&r.confidence>=.46){
      const period=60000/track.bpm/this.steps;
      let diff=beat-pos;
      diff-=Math.round(diff/period)*period;
      this.error+=.68*(diff-this.error);
      requested+=Math.max(-.054,Math.min(.054,(this.error-Math.max(-7,Math.min(this.error,7)))/1800));
    }else this.error=0;
    this.request=policy===5?Math.max(.95,Math.min(1.05,requested)):Math.max(.66,Math.min(1.50,requested));
    this.status=capped?'轻调限幅':this.steps===1&&this.beats===1?'逐拍跟随':this.steps+' 次 / '+this.beats+' 拍';
  }
}

// The plot is computed once per sample on the sensor clock, never in screen pixels.
// Keep the same >=28 ms RMS blocks as Android. This never feeds the detector.
class ScopeTrace {
  constructor(){
    this.points=[];this.scale=.01;this.start=null;
  }
  push(t,impact,quantized=false){
    if(this.start==null||t-this.last>350){
      this.start=this.last=t;this.n=this.power=0;this.blocks=[];this.coarse=true;
      return;
    }
    this.coarse=this.coarse&&quantized;
    this.last=t;this.n++;this.power+=impact*impact;
    const span=t-this.start;
    if(span<28)return;
    const v=Math.sqrt(this.power/this.n),at=(this.start+t)*.5;
    this.start=t;this.power=this.n=0;
    // A centered three-block filter reduces quantization flicker. Keep the center timestamp.
    this.blocks.push([at,v]);
    if(this.blocks.length<3)return;
    const [a,b,c]=this.blocks;
    this.blocks.shift();
    this.points.push([b[0],(a[1]+2*b[1]+c[1])*.25]);
    while(this.points[0][0]<t-5200)this.points.shift();
    let peak=.0005,sum=0;
    for(const point of this.points){peak=Math.max(peak,point[1]);sum+=point[1]}
    // One 0.1 m/s² rounding step must not fill the graph on a still phone.
    const floor=this.coarse?.30:.0005;
    const target=Math.max(floor,peak*.22,Math.min(peak,sum*3.1/this.points.length));
    this.scale=Math.max(floor,target+(this.scale-target)*Math.pow(.67,span/70));
  }
}

/* Timestamps in milliseconds, acceleration m/s² and angular velocity rad/s.
 * Keep the 3.2 / 6.5 / 15 second windows separate, using the same five
 * channels and 0.5 per minute search as the Android implementation. */
class Motion {
  constructor(){
    this.rows=[];this.lock=false;this.votes=0;this.fast=0;
    this.windows=[320,650,1500].map(size=>({size,prev:0,stable:0,misses:0}));
  }
  sample(time,x,y,z,rotation=0){
    if(![time,x,y,z].every(Number.isFinite))return 0;
    if(this.last&&time-this.last[0]>350){this.last=null;this.rows=[];this.lock=false;this.votes=this.fast=this.good=0;
      for(const w of this.windows){w.prev=w.misses=w.stable=0}}
    const idx=Math.floor(time/10),impact=this.last?Math.hypot(x-this.last[1],y-this.last[2],z-this.last[3]):0;
    this.last=[time,x,y,z];
    let row=this.rows[this.rows.length-1];
    if(!row||row.i!==idx){
      row={i:idx,s:[0,0,0,0,0],n:0};this.rows.push(row);
      while(this.rows[0].i<idx-1510)this.rows.shift();
    }
    row.n++;row.s[0]+=x;row.s[1]+=y;row.s[2]+=z;row.s[3]+=impact;row.s[4]+=rotation||0;
    return impact;
  }
  search(w,calibrate){
    const a=this.rows;if(!a.length)return null;
    const last=a[a.length-1].i,n=Math.min(w.size,last-a[0].i),first=last-n;
    const slow=w.size===1500,quick=w.size===320;
    if(n<(slow?765:quick?245:380))return null;
    let ix=0;while(a[ix].i<first)ix++;
    const observed=a.length-ix-1;
    if(observed<.35*n)return null;
    const sparse=!slow&&observed<.8*n;
    const wave=Array.from({length:5},()=>new Float64Array(n)),energy=[],weight=new Float64Array(n);
    let mass=0;
    for(let i=0;i<n;i++){
      while(ix+1<a.length&&a[ix+1].i<=first+i)ix++;
      mass+=weight[i]=.62-.38*Math.cos(2*Math.PI*i/n);
      for(let c=0;c<5;c++)wave[c][i]=a[ix].s[c]/a[ix].n;
    }
    const radius=slow?153:42,prefix=new Float64Array(n+1);
    let rms=0;
    for(const values of wave){
      let e=0;
      for(let i=0;i<n;i++)prefix[i+1]=prefix[i]+values[i];
      for(let i=0;i<n;i++){
        const l=Math.max(0,i-radius),h=Math.min(n,i+radius+1);
        values[i]-=(prefix[h]-prefix[l])/(h-l);e+=values[i]**2;
      }
      if(energy.length<3)rms+=e/n;
      const cap=Math.sqrt(e/n)*3.5;e=0;
      for(let i=0;i<n;i++){
        const v=Math.max(-cap,Math.min(cap,values[i]));e+=v*v*weight[i];values[i]=v*weight[i];
      }
      energy.push(Math.sqrt(e/mass));
    }
    if(rms<2.5e-9)return null;
    const lo=slow?26:116,hi=slow?136:432, scores=new Float64Array(450),angle=[],channel=[];
    const noise=calibrate?Array.from({length:5},()=>new Float64Array(450)):null;
    const rx=new Float64Array(5),im=new Float64Array(5);
    const [x,y,z,impact,rotation]=wave;
    let best=-1,peak=lo;
    for(let f=lo;f<=hi;f++){
      const theta=2*Math.PI*f/12000,cs=Math.cos(theta),sn=Math.sin(theta);
      let u=1,v=0;
      // Same five accumulators as Motion.java. Avoid per-channel array traffic in this loop.
      let ax=0,bx=0,ay=0,by=0,az=0,bz=0,ai=0,bi=0,ag=0,bg=0;
      for(let i=n-1;i>=0;i--){
        ax+=x[i]*u;bx+=x[i]*v;ay+=y[i]*u;by+=y[i]*v;az+=z[i]*u;bz+=z[i]*v;
        ai+=impact[i]*u;bi+=impact[i]*v;ag+=rotation[i]*u;bg+=rotation[i]*v;
        const a=u*cs-v*sn;v=v*cs+u*sn;u=a;
      }
      rx[0]=ax;im[0]=bx;rx[1]=ay;im[1]=by;rx[2]=az;im[2]=bz;
      rx[3]=ai;im[3]=bi;rx[4]=ag;im[4]=bg;
      let high=-1,sum=0,pc=0,impactScore=0,rotationScore=0;
      for(let c=0;c<5;c++){
        const amp=2*Math.hypot(rx[c],im[c])/mass;
        let score=amp/(energy[c]+1e-9);
        if(noise)noise[c][f]=amp;
        if(c===3)score*=slow?.87:1.45;
        if(c===4)score*=slow?.76:.6;
        if(w.base){
          let base=0;for(let d=-4;d<=4;d++)base=Math.max(base,w.base[c][f+d]);
          score*=Math.max(.06,1-1.22*base/(amp+1e-12));
        }
        if(c===3)impactScore=score;
        if(c===4)rotationScore=score;
        sum+=score*score;
        if(score>high){high=score;pc=c}
      }
      channel[f]=pc;
      if(!slow&&2*Math.hypot(rx[3],im[3])/(mass*(energy[3]+1e-9))>.17)pc=3;
      angle[f]=Math.atan2(im[pc],rx[pc]);
      scores[f]=.67*high+.33*Math.sqrt(sum);
      // With sparse accelerometer events some impacts go missing. Reward a common
      // frequency in both envelopes, after subtracting the empty-belt spectrum.
      if(sparse)scores[f]+=.5*Math.sqrt(impactScore*rotationScore/(1.45*.60));
      const rank=scores[f]*(w.prev?1+.15*Math.exp(-(((f/2-w.prev)/(slow?3:8))**2)):1);
      if(rank>best){best=rank;peak=f}
    }
    if(calibrate){w.base=noise;w.prev=w.stable=0;return null}
    if(channel[peak]===3&&peak>=lo*2){
      const half=peak>>1;let k=half;
      for(let f=Math.max(lo,half-5);f<=half+5;f++)if(scores[f]>scores[k])k=f;
      if(channel[k]<3&&scores[k]>.65&&(scores[k]>.74*scores[peak]||
         (scores[k]>1.20&&scores[k]>.61*scores[peak])))peak=k;
    }
    const floor=Math.max(.025,scores.slice(lo,hi+1).sort()[(hi-lo)>>1]);
    const strength=scores[peak],snr=strength/floor;
    let d=0;
    if(peak>lo&&peak<hi){
      const k=2*strength-scores[peak-1]-scores[peak+1];
      if(k>1e-8)d=Math.max(-.5,Math.min(.5,(scores[peak+1]-scores[peak-1])/(2*k)));
    }
    const rate=(peak+d)/2,min=slow?2.2:quick?2.15:channel[peak]===3?2.5:2.22;
    // While the short window is filling, a single bump can look periodic.
    const startup=quick&&sparse&&n<w.size;
    const strong=snr>=(startup?3.2:min)&&strength>=(slow?.22:quick?.42:.156);
    w.stable=!strong?0:Math.abs(rate-w.pending)<(slow?2.8:quick?9:6)?w.stable+1:1;w.pending=rate;
    const near=w.prev>0&&Math.abs(w.prev-rate)<(slow?3.5:9);
    if(strong&&(near||w.stable>=(slow||quick?2:3))){
      w.prev=near?w.prev+(quick?.63:.36)*(rate-w.prev):rate;w.misses=0;
    }else if(++w.misses>=3)w.prev=0;
    if(!strong||!w.prev||Math.abs(rate-w.prev)>=(slow?3.5:9))return null;
    const phase=(angle[peak]/(2*Math.PI)+d*(n-1)/24000+1)%1;
    const confidence=Math.min(1,(snr-1)/(min*1.2))*Math.min(1,strength/.31)*Math.min(1,w.stable/3);
    return {channel:channel[peak],rate:w.prev,time:this.last[0],impact:last*10-5-phase*60000/rate,snr,strength,confidence};
  }
  analyse(calibrate=false){
    const [a,b,c]=this.windows.map(w=>this.search(w,calibrate));
    if(calibrate){this.rows=[];this.last=null;this.lock=false;this.votes=this.fast=this.good=0;return null}
    let r=a&&a.snr>=2.28&&a.strength>=.44?a:b;
    if(r&&r===a&&b&&Math.abs(a.rate-b.rate)<2)r.rate=.7*a.rate+.3*b.rate;
    const half=c&&c.rate<59&&c.strength>1.05&&c.snr>=3&&c.channel<3&&r&&r.channel===3
      &&Math.abs(r.rate-2*c.rate)<4&&c.strength>.58*r.strength;
    if(half||c&&c.strength>.37&&c.snr>=(this.lock?2.2:3)&&(!r||c.rate<59||c.strength>r.strength*1.4)
      &&(!r||(r.rate<62&&c.rate<59)||c.strength>r.strength*(this.lock?.88:1.25))){
      this.votes++;this.fast=0;
    }else{this.votes=0;if(r||!c)this.fast++}
    if(this.votes>=2)this.lock=true;if(this.fast>=3)this.lock=false;
    if(this.lock&&c)r=c;
    else if(r&&r.rate<75&&r.snr<2.85&&r.strength<.55)r=null;
    if(!r){this.good=0;return null}
    if(Math.abs(r.rate-this.prev)>Math.max(3,r.rate*.07))this.good=0;
    this.prev=r.rate;this.good=r.confidence>=.60?3:(this.good||0)+1;
    return this.good>=3?r:null;
  }
}
if(typeof WorkerGlobalScope!=='undefined'&&self instanceof WorkerGlobalScope){
  const detector=new Motion();
  self.onmessage=({data:{batch,at,base}})=>{
    if(base){detector.windows.forEach((w,i)=>w.base=base[i]);return}
    for(const row of batch)detector.sample(...row);
    self.postMessage({at,result:detector.analyse()});
  };
}
if(typeof module!=='undefined')module.exports={analyse,waveform,beatCount,PlayOrder,ScopeTrace,Motion,Tempo,beatAt,nearestBeat};
