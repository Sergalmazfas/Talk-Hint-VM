/** Local CDP only; uses the normal temporary Dev Bearer session, never an auth
 * bypass. The one instrumented JS response exposes existing UI functions to
 * feed synthetic STT without requesting a real microphone/Zoom device. */
import {spawn} from "node:child_process";
import {mkdir,writeFile} from "node:fs/promises";
import WebSocket from "ws";
import {createServer} from "node:net";
export async function smokeBrowser(origin:string,token:string,source:string){
  const port=await new Promise<number>((resolve,reject)=>{
    const server=createServer();server.once("error",reject);
    server.listen(0,"127.0.0.1",()=>{const port=(server.address() as any).port;server.close(()=>resolve(port));});
  });
  const chrome=spawn("/repl/tools/bin/chromium",["--headless","--no-sandbox","--disable-gpu",
    "--autoplay-policy=no-user-gesture-required",
    "--remote-debugging-address=127.0.0.1",`--remote-debugging-port=${port}`,
    `--user-data-dir=/tmp/meeting-hint-chrome-${port}`,"about:blank"],{stdio:"ignore"});
  let ws:WebSocket|undefined;
  try{
    let targets:any;
    for(let i=0;i<100;i++){
      try{targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();if(targets.length)break;}catch{}
      await new Promise(r=>setTimeout(r,100));
    }
    ws=new WebSocket(targets.find((t:any)=>t.type==="page").webSocketDebuggerUrl);
    await new Promise<void>((r,j)=>{ws!.once("open",r);ws!.once("error",j);});
    let seq=0;const pending=new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void}>();
    const call=(method:string,params:any={})=>new Promise<any>((resolve,reject)=>{
      const id=++seq;pending.set(id,{resolve,reject});ws!.send(JSON.stringify({id,method,params}));
    });
    ws.on("message",data=>{
      const e=JSON.parse(data.toString());
      if(e.id){const p=pending.get(e.id);pending.delete(e.id);e.error?p?.reject(Error(e.error.message)):p?.resolve(e.result);}
      if(e.method==="Fetch.requestPaused"){
        const p=e.params;
        if(p.request.url===origin+"/admin/meeting/meeting.js"){
          void call("Fetch.fulfillRequest",{requestId:p.requestId,responseCode:200,
            responseHeaders:[{name:"Content-Type",value:"application/javascript"}],
            body:Buffer.from(source+`\nwindow.meetingSmoke={requestHint,hideHint,
              setSession(s){meeting=s;connectionHealthy=true;runEpoch=0;
                document.getElementById("liveHint").hidden=false;document.querySelector(".empty").hidden=true;},
              source(t,text,end){hideHint();latestGuest=t;document.getElementById("guestText").textContent=text;
                return requestHint(meeting.id,t,end,0);}};`).toString("base64")});
        }else if(p.request.url===origin+"/admin/meeting/capture-worklet.js"){
          // Worklet fetches do not inherit Network.extraHTTPHeaders. Forward
          // the same ordinary temporary owner Bearer, never make assets public.
          void call("Fetch.continueRequest",{requestId:p.requestId,
            headers:Object.entries({...p.request.headers,Authorization:`Bearer ${token}`}).map(([name,value])=>({name,value}))});
        }else void call("Fetch.continueRequest",{requestId:p.requestId});
      }
    });
    await call("Page.enable");await call("Network.enable");
    await call("Network.setExtraHTTPHeaders",{headers:{Authorization:`Bearer ${token}`}});
    await call("Fetch.enable",{patterns:[
      {urlPattern:origin+"/admin/meeting/meeting.js",requestStage:"Request"},
      {urlPattern:origin+"/admin/meeting/capture-worklet.js",requestStage:"Request"}]});
    await call("Emulation.setDeviceMetricsOverride",{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
    const evaluate=async(expression:string)=>{
      const r=await call("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
      if(r.exceptionDetails)throw Error("BROWSER_SCRIPT_FAILED");return r.result?.value;
    };
    await call("Page.navigate",{url:origin+"/admin/meeting"});
    for(let i=0;i<150;i++){
      if(await evaluate("!!window.meetingSmoke"))break;
      if(i===149)throw Error("BROWSER_PAGE_NOT_AUTHENTICATED_OR_READY");
      await new Promise(r=>setTimeout(r,100));
    }
    return {evaluate,async offline(value:boolean){
      await call("Network.emulateNetworkConditions",{offline:value,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    },async screenshot(path:string){
      await mkdir(path.slice(0,path.lastIndexOf("/")),{recursive:true});
      const image=await call("Page.captureScreenshot",{format:"png",captureBeyondViewport:false});
      await writeFile(path,Buffer.from(image.data,"base64"));
    },async close(){ws?.close();chrome.kill();}};
  }catch(e){ws?.close();chrome.kill();throw e;}
}
