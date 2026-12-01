import {describe,expect,it} from "vitest";
import {digitMismatch,hasVoiceEnergy} from "./safety";
describe("bounded digit safety, not a semantic quality certificate",()=>{
  it.each([
    ["Мой адрес 215, квартира 12","My address is 205, apartment 12",true],
    ["Мой адрес 215, квартира 12","My address is 215, apartment 12",false],
    ["21 ноября 2026","November 21, 2026",false],
    ["March 15th at 10:30, $250","15 марта в 10:30, 250 долларов",false],
    ["Дом 215","Building two hundred fifteen",true],
    ["Номер 0015","Number 15",true],
    ["Документ не подписан","The document is signed",false],
    ["Двести пятнадцать","Two hundred five",false],
  ])("%s → %s",(source,target,expected)=>expect(digitMismatch(source,target)).toBe(expected));
  it("energy alone cannot reject loud noise or prove intelligible speech",()=>{
    expect(hasVoiceEnergy(Buffer.alloc(4800))).toBe(false);
    expect(hasVoiceEnergy(Buffer.alloc(4800,4))).toBe(true);
  });
});
