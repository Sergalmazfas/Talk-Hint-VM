import { describe, expect, it } from "vitest";
import { normalizeChatSpeech, speechLanguage } from "./speechText";

describe("Chat-only free deterministic normalization, original facts unchanged", () => {
  it.each([
    ["en", "$189", "one hundred eighty nine dollars"],
    ["es", "$189", "ciento ochenta y nueve dólares"],
    ["ru", "$189", "сто восемьдесят девять долларов"],
    ["en", "3.1 cubic feet", "three point one cubic feet"],
    ["es", "3.1 pies cúbicos", "tres coma uno pies cúbicos"],
    ["ru", "3.1 кубического фута", "три целых одна десятая кубического фута"],
    ["en", "$189.50", "one hundred eighty nine dollars and fifty cents"],
    ["es", "$1,250.01", "mil doscientos cincuenta dólares y un centavo"],
    ["ru", "$21.02", "двадцать один доллар два цента"],
  ] as const)("%s: %s", (lang, raw, expected) => expect(normalizeChatSpeech(raw, lang)).toBe(expected));
  it.each(["en", "es", "ru"] as const)("speaks each phone digit including zero in %s", lang => {
    const text = normalizeChatSpeech("+1 (202) 555-0147", lang);
    expect(text).not.toMatch(/\d/);
    expect(text).toBe(({
      en: "plus one two zero two five five five zero one four seven",
      es: "más uno dos cero dos cinco cinco cinco cero uno cuatro siete",
      ru: "плюс один два ноль два пять пять пять ноль один четыре семь",
    })[lang]);
  });
  it("keeps address words, expands road/ZIP, and does not alter the source object", () => {
    const original = { text: "350 Park Ridge Rd, Sullivan, MO 63080." };
    expect(normalizeChatSpeech(original.text, "en"))
      .toBe("three hundred fifty Park Ridge Road, Sullivan, Missouri six three zero eight zero.");
    expect(original.text).toBe("350 Park Ridge Rd, Sullivan, MO 63080.");
  });
  it("does not round long identifiers through JavaScript Number", () => {
    expect(normalizeChatSpeech("1234567890123456789", "en"))
      .toBe("one two three four five six seven eight nine zero one two three four five six seven eight nine");
  });
  it("uses source language, not iPhone UI locale", () => {
    expect(speechLanguage("Цена и телефон")).toBe("ru");
    expect(speechLanguage("Precio y capacidad")).toBe("es");
    expect(speechLanguage("Price and capacity")).toBe("en");
  });
});
