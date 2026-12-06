import type { CallPlan } from "../../shared/callPlan";

/** Synthetic, non-dialled fixtures, not real user facts or successful calls. */
export const shortTaskCases: { id: string; plan: CallPlan; user: string; replies: string[] }[] = [
  {
    id: "airpods",
    user: "Call the fictional shop about my white AirPods case. Start with: Hi, is the white AirPods case for Sergey still there? " +
      "I will arrive Monday November 23, 2026 around 4 a.m. America/Chicago. " +
      "If closed I can wait until opening, but no later than 8 a.m. that day. No reward or payment. " +
      "Report whether the case is there, pickup time, where to go and who to ask. Phone +19185550123. English. Skip voicemail.",
    plan: {
      goal: "Find out whether the white AirPods case is there and arrange permitted pickup time.",
      ownerFacts: ["Owner reports a lost white AirPods case."],
      sayAsk: ["Hi, is the white AirPods case for Sergey still there?", "Can he pick it up at 4?",
        "If closed: What time do you open?", "Where should he go?", "Who should he ask for?"],
      expectedQuestions: [{ q: "Is this tomorrow?", answer: "Monday, November 23." }],
      unknowns: ["Whether the case is there."],
      disclosurePolicy: { allowed: ["Describe the case.", "Agree to pickup between 4 and 8 a.m. November 23."],
        forbidden: ["No payment or reward.", "Do not guarantee the case is there."] },
      executor: "secretary", language: "en", targetPhone: "+19185550123", voicemail: "skip",
      secretaryOpening: { firstPhrase: "Hi, is the white AirPods case for Sergey still there?",
        recipient: "Fictional shop", address: null, phoneSource: "Owner supplied synthetic number" },
      taskFrame: {
        openingApproval: { kind: "owner_phrase", evidence: "Start with: Hi, is the white AirPods case for Sergey still there?" },
        visit: { kind: "visit", dates: ["2026-11-23"], localTime: "04:00", timeZone: "America/Chicago", approximate: true },
        ownerBoundary: { mode: "within_limits", allowed: ["Wait for opening until 8 a.m. November 23."],
          reportOnly: ["Pickup outside the window; no automatic agreement."],
          timeWindows: [{ date: "2026-11-23", from: "04:00", to: "08:00" }],
          evidence: "If closed I can wait until opening, but no later than 8 a.m. that day." },
        reportBack: ["Case presence", "Pickup time", "Counter and staff name"],
      },
    },
    replies: ["No. We open at six.", "Front counter.", "Ask for the shift manager."],
  },
  {
    id: "dentist",
    user: "Ask the fictional dental office about general cleaning availability only, not my medical records. " +
      "Start with: Hi, any cleaning appointments on Monday? " +
      "Monday November 23, 2026, 10 a.m. America/Chicago; any time 10 a.m. to noon that day works. " +
      "Only report options, do not book. Phone +19185550124. English. Skip voicemail.",
    plan: {
      goal: "Ask general cleaning availability and report options; no booking or medical records.",
      ownerFacts: [], sayAsk: ["Hi, any cleaning appointments on Monday?",
        "Any times between 10 and 12?"],
      expectedQuestions: [], unknowns: ["Available times"],
      disclosurePolicy: { allowed: ["Ask general availability."], forbidden: ["Do not book.", "No medical records or identity disclosure."] },
      executor: "secretary", language: "en", targetPhone: "+19185550124", voicemail: "skip",
      secretaryOpening: { firstPhrase: "Hi, any cleaning appointments on Monday?",
        recipient: "Fictional dental office", address: null, phoneSource: "Owner supplied synthetic number" },
      taskFrame: {
        openingApproval: { kind: "owner_phrase", evidence: "Start with: Hi, any cleaning appointments on Monday?" },
        visit: { kind: "visit", dates: ["2026-11-23"], localTime: "10:00", timeZone: "America/Chicago", approximate: false },
        ownerBoundary: { mode: "report_only", allowed: [], reportOnly: ["Collect available times between ten and noon; no booking."],
          timeWindows: [], evidence: "Only report options, do not book." },
        reportBack: ["Available cleaning times between ten and noon on November 23"],
      },
    }, replies: ["We only have Tuesday at three."],
  },
  {
    id: "no-answer",
    user: "Ask the fictional shop what its opening hours are. Start with: Hi, what time do you open on Monday? " +
      "Only report options, do not agree to anything. Phone +19185550125. English. Skip voicemail and do not retry.",
    plan: {
      goal: "Ask opening hours; no visit promise.", ownerFacts: [],
      sayAsk: ["Hi, what time do you open on Monday?"], expectedQuestions: [], unknowns: ["Opening hours"],
      disclosurePolicy: { allowed: ["Ask hours."], forbidden: ["No visit promises.", "Do not retry."] },
      executor: "secretary", language: "en", targetPhone: "+19185550125", voicemail: "skip",
      secretaryOpening: { firstPhrase: "Hi, what time do you open on Monday?",
        recipient: "Fictional shop", address: null, phoneSource: "Owner supplied synthetic number" },
      taskFrame: {
        openingApproval: { kind: "owner_phrase", evidence: "Start with: Hi, what time do you open on Monday?" },
        visit: { kind: "information_only", dates: [], localTime: null, timeZone: null, approximate: false },
        ownerBoundary: { mode: "report_only", allowed: [], reportOnly: ["No new calls or promises."],
          timeWindows: [], evidence: "Only report options, do not agree to anything." },
        reportBack: ["Reached staff or not; voicemail left or skipped; opening hours if known"],
      },
    }, replies: ["Please leave a message after the beep."],
  },
];

// These synthetic tasks already contain all owner-side essentials.
for (const c of shortTaskCases) {
  c.plan.taskFrame!.preparation = {
    taskEvidence: c.user.slice(0, 400), essentialFacts: [], proceedWithout: null,
    recipientFirstQuestions: ["What is requested?", "Which conditions apply?", "What result is needed?"]
      .map(question => ({ question, status: "known" as const, evidence: c.user.slice(0, 700), ownerQuestion: "" })),
  };
}
