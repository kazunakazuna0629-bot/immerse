class ImmersePCM extends AudioWorkletProcessor {
  constructor(){super();this.buffer=new Float32Array(4096);this.cursor=0;}
  process(inputs){
    const mono=inputs[0]?.[0];
    if(!mono)return true;
    for(let i=0;i<mono.length;i++){
      this.buffer[this.cursor++]=mono[i];
      if(this.cursor===this.buffer.length){
        this.port.postMessage(this.buffer,[this.buffer.buffer]);
        this.buffer=new Float32Array(4096);this.cursor=0;
      }
    }
    return true;
  }
}
registerProcessor("immerse-pcm",ImmersePCM);
