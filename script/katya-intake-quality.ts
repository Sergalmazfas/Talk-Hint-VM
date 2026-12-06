/**
 * Evaluation criteria ONLY for the unchanged five synthetic requests.
 * Never imported by runtime prompts, collectors or HTTP handlers.
 */
const criteria: Record<string, { label: string; pattern: RegExp }[]> = {
  tire: [
    { label: "Размер", pattern: /295\/75R22\.5/i },
    { label: "Ось", pattern: /рулев/i },
    { label: "Бренд или «любой» от владельца", pattern: /бренд\s+любой|любой\s+бренд/i },
  ],
  generator: [
    { label: "Мощность", pattern: /5\s*кВт/i },
    { label: "Фаза", pattern: /однофаз/i },
    { label: "Напряжение", pattern: /220/ },
  ],
  table: [
    { label: "Складной", pattern: /складн/i },
    { label: "Вес", pattern: /15\s*кг/i },
    { label: "Габариты", pattern: /185\s*(?:на|[xх×])\s*70/i },
  ],
  dentist: [
    { label: "Что беспокоит", pattern: /болит зуб|зубная боль/i },
    { label: "Страховка/оплата", pattern: /страховки\s+нет|оплата\s+самостоятельно|без страховки/i },
  ],
  sofa: [
    { label: "Размер", pattern: /200\s*см/i },
    { label: "Материал", pattern: /ткан/i },
    { label: "Бюджет", pattern: /600/ },
  ],
};

export function assessSyntheticIntake(id: string, plan: unknown, ownerData: string, noReasks: boolean, withinLimit: boolean) {
  const rules = criteria[id];
  if (!rules) throw Error("UNKNOWN_SYNTHETIC_CASE");
  const text = JSON.stringify(plan ?? null);
  const checks = rules.map(c => ({ label: c.label, passed: !!plan && c.pattern.test(ownerData) && c.pattern.test(text) }));
  return { passed: !!plan && noReasks && withinLimit && checks.every(c => c.passed), checks };
}
