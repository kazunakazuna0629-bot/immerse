import {VoiceTurn,AutoTurns} from "./voice-turn-test.mjs?v=1";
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
export function messagesFor(scene, history, text, fromVoice=false) {
  const scenario=SCENES[scene]??SCENES.free;
  return [{role:"system",content:`/no_think\nYou are a conversation partner in Immerse, an English practice app. ${scenario} Give a direct and natural English reply in 1–2 short sentences. No script labels, markdown, meta explanations or corrections unless asked. Avoid repeating the learner verbatim. Use recent context. It is okay not to end with a question.${fromVoice?" The learner’s latest message is a speech transcript, which may be wrong. Interpret short replies in light of your last question. If a likely misheard word changes the meaning, ask one short clarification in English; don’t silently replace it.":""}`},...contextTail(history,1000),{role:"user",content:text}];
}
const normalizeTurn = text => String(text??"").toLowerCase().replace(/[’‘]/g,"'").replace(/[^a-z0-9' ]+/g," ").replace(/\s+/g," ").trim();
const questionTail = text => String(text??"").match(/([^.!?]+)\?\s*$/)?.[1]??"";
export function sameCafeQuestion(next, history, latest){
  if(/\b(?:repeat|say (?:that|it) again|what did you say|pardon|sorry\s*[?])\b/i.test(latest)||/^(?:pardon|sorry)[?.! ]*$/i.test(latest.trim()))return false;
  const previous=history.at(-1)?.content??"";
  const q=normalizeTurn(questionTail(previous)), nextQ=normalizeTurn(questionTail(next));
  return q.split(" ").length>=3 && (normalizeTurn(next)===normalizeTurn(previous)||nextQ===q);
}
export function cafeRepeatFallback(history, latest){
  const q=normalizeTurn(questionTail(history.at(-1)?.content));
  const accepted=/^(?:(?:yes|yeah|yep|yup|sure)(?: please)?|i(?:'d| would) like (?:that|it)|i like it|sounds good|that works|yes that(?:'s| is) right)$/.test(normalizeTurn(latest));
  if(accepted&&/(?:^would you like |^do you want |^shall i |^can i get you |^is that )/.test(q)){
    if(/\b(?:anything else|that all|that everything)\b/.test(q))return "Of course. What else can I get for you?";
    return "Sure. Anything else for you?";
  }
  return "Sorry, could you say that another way?";
}
export function directSceneReply(scene, history, text){
  const t=normalizeTurn(text);
  if(scene==="cafe" && /^(?:to go|takeaway|for here)(?: please| thanks)?$/.test(t)){
    const q=normalizeTurn(questionTail(history.at(-1)?.content));
    if(/\bfor here or to go\b|\bto go or for here\b/.test(q))
      return t.startsWith("for here")?"Of course, for here.":"Of course, to go.";
  }
  if(scene==="free" && /^(?:so |and )?(?:(?:how|what) about you(?: today)?|you)$/.test(t)){
    const recent=history.slice(-4).filter(m=>m.role==="assistant");
    // Check the nearest prior question, not a stale question from another topic.
    const anchor=recent.reverse().find(m=>questionTail(m.content.replace(/[^\p{L}\p{N}!?\.]+$/u,"")));
    const question=anchor?.content??"";
    if(/\bhow are you(?: (?:feeling|doing))?(?: today| right now)?\s*\?|\bhow(?:'s| is) (?:it going|your day(?: going)?)\s*\?/i.test(question))
      return "I’m doing well, thanks for asking.";
  }
  return null;
}
export function groundedGreeting(answer, history, latest){
  return answer.replace(/^(Hey(?: there)?|Hi(?: there)?|Hello),\s+([A-Z][a-z]+(?: [A-Z][a-z]+)?)([!.])(?=\s|$)/, (all,hello,name,end)=>{
    if(/^(?:Thanks|Friend|Everyone|Welcome|Great|Nice|Okay|Yes|Sure)$/i.test(name))return all;
    const provided=[...history.filter(m=>m.role==="user").map(m=>m.content),latest].map(normalizeTurn);
    const key=normalizeTurn(name);
    if(provided.some(turn=>["my name is ","call me ","i'm ","i am "].some(prefix=>{
      const i=turn.indexOf(prefix+key);
      return i>=0&&(i===0||turn[i-1]===" ")&&(!turn[i+prefix.length+key.length]||turn[i+prefix.length+key.length]===" ");
    })))return all;
    return hello+end;
  });
}
export async function answerFor(engine, scene, history, text, fromVoice, current=()=>true){
  const generate=async messages=>spokenReply((await engine.chat.completions.create({messages,max_tokens:160,temperature:.55,frequency_penalty:.25,extra_body:{enable_thinking:false}}))?.choices?.[0]?.message?.content);
  const direct=directSceneReply(scene,history,text);
  if(direct && current())return direct;
  const messages=messagesFor(scene,history,text,fromVoice);
  const raw=await generate(messages);
  const answer=scene==="free"?groundedGreeting(raw,history,text):raw;
  if(!current()||scene!=="cafe"||!sameCafeQuestion(answer,history,text))return answer;
  const fallback=cafeRepeatFallback(history,text);
  if(!fallback.startsWith("Sorry,"))return fallback;
  const retry=[{...messages[0],content:messages[0].content+" Your previous answer repeated a question the customer just answered. Reply to the latest turn without repeating that question."},...messages.slice(1)];
  const revised=await generate(retry).catch(()=>null);
  return !revised||sameCafeQuestion(revised,history,text)?fallback:revised;
}
function contextTail(history,budget) {
  const turns=[];for(let i=history.length-2;i>=0&&turns.length<8;i-=2){const pair=history.slice(i,i+2);const length=pair.reduce((n,m)=>n+m.content.length,0);if(length>budget)break;turns.unshift(...pair);budget-=length;}return turns;
}
export function spokenReply(text) {
  return String(text??"").replace(/<think>[\s\S]*?<\/think>/gi,"").replace(/^.*?<\/think>/is,"").split(/<think>/i)[0].replace(/^(?:Assistant|AI):\s*/i,"").trim();
}
// Keep the visual transcript intact. Never ask TTS to name pictographs.
export function speechText(text) {
  return String(text??"")
    .replace(/([0-9])\uFE0F?\u20E3/gu,"$1").replace(/[#*]\uFE0F?\u20E3/gu," ")
    .replace(/(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[\u200D\uFE0E\uFE0F\u{E0020}-\u{E007F}])+/gu," ")
    .replace(/\s+([.,!?;:])/gu,"$1").replace(/\s+/gu," ").trim();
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
export function startupErrorMessage(error) {
  if (/unable to find a compatible gpu|no suitable gpu adapter|failed to get.*gpu adapter/i.test(String(error?.message ?? ""))) {
    return "このブラウザでは英会話AIに必要なGPUを利用できません。別の対応端末・ブラウザでお試しください。";
  }
  return "AIモデルを読み込めませんでした。Wi-Fiにつないで、もう一度お試しください。";
}
if(typeof document!=="undefined") mount();
function mount(){
  const $=id=>document.getElementById(id);
  const status=$("status"), start=$("start"), send=$("send"), entry=$("entry"), replay=$("replay"), speak=$("speak"), scene=$("scene"), clear=$("clear"), turns=$("turns"), autoButton=$("auto");
  const history=[];let engine,asr,loadingChat=false,working=false,recording=null,preview=null,lastReply="",playback,attempt=0,autoSession=null;
  const synth=window.speechSynthesis;
  const mic=!!(navigator.mediaDevices?.getUserMedia && window.AudioContext && window.AudioWorkletNode);
  const update=()=>{
    start.disabled=loadingChat||!!engine;entry.disabled=!engine||working||!!recording||!!autoSession;send.disabled=entry.disabled;
    speak.disabled=!engine||!mic||working||!!autoSession;
    autoButton.disabled=!autoSession&&(!engine||!mic||working||!!recording);
    replay.disabled=!lastReply||working||!!recording||!!autoSession;scene.disabled=loadingChat||working||!!recording||!!autoSession;clear.disabled=working||!!recording||!!autoSession||!history.length;
  };
  function say(text){status.textContent=text;}
  function line(role,text){
    const row=document.createElement("div");row.className="bubble "+role;row.hidden=!(role==="you"?$("youcap"):$("aicap")).checked;
    const name=document.createElement("small");name.textContent=role==="you"?"あなた":"Immerse AI";
    const content=document.createElement("div");content.textContent=text;
    row.append(name,content);turns.append(row);turns.scrollTop=turns.scrollHeight;
    return {row,content};
  }
  let stopPlayback=()=>{};
  function play(text,caption){
    stopPlayback();
    const spoken=speechText(text);
    if(!/[\p{L}\p{N}]/u.test(spoken)){if(caption)caption.textContent=text;return Promise.resolve(false);}
    const locale=$("accent").value;
    const voice=matchingVoice(synth?.getVoices()??[],locale);
    if(!voice){if(caption)caption.textContent=text;say("選んだ地域の端末内音声がありません。字幕に表示しました。");return Promise.resolve(false);}
    synth.cancel();
    return new Promise(resolve=>{
      const u=new SpeechSynthesisUtterance(spoken);playback=u;u.lang=locale;u.voice=voice;u.rate=.96;
      let settled=false, timer, startTimer, fallbackText;
      const done=(ok,cancel=false)=>{
        if(settled)return;settled=true;clearTimeout(timer);clearTimeout(startTimer);clearTimeout(fallbackText);
        if(playback===u)playback=null;if(caption)caption.textContent=text;
        if(cancel)synth.cancel();
        if(!ok&&!cancel)say("音声を再生できませんでした。字幕に表示しました。");
        resolve(ok);
      };
      stopPlayback=()=>done(false,true);
      u.onstart=()=>clearTimeout(startTimer);
      u.onboundary=e=>{clearTimeout(startTimer);if(caption&&playback===u){const cur=spoken===text?text.slice(0,e.charIndex+(e.charLength||1)):text;if(cur.length>=caption.textContent.length)caption.textContent=cur;}};
      u.onend=()=>done(true);
      u.onerror=()=>done(false);
      startTimer=setTimeout(()=>done(false,true),3500);
      fallbackText=setTimeout(()=>{if(caption&&!caption.textContent)caption.textContent=text;},1400);
      timer=setTimeout(()=>done(false,true),Math.max(6500,Math.min(30000,spoken.length*125+3500)));
      try{synth.speak(u);}catch{done(false);}
    });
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
      say(mic?"準備完了。「会話を始める」または文字入力から始められます。":"準備完了。この環境では文字入力のみ使えます。");
    }catch(error){console.warn("Immerse WebGPU initialization:",error);say(startupErrorMessage(error));}
    finally{loadingChat=false;update();}
  });
  async function chat(text,isCurrent=()=>true,fromVoice=false){
    text=text.trim().slice(0,500);if(!text||!engine||working||!isCurrent())return;
    working=true;entry.value="";update();
    line("you",text);say("返答を作っています…");
    try{
      const answer=await answerFor(engine,scene.value,history,text,fromVoice,isCurrent);
      if(!isCurrent())return;
      if(!answer)throw Error("empty reply");
      history.push({role:"user",content:text},{role:"assistant",content:answer});if(history.length>8)history.splice(0,history.length-8);
      lastReply=answer;const out=line("ai","");
      say("AIが返事をしています…");await play(answer,out.content);
      if(!autoSession&&isCurrent()&&status.textContent==="AIが返事をしています…")say("会話を続けられます。");
    }catch{if(isCurrent()){entry.value=text;
      if(autoSession){autoSession.retryMessage="返答できませんでした。もう一度話せます。";say(autoSession.retryMessage);}
      else say("AIが返答できませんでした。入力を残しました。");}}
    finally{working=false;update();}
  }
  $("form").addEventListener("submit",event=>{event.preventDefault();void chat(entry.value);});
  replay.addEventListener("click",()=>{if(lastReply)play(lastReply);});
  function reset(){if(recording||working||autoSession)return;history.length=0;lastReply="";playback=null;synth?.cancel();turns.replaceChildren();update();}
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
    if(!recording)return;const r=recording;recording=null;working=true;update();speak.textContent="手動で話す";clearTimeout(r.timer);
    r.stream.getTracks().forEach(t=>t.stop());void r.ctx.close().catch(()=>{});
    say("録音を文字にしています…");
    try{await preview?.catch(()=>{});const text=await transcribe(r);r.line?.row.remove();if(!text){say("英語を聞き取れませんでした。もう一度話すか、文字で送れます。");return;}working=false;await chat(text,()=>true,true);}
    catch{r.line?.row.remove();say("文字起こしができませんでした。文字入力で続けられます。");}
    finally{r.parts.length=0;working=false;update();}
  }
  speak.addEventListener("click",async()=>{
    if(recording){await stop();return;}if(working||!engine||!mic||autoSession)return;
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
  function closeAuto(reason="manual"){
    const session=autoSession;if(!session)return;
    autoSession=null;session.controller?.stop(reason);session.gate.reset();
    session.line?.row.remove();session.line=null;
    clearTimeout(session.recovery);session.node?.port.close();session.stream?.getTracks().forEach(t=>t.stop());
    if(session.ctx)void session.ctx.close().catch(()=>{});
    stopPlayback();
    if(session.audioMode&&navigator.audioSession?.type==="play-and-record"){try{navigator.audioSession.type=session.oldMode;}catch{}}
    autoButton.textContent="会話を始める";update();
    if(reason==="idle")say("しばらく音声がなかったので、マイクを閉じました。");
    else if(reason==="error")say("自動会話を終了しました。文字で続けるか、もう一度始めてください。");
    else if(reason!=="hidden")say("会話を終了しました。マイクは停止しています。");
  }
  autoButton.addEventListener("click",async()=>{
    if(autoSession){closeAuto();return;}
    if(!engine||!mic||working||recording)return;
    const a={gate:new VoiceTurn(),preview:null,line:null,previewFrame:0,ctx:null,stream:null,captureReady:false,retryMessage:"",recovery:null};
    autoSession=a;working=true;autoButton.textContent="会話を終了";update();
    // Start the first spoken cue synchronously within the tap on mobile Safari.
    try{if(navigator.audioSession){a.oldMode=navigator.audioSession.type;navigator.audioSession.type="play-and-record";a.audioMode=true;}}catch{}
    const intro = play("One moment while I get ready.");
    const open=()=>autoSession===a;
    try{
      say("音声の準備中。まだ録音していません…");
      a.ctx=new AudioContext();await a.ctx.resume();await a.ctx.audioWorklet.addModule("./voice-beta-pcm.js");
      if(!open())return;
      const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true},video:false});
      if(!open()){stream.getTracks().forEach(t=>t.stop());return;}
      a.stream=stream;
      const tracks=stream.getAudioTracks();
      tracks.forEach(t=>{t.enabled=false;t.addEventListener("ended",()=>{if(open()&&tracks.every(x=>x.readyState!=="live"))closeAuto("error");},{once:true});});
      await voiceRecognizer();const introPlayed=await intro;if(!open())return;
      await a.ctx.resume();if(!open())return;
      a.source=a.ctx.createMediaStreamSource(stream);a.node=new AudioWorkletNode(a.ctx,"immerse-pcm");
      a.mute=a.ctx.createGain();a.mute.gain.value=0;
      a.source.connect(a.node);a.node.connect(a.mute);a.mute.connect(a.ctx.destination);
      a.controller=new AutoTurns({
        capture:on=>{
          a.captureReady=false;clearTimeout(a.recovery);
          // Keep the same microphone session across replies. The port discards all
          // audio unless the controller is listening; AI playback cannot queue a turn.
          if(!on)return;
          tracks.forEach(t=>{t.enabled=true;});
          a.gate.reset();a.previewFrame=0;
          say(a.retryMessage||"マイクを接続しています…");
          if(a.ctx.state!=="running")void a.ctx.resume().catch(()=>{});
          a.recovery=setTimeout(()=>{
            if(!open()||a.captureReady||a.controller.phase!=="listen")return;
            void a.ctx.resume().catch(()=>{});
            say("マイクの再開を待っています。音声が戻らない場合は、会話を終了して始め直してください。");
          },2200);
        },
        transcribe:async parts=>{
          await a.preview?.catch(()=>{});if(!open())return "";
          const text=await transcribe({parts,ctx:a.ctx});
          if(open()){a.line?.row.remove();a.line=null;}return text;
        },
        reply:(text,current)=>chat(text,current,true),
        notify:(phase,reason)=>{
          if(!open())return;
          if(phase==="transcribe")say("英語を聞き取っています…");
          else if(phase==="unheard"){a.retryMessage="聞き取れませんでした。もう一度どうぞ。";say(a.retryMessage);}
          else if(phase==="failure"){a.line?.row.remove();a.line=null;a.retryMessage="聞き取りに失敗しました。もう一度どうぞ。";say(a.retryMessage);}
          else if(phase==="closed"&&reason==="idle")closeAuto("idle");
        }
      });
      a.node.port.onmessage=e=>{
        if(!open()||a.controller.phase!=="listen"||!tracks.some(t=>t.enabled&&!t.muted&&t.readyState==="live"))return;
        if(!a.captureReady){a.captureReady=true;clearTimeout(a.recovery);say(a.retryMessage||(introPlayed?"話してOK。話し終えると自動で返します。":"話してOK。返答は字幕でも確認できます。"));a.retryMessage="";}
        const event=a.gate.feed(e.data,a.ctx.sampleRate);
        if(event?.type==="start"){a.controller.speech();a.line=line("you","");}
        if(event?.type==="end"){void a.controller.finish(event.parts);return;}
        if(a.gate.started&&a.gate.elapsed-a.previewFrame>2300&&!a.preview){
          a.previewFrame=a.gate.elapsed;
          a.preview=transcribe({parts:a.gate.parts.slice(),ctx:a.ctx}).then(text=>{
            if(text&&open()&&a.controller.phase==="listen"&&a.line)a.line.content.textContent=text;
          }).catch(()=>{}).finally(()=>{a.preview=null;});
        }
      };
      working=false;a.controller.start();
    }catch{if(open())closeAuto("error");}
    finally{working=false;update();}
  });
  document.addEventListener("visibilitychange",()=>{if(document.hidden)closeAuto("hidden");});
  window.addEventListener("pagehide",()=>{closeAuto("hidden");recording?.stream.getTracks().forEach(t=>t.stop());if(recording)void recording.ctx.close().catch(()=>{});synth?.cancel();});
  synth?.getVoices();update();
}
