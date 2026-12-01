/** Pure aggregate accounting for the explicitly authorized $20 Dev probes.
 * Parent spend includes all historical unknown reservations, never zero.
 */
export function probeOccupied(prior:number,entries:Record<string,{reserve:number;bound:number|null}>):number {
  if(!Number.isSafeInteger(prior)||prior<0||prior>20_000_000)throw Error("INVALID_PRIOR_SPEND");
  let sum=prior;
  for(const e of Object.values(entries)){
    if(!Number.isSafeInteger(e.reserve)||e.reserve<=0||e.reserve>20_000_000||
      (e.bound!==null&&(!Number.isSafeInteger(e.bound)||e.bound<0||e.bound>e.reserve)))throw Error("INVALID_PROBE_ENTRY");
    sum+=e.bound??e.reserve;
  }
  if(!Number.isSafeInteger(sum)||sum>20_000_000)throw Error("AGGREGATE_CAP_EXCEEDED");
  return sum;
}
export function assertProbeRoom(prior:number,entries:Record<string,{reserve:number;bound:number|null}>,amount:number){
  if(!Number.isSafeInteger(amount)||amount<=0||probeOccupied(prior,entries)+amount>20_000_000)
    throw Error("AGGREGATE_CAP_EXCEEDED");
}
