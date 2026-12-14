const SCENES={
  free:"Talk about normal everyday topics like a friendly English-speaking conversation partner.",
  cafe:"You work at a café. The learner is a customer. Take their order naturally.",
  hotel:"You are a hotel guest speaking with a housekeeping staff member. Start from the learner's latest turn and respond naturally.",
  friends:"You are a friend making low-key weekend plans with the learner.",
  travel:"You are a local helping a visitor get around or find things.",
  work:"You are a friendly coworker dealing with ordinary workday conversations.",
  movies:"You are a friend chatting about movies. Avoid giving spoilers.",
  hobbies:"You are a friend chatting about hobbies and everyday interests."
};
export const MODEL = "Qwen3-0.6B-q4f16_1-MLC";
export const ASR = "Xenova/whisper-tiny.en";
export function messagesFor(scene, history, text) {
  const scenario=SCENES[scene]??SCENES.free;
  return [{role:"system",content:`/no_think\nYou are a conversation partner in Immerse, an English practice app. ${scenario} Give a direct and natural English reply in 1–2 short sentences. No script labels, markdown, meta explanations or corrections unless asked. Avoid repeating the learner verbatim. Use recent context. It is okay not to end with a question.`},...contextTail(history,1000),{role:"user",content:text}];
}
function contextTail(history,budget) {
  const turns=[];for(let i=history.length-2;i>=0&&turns.length<8;i-=2){const pair=history.slice(i,i+2);const length=pair.reduce((n,m)=>n+m.content.length,0);if(length>budget)break;turns.unshift(...pair);budget-=length;}return turns;
}
export function spokenReply(text) {
  return String(text??"").replace(/<think>[\s\S]*?<\/think>/gi,"").replace(/^.*?<\/think>/is,"").split(/<think>/i)[0].replace(/^(?:Assistant|AI):\s*/i,"").trim();
}
export function resample(parts,inputRate,limit=21) {
  const size=Math.min(parts.reduce((n,p)=>n+p.length,0),inputRate*limit);
  const input=new Float32Array(size);let offset=0;
  for(const p of parts){const n=Math.min(p.length,size-offset);if(n<=0)break;input.set(p.subarray(0,n),offset);offset+=n;}
  const ratio=inputRate/16000;const output=new Float32Array(Math.floor(size/ratio));
  for(let i=0;i<output.length;i++){
    if(ratio<1){const position=i*ratio;const j=Math.floor(position);const f=position-j;output[i]=input[j]*(1-f)+(input[j+1]??input[j])*f;}
    else{const start=Math.floor(i*ratio),end=Math.floor((i+1)*ratio);let sum=0;for(let j=start;j<end;j++)sum+=input[j];output[i]=sum/(end-start);}
  }
  return output;
}
export function matchingVoice(voices, locale) {
  return voices.filter(v=>v.localService===true && v.lang.replace("_","-").toLowerCase()===locale.toLowerCase()).sort((a,b)=>Number(b.default)-Number(a.default))[0];
}
if(typeof document!=="undefined") mount();
function mount(){
  const $=id=>document.getElementById(id);
  const status=$("status"), start=$("start"), send=$("send"), entry=$("entry"), replay=$("replay"), speak=$("speak"), scene=$("scene"), clear=$("clear"), turns=$("turns");
  const history=[];let engine,asr,loadingChat=false,working=false,recording=null,preview=null,lastReply="",playback,attempt=0;
  const synth=window.speechSynthesis;
  const mic=!!(navigator.mediaDevices?.getUserMedia && window.AudioContext && window.AudioWorkletNode);
  const update=()=>{
    start.disabled=loadingChat||!!engine;entry.disabled=!engine||working||!!recording;send.disabled=entry.disabled;
    speak.disabled=!engine||!mic||working;
    replay.disabled=!lastReply||working||!!recording;scene.disabled=loadingChat||working||!!recording;clear.disabled=working||!!recording||!history.length;
  };
  function say(text){status.textContent=text;}
  function line(role,text){
    const row=document.createElement("div");row.className="bubble "+role;row.hidden=!(role==="you"?$("youcap"):$("aicap")).checked;
    const name=document.createElement("small");name.textContent=role==="you"?"あなた":"Immerse AI";
    const content=document.createElement("div");content.textContent=text;
    row.append(name,content);turns.append(row);turns.scrollTop=turns.scrollHeight;
    return {row,content};
  }
  function play(text,caption){
    const locale=$("accent").value;
    const voice=matchingVoice(synth?.getVoices()??[],locale);
    if(!voice){if(caption)caption.textContent=text;say("選んだ地域の端末内音声がありません。字幕で続けられます。");return;}
    synth.cancel();
    const utterance=new SpeechSynthesisUtterance(text);playback=utterance;utterance.lang=locale;utterance.voice=voice;utterance.rate=.96;
    utterance.onboundary=e=>{if(caption&&playback===utterance)caption.textContent=text.slice(0,e.charIndex+(e.charLength||1));};
    utterance.onend=()=>{if(caption)caption.textContent=text;};
    utterance.onerror=()=>{if(caption)caption.textContent=text;if(playback===utterance)say("音声が再生できませんでした。「返答を聞く」で再試行できます。");};
    // Show the full answer if playback never starts or boundary events aren't exposed.
    setTimeout(()=>{if(caption&&!caption.textContent)caption.textContent=text;},1400);
    try{synth.speak(utterance);}catch{if(caption)caption.textContent=text;}
  }
  start.addEventListener("click",async()=>{
    if(loadingChat||engine)return;
    if(!navigator.gpu){say("このブラウザは端末上のAIを実行できません（WebGPU非対応）。");return;}
    loadingChat=true;update();const current=++attempt;
    try{
      say("AIモデルを準備しています…");
      const {CreateMLCEngine}=await import("https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.89/+esm");
      engine=await CreateMLCEngine(MODEL,{initProgressCallback:r=>{
        if(current===attempt){const n=Math.round((r.progress||0)*100);say(`AIを準備中… ${n}%`);}
      }},{context_window_size:1024});
      say(mic?"準備完了。「話す」または文字入力から始められます。":"準備完了。この環境では文字入力のみ使えます。");
    }catch{say("モデルを読み込めませんでした。対応ブラウザと空き容量を確認して再試行してください。");}
    finally{loadingChat=false;update();}
  });
  async function chat(text){
    text=text.trim().slice(0,500);if(!text||!engine||working)return;
    working=true;entry.value="";update();
    line("you",text);say("返答を作っています…");
    try{
      const response=await engine.chat.completions.create({messages:messagesFor(scene.value,history,text),max_tokens:160,temperature:.55,frequency_penalty:.25,extra_body:{enable_thinking:false}});
      const answer=spokenReply(response?.choices?.[0]?.message?.content);
      if(!answer)throw Error("empty reply");
      history.push({role:"user",content:text},{role:"assistant",content:answer});if(history.length>8)history.splice(0,history.length-8);
      lastReply=answer;const out=line("ai","");
      say("会話を続けられます。");play(answer,out.content);
    }catch{entry.value=text;say("AIが返答できませんでした。入力を残したので、もう一度送れます。");}
    finally{working=false;update();}
  }
  $("form").addEventListener("submit",event=>{event.preventDefault();void chat(entry.value);});
  replay.addEventListener("click",()=>{if(lastReply)play(lastReply);});
  function reset(){if(recording||working)return;history.length=0;lastReply="";playback=null;synth?.cancel();turns.replaceChildren();update();}
  clear.addEventListener("click",reset);
  scene.addEventListener("change",reset);
  for(const [id,kind] of [["youcap","you"],["aicap","ai"]])$(id).addEventListener("change",e=>{for(const b of turns.querySelectorAll("."+kind))b.hidden=!e.target.checked;});
  async function voiceRecognizer(){
    if(!asr){
      asr=(async()=>{
        const {pipeline,env}=await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1");
        env.allowLocalModels=false;
        env.backends.onnx.wasm.numThreads=1;
        return await pipeline("automatic-speech-recognition",ASR,{device:"wasm",dtype:"q8"});
      })();
      asr.catch(()=>{asr=null;});
    }return asr;
  }
  async function transcribe(r){
    const pcm=resample(r.parts,r.ctx.sampleRate);if(pcm.length<4800)return "";
    let peak=0;for(const v of pcm)peak=Math.max(peak,Math.abs(v));if(peak<.01)return "";
    const model=await voiceRecognizer();const res=await model(pcm,{max_new_tokens:96,return_timestamps:false});
    return String(res.text??"").trim();
  }
  async function stop(){
    if(!recording)return;const r=recording;recording=null;working=true;update();speak.textContent="話す";clearTimeout(r.timer);
    r.stream.getTracks().forEach(t=>t.stop());void r.ctx.close().catch(()=>{});
    say("録音を文字にしています…");
    try{await preview?.catch(()=>{});const text=await transcribe(r);r.line?.row.remove();if(!text){say("英語を聞き取れませんでした。もう一度話すか、文字で送れます。");return;}working=false;await chat(text);}
    catch{r.line?.row.remove();say("文字起こしができませんでした。文字入力で続けられます。");}
    finally{r.parts.length=0;working=false;update();}
  }
  speak.addEventListener("click",async()=>{
    if(recording){await stop();return;}if(working||!engine||!mic)return;
    working=true;update();let ctx,stream;
    try{
      if(!asr)say("初回の音声モデルを準備中。まだ録音していません…");
      // Initiate on this tap so Safari can start audio with user activation.
      ctx=new AudioContext();
      await ctx.resume();await ctx.audioWorklet.addModule("./voice-beta-pcm.js");
      stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true},video:false});
      // No audio is held before the speech model is ready.
      await voiceRecognizer();
      await ctx.resume();
      const source=ctx.createMediaStreamSource(stream),node=new AudioWorkletNode(ctx,"immerse-pcm");
      const mute=ctx.createGain();mute.gain.value=0;source.connect(node);node.connect(mute);mute.connect(ctx.destination);
      const r={ctx,stream,source,node,mute,parts:[],last:0,line:line("you",""),timer:setTimeout(()=>void stop(),19000)};
      recording=r;
      node.port.onmessage=e=>{
        if(recording!==r)return;r.parts.push(e.data);
        if(r.parts.length-r.last<Math.ceil(ctx.sampleRate*2/4096)||preview)return;
        r.last=r.parts.length;preview=transcribe(r).then(text=>{if(text&&recording===r)r.line.content.textContent=text;}).catch(()=>{}).finally(()=>{preview=null;});
      };
      speak.textContent="話し終える";say("聞いています。話し終えたらボタンを押してください。");
    }catch{stream?.getTracks().forEach(t=>t.stop());if(ctx)void ctx.close().catch(()=>{});say("マイクまたは音声モデルを準備できませんでした。文字入力で続けられます。");}
    finally{working=false;update();}
  });
  window.addEventListener("pagehide",()=>{recording?.stream.getTracks().forEach(t=>t.stop());if(recording)void recording.ctx.close().catch(()=>{});synth?.cancel();});
  synth?.getVoices();update();
}
