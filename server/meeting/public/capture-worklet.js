class MeetingCapture extends AudioWorkletProcessor {
  constructor() {super();this.buffer=new Float32Array(1024);this.used=0;}
  process(inputs,outputs) {
    // Never allow worklet audio through to either physical sink.
    for(const output of outputs)for(const channel of output)channel.fill(0);
    const input=inputs[0];if(!input?.[0])return true;
    for(let i=0;i<input[0].length;i++){
      this.buffer[this.used++]=input.length>1?(input[0][i]+input[1][i])*.5:input[0][i];
      if(this.used===this.buffer.length){
        this.port.postMessage(this.buffer);
        this.buffer=new Float32Array(1024);this.used=0;
      }
    }
    return true;
  }
}
registerProcessor("meeting-capture",MeetingCapture);
