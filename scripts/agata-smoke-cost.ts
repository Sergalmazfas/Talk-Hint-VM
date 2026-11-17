import { CHAT_INSTRUCTIONS, CHAT_MODEL, CHAT_VOICE_INSTRUCTIONS, PLAN_PROPOSAL_TOOL, limitedHistory } from "../server/chat/provider";
import { chatIntakeInstructions } from "../server/chat/intake";
import { PLACES_TOOL } from "../server/chat/places";

/** Fixture accounting only. Never call an unreported, cancelled request "free".
 * Sequential provider rounds yield usage before starting the next round, so at most
 * ONE unreported request can be in flight per interrupted generation.
 * No files, profile, phone context or saved review exist in these controlled fixtures.
 */
export function smokeCost(result:any) {
  const messages:any[]=result.messages??[];
  if(messages.some(m=>!Number.isSafeInteger(m.sequence)))throw Error("MISSING_FIXTURE_SEQUENCE");
  let model=0;
  const pending:any[]=[];
  for(const message of messages.filter(m=>m.role==="assistant"&&!m.usage?.fixtureSeed&&m.sequence>(result.beforeSequence??0))){
    const usage=message.usage;
    const known=Number.isSafeInteger(usage?.input_tokens)&&usage.input_tokens>=0&&
      Number.isSafeInteger(usage?.output_tokens)&&usage.output_tokens>=0;
    if(known)model+=(usage.input_tokens*2.5+usage.output_tokens*10)/1e6;
    if(message.status==="complete"&&known)continue;
    if(usage?.rounds?.length){model+=0.65;pending.push({sequence:message.sequence,upperUsd:0.65,reason:"later_round_input_not_reconstructed"});continue;}
    const before=messages.filter(m=>m.sequence<message.sequence);
    const previousUser=[...before].reverse().find(m=>m.role==="user");
    const history=limitedHistory(before.map(m=>m===previousUser?{...m,status:"complete"}:m) as any);
    if(history.some(m=>m.action||m.context)){model+=0.65;pending.push({sequence:message.sequence,upperUsd:0.65,reason:"nonfixture_context"});continue;}
    const payload={
      model:CHAT_MODEL,instructions:CHAT_INSTRUCTIONS+CHAT_VOICE_INSTRUCTIONS+chatIntakeInstructions(true)+`\nApp UI language: ${result.language}.`,
      input:history.map(m=>({role:m.role,content:[{type:"input_text",text:m.text}]})),
      tools:[PLAN_PROPOSAL_TOOL,PLACES_TOOL],max_output_tokens:6000,stream:true,store:false,parallel_tool_calls:false,reasoning:{effort:"low"},
    };
    const bytes=Buffer.byteLength(JSON.stringify(payload));
    // Token count <= UTF8 bytes + a deliberately oversized 4096-token protocol allowance.
    // $2.50/M conservatively includes input/cache-write tariff; output $10/M, no Fast tier.
    const upper=Math.ceil(((bytes+4096)*2.5+6000*10))/1e6;
    model+=upper;pending.push({sequence:message.sequence,requestBytes:bytes,maxOutputTokens:6000,upperUsd:upper});
  }
  const voiceReserve=result.billedMilliseconds==null?0.1:Math.ceil(result.billedMilliseconds/1000)/60*0.1;
  const providerUsd=typeof result.providerCost?.combined_cost==="number"?result.providerCost.combined_cost/100:0;
  return {costUpperUsd:Math.max(providerUsd,voiceReserve)+model,providerReportedUsd:providerUsd,
    modelKnownAndHeldUpperUsd:model,unreportedRequests:pending,tariff:{inputPerMillion:2.5,outputPerMillion:10}};
}
