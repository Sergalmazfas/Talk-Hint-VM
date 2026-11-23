import { describe,it,expect } from "vitest";
import { configuredProduct,fixtureAt as at } from "./productCycle.fixtures";
import { readProductSources,reportForProduct } from "./productSources";
import { productSnapshot } from "./productSnapshot";
import { productHash } from "./productHash";
import { existingLearningDocuments } from "./deployPacket";
import { teamLetterSchema, teamQASchema } from "../../shared/teamReview";
describe("normal canonical readers, never historical fallback",()=>{
  it("marks unavailable canonical source instead of copying another company",async()=>{
    const {m}=configuredProduct();
    const result=await readProductSources({repo:{readDocumentSnapshot:async()=>undefined} as any,owner:"owner",at,reports:[]});
    expect(result.books).toEqual([]);expect(result.unavailable.length).toBeGreaterThan(0);
    m.state.deploymentCycle!.product!.sources=result;
    expect(productSnapshot(m.state.deploymentCycle!.product!,at).criteria[0].status).toBe("не проверено");
  });
  it("does not attach a report by commit alone, other department or latest build",()=>{
    const {m,card}=configuredProduct(),c=m.state.deploymentCycle!;
    card.publications=[{id:"release-real",observedAt:at,build:{sourceHash:"actual",builtAt:at}}];
    const row={key:"report",lab_mode:"secretary",started_at:at,ended_at:at,metadata:{codeVersion:{sourceHash:"wrong",builtAt:at}},report:{}};
    expect(reportForProduct(row,c)).toBeNull();
    row.metadata.codeVersion.sourceHash="actual";expect(reportForProduct(row,c)?.qaAccepted).toBe(false);
    row.lab_mode="hint";expect(reportForProduct(row,c)).toBeNull();
    row.lab_mode="secretary";row.metadata.codeVersion.builtAt="old";expect(reportForProduct(row,c)).toBeNull();
  });
  it("ingests the actual Hint execution letter, only associates named criteria, and requires book/release/QA",()=>{
    const {m,card}=configuredProduct(),c=m.state.deploymentCycle!,p=c.product!;
    card.departments=["hint"];card.phase="released";
    card.criteria=[
      {id:"opening",department:"hint",text:"Начальная подсказка показана",maxWords:null},
      {id:"speed",department:"hint",text:"Ответ быстрее секунды",maxWords:null},
      {id:"length",department:"hint",text:"Короткая подсказка",maxWords:8},
    ];
    card.publications=[{id:"hint-release",observedAt:at,build:{sourceHash:"hint-build",builtAt:at}}];
    const checks=()=>[1,2,3,4].map(duty=>({duty,confirmed:true,evidence:"Подсказка показана перед ответом",note:null}));
    const qa=teamQASchema.parse({intake_checks:checks(),author_checks:checks(),missed:[],execution:"План выполнен",
      broken_at:null,issues:[],note:"Сверены источники"});
    const letter=teamLetterSchema.parse({summary_ru:"Кейс найден",quality_ru:"Сверено с QA",limitations_ru:[],proposals_ru:[],
      execution:"Ожидание: Начальная подсказка показана → Факт: сработало: показана перед ответом.\n"+
        "Ожидание: Короткая подсказка → Факт: сработало: сказана коротко.\nКейс найден, цель достигнута.",
      broken_at:"Не установлено",found:"Кейс у сотрудника"});
    const row:any={key:"actual-hint-shape",lab_mode:"hint",started_at:at,ended_at:at,
      metadata:{codeVersion:{sourceHash:"hint-build",builtAt:at}},
      report:{qa_status:"QA: принято",team_review:{confirmed:true,deploymentAssignmentId:"hint-release",qa,letter}}};
    const report=reportForProduct(row,c)!;
    expect(report.qaAccepted).toBe(true);expect(report.headSummary).toBe(letter.execution);
    expect(report.facts.map(f=>f.status)).toEqual(["подтверждено","не проверено","подтверждено"]);
    p.sources.at=at;p.sources.reports=[report];
    const book={id:existingLearningDocuments["product-manager-specialist"],revision:1340,hash:"fixture",updatedAt:at,url:"/book",
      text:JSON.stringify({proposedLessons:[{kind:"plan_fact",releaseId:"hint-release",
        sourceRefs:[report.id,`report-hash:${productHash(report)}`]}]})};
    p.sources.books=[book];
    expect(productSnapshot(p,at).criteria.map(x=>x.status)).toEqual(["подтверждено","не проверено","не проверено"]);
    p.sources.books=[];expect(productSnapshot(p,at).criteria[0].status).toBe("не проверено");
    p.sources.books=[book];
    row.report.team_review.qa.author_checks[0].confirmed=false;
    p.sources.reports=[reportForProduct(row,c)!];expect(productSnapshot(p,at).criteria[0].status).toBe("не проверено");
    row.report.team_review.qa=qa;row.report.team_review.deploymentAssignmentId="other";
    expect(reportForProduct(row,c)!.qaAccepted).toBe(false);
    row.metadata.codeVersion.sourceHash="old";expect(reportForProduct(row,c)).toBeNull();
  });
  it("does not promote generic Hint execution or a verified failure to success",()=>{
    const {m,card}=configuredProduct(),c=m.state.deploymentCycle!;
    card.departments=["hint"];card.criteria=[{id:"opening",department:"hint",text:"Первая подсказка",maxWords:null}];
    card.publications=[{id:"hint-release",observedAt:at,build:{sourceHash:"h",builtAt:at}}];
    const row:any={key:"h",lab_mode:"hint",started_at:at,ended_at:at,metadata:{codeVersion:{sourceHash:"h",builtAt:at}},
      report:{team_review:{letter:{summary_ru:"Сводка",quality_ru:"Проверка",limitations_ru:[],proposals_ru:[],
        execution:"Все ожидания выполнены",broken_at:"нет",found:"нет"}}}};
    expect(reportForProduct(row,c)!.facts[0].status).toBe("не проверено");
    row.report.team_review.letter.execution="Ожидание: Первая подсказка → Факт: не сработало: не показана";
    const report=reportForProduct(row,c)!;
    expect(report.facts[0].text).toContain("не сработало");expect(report.facts[0].status).toBe("не проверено");
  });
});
