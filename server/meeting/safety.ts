/** Energy gate, not speech recognition. Uses the browser's .012 RMS floor
 * averaged over 100ms, so isolated low-noise peaks do not open a paid session.
 * Loud noise is NOT proved to be speech; the language gate is still mandatory. */
export function hasVoiceEnergy(pcm:Buffer):boolean {
  for(let start=0;start<pcm.length;start+=4800){
    const end=Math.min(start+4800,pcm.length);
    let sum=0;
    for(let i=start;i<end;i+=2)sum+=(pcm.readInt16LE(i)/32768)**2;
    if(Math.sqrt(sum/((end-start)/2))>.012)return true;
  }
  return false;
}
/** Narrow fail-closed check for explicit digit substitutions. This does NOT
 * verify meaning, names, written-out numerals, punctuation or date semantics.
 * Different digit rendering (e.g. words instead of digits) requires repetition,
 * never automatic replacement of the provider's text or audio. */
export function digitMismatch(source:string,target:string):boolean {
  const tokens=(s:string)=>(s.match(/\d+/g)||[]).sort();
  const a=tokens(source),b=tokens(target);
  return a.length>0&&JSON.stringify(a)!==JSON.stringify(b);
}
