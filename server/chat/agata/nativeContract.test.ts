/** Source-level checks only. Actual XCTest/WebRTC/audio verification belongs to the Mac. */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (path: string) => readFileSync(path, "utf8");
const chat = "ios/TalkHint/Chat/";
describe("Agata native delta source contracts (not an iOS runtime)", () => {
  it("keeps iOS 15 and pins the inspected iOS-12-compatible WebRTC binary", () => {
    const yaml = read("ios/project.yml");
    expect(yaml).toContain('iOS: "15.0"');
    expect(yaml).toContain('exactVersion: "156.0.0"');
  });
  it("starts Agata inline only for the current owner/conversation and retains legacy capture for rollback", () => {
    const controller = read(chat + "ChatViewController.swift");
    const start = controller.slice(controller.indexOf("@objc private func openVoiceMode()"),
      controller.indexOf("/// The header orb (Agata)"));
    expect(start).toContain("capabilities?.voiceMode?.available == true");
    expect(start).toContain("isCurrentOwner");
    expect(start).toContain("!CallManager.shared.hasPhoneAudioSession");
    expect(start).toContain("!agataVoice.isRunning, !agataVoice.isRecovering, !isHintFoxVoiceRunning");
    expect(start).toContain("agataVoice.start(conversationId: conversation.id,");
    expect(start).toContain("self.isCurrentOwner && self.currentConversation?.id == id");
    expect(start).not.toMatch(/present\(|pushViewController|ChatAgataViewController/);
    expect(read(chat + "ChatVoiceViewController.swift")).toContain("private let capture = ChatVoiceCapture()");
    expect(read(chat + "ChatVoiceCapture.swift")).toContain("AVAudioEngine");
  });
  it("reuses the header Orb and refreshes the ordinary chat transcript without a second screen", () => {
    const header = read(chat + "ChatAgataHeaderControl.swift");
    expect(header).toContain("UIHostingController(rootView: ChatVoiceOrbView");
    expect(header).toContain('accessibilityIdentifier = "chat-voice-header-orb"');
    expect(header).toContain("orbHost.rootView = ChatVoiceOrbView(phase: displayedPhase, level: level,");
    const inline = read(chat + "ChatAgataInline.swift");
    expect(inline).toContain("guard let self, self.session === voice, line != self.lastText");
    expect(inline).toContain("self.onTranscript?()");
    const controller = read(chat + "ChatViewController.swift");
    const wiring = controller.slice(controller.indexOf("private func makeAgataVoice()"),
      controller.indexOf("private func offerAgataRecovery()"));
    expect(wiring).toContain("let voice = ChatAgataInlineVoice(api: api)");
    expect(wiring).toContain("self.agataHeader.persona == .agata");
    expect(wiring).toContain("self.agataHeader.setVoiceState(phase, level: level)");
    expect(wiring).toContain("voice.onTranscript =");
    expect(wiring).toContain("await self.refreshVisibleConversation()");
    expect(inline).not.toMatch(/present\(|pushViewController|ChatAgataViewController/);
  });
  it("keeps voice authentication scoped and confirms ordinary cards only by an explicit reviewed button", () => {
    const api = read(chat + "ChatAgataAPI.swift");
    expect(api).toMatch(/request\("\/api\/chat-v1\/conversations\/\\\(conversationId\)\/agata",\s*method: "POST",[\s\S]*?authenticated: true/);
    expect(api).toContain('["joined", "stop"]');
    expect(api).toContain("ticket.conversationId == conversationId");
    const all = readdirSync(chat).filter(f => f.startsWith("ChatAgata")).map(f => read(chat + f)).join("\n");
    expect(all).not.toMatch(/confirmChatPlan|startSecretary|sendChatMessage|prepareTranscribe|chatSpeech/);
    const ui = read(chat + "ChatViewController.swift");
    const review = ui.slice(ui.indexOf("private func reviewPlan(message:"), ui.indexOf("private func isCurrentPlan("));
    expect(review).toContain("guard isCurrentOwner, isCurrentPlan(message), currentConversation?.id == message.conversationId");
    expect(review).toContain('UIAlertAction(title: NSLocalizedString("chat.plan.confirm.action"');
    expect(review).toContain("self?.confirmPlan(message: message, planHash: action.planHash)");
    const confirm = ui.slice(ui.indexOf("private func confirmPlan(message:"), ui.indexOf("private func decideMemory("));
    expect(confirm).toContain("currentAction.planHash == planHash");
    expect(confirm).toContain("api.confirmChatPlan(conversationId: message.conversationId,");
    expect(confirm).toContain("messageId: message.id, planHash: planHash)");
    expect(confirm).toContain("SecretaryTaskReviewViewController(phoneNumber: review.phoneNumber,");
    expect(confirm).not.toMatch(/startCall\(|createSecretaryTask\(|approvalText:/);
    expect(read(chat + "ChatAPI.swift")).toMatch(/request\("\/api\/chat-v1\/conversations\/\\\(conversationId\)\/messages\/\\\(messageId\)\/confirm-plan",\s*method: "POST", json: body, authenticated: true\)/);
    const leaving = ui.slice(ui.indexOf("override func viewWillDisappear("), ui.indexOf("override func viewDidLayoutSubviews("));
    expect(leaving).toContain("agataVoice.stop()");
  });
  it("keeps ephemeral credentials in memory and rejects signaling redirects", () => {
    const session = read(chat + "ChatAgataSession.swift");
    expect(session).toContain("URLSessionConfiguration.ephemeral");
    expect(session).toContain("completionHandler(nil)");
    expect(session).not.toMatch(/UserDefaults|Keychain|Logger|print\(/);
    expect(read(chat + "ChatAgataAPI.swift")).toContain("https://api.retellai.com/webrtc-proxy/");
  });
  it("sets voice-chat audio before creating the audio device and respects phone audio ownership", () => {
    const peer = read(chat + "ChatAgataPeer.swift");
    expect(peer.indexOf("try audio.setMode")).toBeLessThan(peer.indexOf("factory = RTCPeerConnectionFactory"));
    expect(peer).toContain("!CallManager.shared.hasPhoneAudioSession");
    expect(peer).not.toMatch(/try[?]?\s+audio\.setActive/);
    expect(peer).not.toMatch(/import\s+(?:CallKit|TwilioVoice)/);
  });
  it("stops local media before remote cleanup and handles late create/signaling receipts", () => {
    const s = read(chat + "ChatAgataSession.swift");
    expect(s.indexOf("peer.close()")).toBeLessThan(s.indexOf("if let ticket { cleanRemote"));
    expect(s).toContain('chatAgataOperation("joined"');
    expect(s).toContain("cleanRemote(created, signal: id)");
    expect(s).toContain("guard validOwner(), !closed, !Task.isCancelled");
  });
  it("uses measured received audio, bounded loss handling, and never retries paid admission", () => {
    expect(read(chat + "ChatAgataPeer.swift")).toContain("totalAudioEnergy");
    expect(read(chat + "ChatAgataPeer.swift")).toContain("7_000_000_000");
    const s = read(chat + "ChatAgataSession.swift");
    expect(s.match(/createChatAgata\(/g)).toHaveLength(1);
    expect(s).toContain("if misses >= 3");
  });
  it("has identical Agata localization keys in every existing app language", () => {
    const keys = (locale: string) => [...read(`ios/TalkHint/Resources/${locale}.lproj/Agata.strings`)
      .matchAll(/^"([^"]+)" = /gm)].map(m => m[1]).sort();
    const english = keys("en");
    expect(english).toEqual(["title", "connecting", "error", "unreconciled", "reviewRequired", "audioBusy",
      "alreadyCreated", "checkPrevious", "checkingPrevious", "recoveryReady", "recoveryUnavailable",
      "budget", "ended", "stop"].sort());
    for (const locale of ["en", "ru", "es", "uk", "kk"]) {
      const localized = keys(locale);
      expect(new Set(localized).size).toBe(localized.length);
      expect(localized).toEqual(english);
    }
  });
});
