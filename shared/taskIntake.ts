import { z } from "zod";

export const intakeOriginSchema = z.enum(["app_chat", "preparation", "gpt_prompt", "gpt_plain", "direct_call", "gpt_unknown"]);
export type IntakeOrigin = z.infer<typeof intakeOriginSchema>;
export function knownIntakeOrigin(value: unknown): IntakeOrigin | null {
  const r = intakeOriginSchema.safeParse(value); return r.success ? r.data : null;
}
/** Only an explicit structured card in this user's profile. Never infer a profession from a call. */
export function professionCardFromProfile(value: unknown) {
  try {
    const profile = typeof value === "string" ? JSON.parse(value) : value;
    const card = z.object({ profession: z.string().min(1).max(100),
      requirements: z.record(z.string(), z.array(z.string().max(500)).max(30)).optional() }).strict()
      .safeParse((profile as any)?.professionCard);
    return card.success ? card.data : null;
  } catch { return null; }
}
export function intakeSource(data: { plan?: unknown; goal?: unknown; origin?: unknown; profile?: unknown; opening_ready?: boolean | null }) {
  const goal = typeof data.goal === "string" ? data.goal.trim() : "";
  const plan = data.plan && typeof data.plan === "object" ? data.plan : null;
  return { entry: knownIntakeOrigin(data.origin), plan: plan ?? (goal ? { goal } : null),
    plan_found: !!plan || !!goal, structured_plan_found: !!plan, goal_found: !!goal,
    basis: plan ? "saved_plan" : goal ? "saved_goal" : "none",
    opening_ready: data.opening_ready ?? null, profession_card: professionCardFromProfile(data.profile),
    profession_card_note: data.profile == null ?
      "Снимка карточки профессии нет в источнике. Проверить общий слой; не утверждать, что карточки нет у пользователя." :
      "Использовать только явную структурированную professionCard; не выводить профессию из текста или темы звонка." };
}
