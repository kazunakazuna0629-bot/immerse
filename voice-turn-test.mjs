// Audio-level endpointing; not an intent or sentence parser.
export const END_PAUSE_MS = 1350;
export class VoiceTurn {
  constructor({pause=END_PAUSE_MS,onset=215,max=17500,pre=320}={}){
    this.pause=pause;this.onset=onset;this.max=max;this.pre=pre;this.reset();
  }
  reset(){this.noise=.006;this.leading=[];this.leadingMs=0;this.parts=[];this.elapsed=0;this.candidateMs=0;this.silence=0;this.started=false;}
  feed(pcm,sampleRate){
    if(!pcm?.length||!(sampleRate>0))return null;
    const ms=pcm.length*1000/sampleRate;
    let power=0;for(const v of pcm)power+=v*v;
    const rms=Math.sqrt(power/pcm.length);
    const voiced=rms>=Math.max(.012,this.noise*2.7);
    if(!this.started){
      if(!voiced)this.noise=.96*this.noise+.04*Math.max(.001,rms);
      this.leading.push(pcm);this.leadingMs+=ms;
      while(this.leadingMs>this.pre+ms&&this.leading.length>1)this.leadingMs-=this.leading.shift().length*1000/sampleRate;
      this.candidateMs=voiced?this.candidateMs+ms:Math.max(0,this.candidateMs-ms*2);
      if(this.candidateMs<this.onset)return null;
      this.started=true;this.parts=this.leading;this.leading=[];this.leadingMs=0;this.elapsed=this.parts.reduce((sum,p)=>sum+p.length*1000/sampleRate,0);
      return {type:"start"};
    }
    this.parts.push(pcm);this.elapsed+=ms;this.silence=voiced?0:this.silence+ms;
    if(this.silence<this.pause&&this.elapsed<this.max)return null;
    const type=this.silence>=this.pause?"pause":"limit";
    const parts=this.parts;
    // Keep approximately 200 ms after the last loud frame.
    for(let extra=this.silence-200;extra>0&&parts.length>1;){const msTail=parts.at(-1).length*1000/sampleRate;if(extra<msTail)break;parts.pop();extra-=msTail;}
    this.reset();return {type:"end",reason:type,parts};
  }
}

export class AutoTurns {
  constructor({capture, transcribe, reply, now=(fn,ms)=>setTimeout(fn,ms), cancel=id=>clearTimeout(id), notify=()=>{}, cooldown=300, idle=null}){
    this.capture=capture;this.transcribe=transcribe;this.reply=reply;this.now=now;this.cancel=cancel;this.notify=notify;this.cooldown=cooldown;this.idle=idle;this.active=false;this.phase="closed";this.generation=0;
  }
  start(){this.active=true;this.generation++;this.listen();}
  listen(){
    this.phase="listen";this.capture(true);
    this.cancel(this.idleTimer);
    if(Number.isFinite(this.idle)&&this.idle>0)this.idleTimer=this.now(()=>this.stop("idle"),this.idle);
    this.notify(this.phase);
  }
  speech(){if(this.phase==="listen"){this.cancel(this.idleTimer);this.idleTimer=null;}}
  async finish(parts){
    if(!this.active||this.phase!=="listen")return;
    const generation=this.generation;
    const isCurrent=()=>this.active&&generation===this.generation;
    this.cancel(this.idleTimer);this.phase="transcribe";this.capture(false);this.notify(this.phase);
    try{
      const text=await this.transcribe(parts);
      if(!isCurrent())return;
      if(text){this.phase="reply";this.notify(this.phase);await this.reply(text,isCurrent);}
      else this.notify("unheard");
    }catch{if(isCurrent())this.notify("failure");}
    finally{
      if(isCurrent()&&this.phase!=="closed"){this.phase="cooldown";this.resumeTimer=this.now(()=>{if(isCurrent())this.listen();},this.cooldown);}
    }
  }
  stop(reason="manual"){
    if(!this.active)return;
    this.generation++;this.active=false;this.phase="closed";
    this.cancel(this.idleTimer);this.cancel(this.resumeTimer);this.capture(false);
    this.notify("closed",reason);
  }
}
