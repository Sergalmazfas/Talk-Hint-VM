/** A neutral acknowledgement is NOT authorization, a plan edit, or a tool request. */
export function isPlanAcknowledgement(text: string) {
  const normalized = text.normalize("NFKC").trim().toLowerCase().replace(/[.!]+$/, "").trim();
  return ["да", "yes", "sí", "si", "ок", "ok", "okay", "понятно", "хорошо", "vale", "так", "иә"]
    .includes(normalized);
}
export function planAcknowledgementReply(language: string, executor: string, confirmed: boolean) {
  if (executor === "hint" && confirmed) return ({
    ru: "План Hint уже сохранён.", es: "El plan de Hint ya está guardado.",
    uk: "План Hint уже збережено.", kk: "Hint жоспары сақталған.",
  } as Record<string, string>)[language] ?? "The Hint plan is already saved.";
  if (executor === "hint") return ({
    ru: "Сохраните план кнопкой на карточке Hint.", es: "Guarda el plan con el botón de la tarjeta de Hint.",
    uk: "Збережіть план кнопкою на картці Hint.", kk: "Жоспарды Hint карточкасындағы түймемен сақтаңыз.",
  } as Record<string, string>)[language] ?? "Save the plan using the button on the Hint card.";
  if (confirmed) return ({
    ru: "Поручение уже подтверждено. Нажмите Start.", es: "La tarea ya está confirmada. Pulsa Start.",
    uk: "Доручення вже підтверджено. Натисніть Start.", kk: "Тапсырма расталған. Start басыңыз.",
  } as Record<string, string>)[language] ?? "The task is already confirmed. Press Start.";
  return ({
    ru: "Подтвердите поручение кнопкой на карточке, затем нажмите Start.",
    es: "Confirma con el botón de la tarjeta y después pulsa Start.",
    uk: "Підтвердьте доручення кнопкою на картці, потім натисніть Start.",
    kk: "Тапсырманы карточкадағы түймемен растаңыз, содан кейін Start басыңыз.",
  } as Record<string, string>)[language] ?? "Confirm using the card button, then press Start.";
}
