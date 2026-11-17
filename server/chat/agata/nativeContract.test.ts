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
  it("switches only the Orb entry and retains the legacy capture/speech implementation", () => {
    expect(read(chat + "ChatViewController.swift")).toContain("let controller = ChatAgataViewController");
    expect(read(chat + "ChatVoiceViewController.swift")).toContain("private let capture = ChatVoiceCapture()");
    expect(read(chat + "ChatVoiceCapture.swift")).toContain("AVAudioEngine");
  });
  it("reuses the existing Orb and the two-line transcript", () => {
    const ui = read(chat + "ChatAgataViewController.swift");
    expect(ui).toContain("UIHostingController(rootView: ChatVoiceOrbView");
    expect(ui).toContain("lastLine.numberOfLines = 2");
    expect(ui).toContain("view.safeAreaLayoutGuide");
    expect(ui.indexOf("view.addSubview(stack)")).toBeLessThan(ui.indexOf("host.view.heightAnchor.constraint"));
  });
  it("uses scoped authentication and the gated card endpoint, never a model launch", () => {
    const api = read(chat + "ChatAgataAPI.swift");
    expect(api).toContain("/api/chat-v1/conversations/\\(conversationId)/agata");
    expect(api).toContain('["joined", "stop"]');
    expect(api).toContain("ticket.conversationId == conversationId");
    const all = readdirSync(chat).filter(f => f.startsWith("ChatAgata")).map(f => read(chat + f)).join("\n");
    expect(api).toContain("/api/chat-v1/agata/\\(sessionId)/confirm");
    expect(all).not.toMatch(/confirmChatPlan|startSecretary|sendChatMessage|prepareTranscribe|chatSpeech/);
    const ui = read(chat + "ChatAgataViewController.swift");
    expect(ui).toContain("planCard.show(message)");
    expect(ui).toContain('voice.confirm(message, mode: mode)');
    expect(ui.indexOf("voice.stop() // Release Orb audio")).toBeLessThan(ui.indexOf("planRunner.start"));
    expect(ui).toContain("self?.approval?.cancel()");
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
    expect(english).toHaveLength(10);
    for (const locale of ["ru", "es", "uk", "kk"]) expect(keys(locale)).toEqual(english);
  });
});
