import { describe, it, expect } from "vitest";
import { canServeLibraryReply } from "../hintReplyPolicy";

describe("short context-safe library replies", () => {
  const base = { goal: "Find my case", guest: "Please wait", ownerHasSpoken: false };
  it("cannot turn a profession/library into a missing call purpose", () => {
    expect(canServeLibraryReply({ ...base, goal: null, en: "I'm calling about AI applications." })).toBe(false);
  });
  it("keeps short replies but falls through to Brain instead of truncating long identifiers", () => {
    expect(canServeLibraryReply({ ...base, en: "Sure, I'll wait." })).toBe(true);
    expect(canServeLibraryReply({ ...base, en: "I am calling about the long identifier that must never be truncated." })).toBe(false);
    expect(canServeLibraryReply({ ...base, en: "Yes. Could you repeat that?" })).toBe(false);
  });
  it("requires context-aware Brain before repeating a question or business greeting", () => {
    expect(canServeLibraryReply({ ...base, guest: "McDonald's, how may I help you?",
      en: "Is this McDonald's?" })).toBe(false);
    expect(canServeLibraryReply({ ...base, ownerHasSpoken: true,
      en: "Has anyone found the case?" })).toBe(false);
  });
});
