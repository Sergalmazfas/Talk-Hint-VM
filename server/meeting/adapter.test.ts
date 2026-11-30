import {describe,expect,it,vi} from "vitest";
import {OpenAIRealtimeTranslationSession,buildInterpreterInstructions} from "../translation/openaiRealtimeTranslator";
import {readFileSync} from "node:fs";
import vm from "node:vm";
const config={languages:["ru","en"] as [string,string],inputFormat:{encoding:"pcm16" as const,sampleRateHz:24000},
  outputFormat:{encoding:"pcm16" as const,sampleRateHz:24000}};
describe("opt-in meeting adapter contract, no network",()=>{
  it.each([["auto","en"],["en","ru"]])(
    "reuses the Spike prompt for %s → %s without replacing gpt-realtime", (input,output)=>{
      const instructions:string[]=[];
      for(const manualTurn of [false,true]){
        const s=new OpenAIRealtimeTranslationSession({...config,model:"gpt-realtime",
          sourceLangHint:input,outputLanguage:output,manualTurn,maxOutputTokens:manualTurn?2048:undefined});
        const wire:any[]=[];
        (s as any).ws={readyState:1,send:(m:string)=>wire.push(JSON.parse(m))};
        (s as any).connected=true;
        (s as any).sendSessionUpdate();
        expect((s as any).model).toBe("gpt-realtime");
        instructions.push(wire[0].session.instructions);
      }
      expect(instructions[0]).toBe(instructions[1]);
      expect(instructions[1]).toBe(buildInterpreterInstructions(["ru","en"],{inputLang:input,outputLang:output}));
      expect(instructions[1]).toContain("NEVER answer questions");
      expect(instructions[1]).toContain("Produce EXACTLY ONE rendition");
    });
  function mock(manual=false){
    const s=new OpenAIRealtimeTranslationSession({...config,...(manual?{manualTurn:true,maxOutputTokens:2048}:{})});
    const wire:any[]=[];(s as any).ws={readyState:1,send:(m:string)=>wire.push(JSON.parse(m))};
    (s as any).connected=true;
    return {s,wire};
  }
  it("preserves existing server-VAD configuration when meeting options are omitted",()=>{
    const {s,wire}=mock();(s as any).sendSessionUpdate();
    expect(wire[0].session.audio.input.turn_detection).toMatchObject({type:"server_vad",silence_duration_ms:500});
    expect(wire[0].session).not.toHaveProperty("max_output_tokens");
    expect(()=>s.commitInput()).toThrow("Manual turn");
  });
  it("manual mode disables automatic VAD responses, caps output and commits exactly once per call",()=>{
    const {s,wire}=mock(true);(s as any).sendSessionUpdate();
    expect(wire[0].session.audio.input.turn_detection).toBeNull();
    expect(wire[0].session.max_output_tokens).toBe(2048);
    s.sendAudio(Buffer.alloc(4800));s.commitInput();
    expect(wire.map(e=>e.type)).toEqual(["session.update","input_audio_buffer.append","input_audio_buffer.commit","response.create"]);
  });
  it("the real capture worklet outputs silence, never microphone samples",()=>{
    let Processor:any;
    const postMessage=vi.fn();
    vm.runInNewContext(readFileSync("server/meeting/public/capture-worklet.js","utf8"),{
      AudioWorkletProcessor:class{port={postMessage};},
      registerProcessor:(_name:string,c:any)=>{Processor=c;},Float32Array,
    });
    const p=new Processor(),input=new Float32Array(128).fill(.25),output=new Float32Array(128).fill(1);
    for(let i=0;i<8;i++)p.process([[input]],[[output]]);
    expect(output.every(x=>x===0)).toBe(true);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0][0][0]).toBe(.25);
  });
});
