import { afterEach, describe, expect, it, vi } from "vitest";
import { hintFoxDiagnostic } from "./diagnostics";
afterEach(() => vi.restoreAllMocks());
describe("HintFox privacy-safe technical diagnostics", () => {
  it("keeps only bounded metadata, never raw errors/headers/reasons/audio", () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    hintFoxDiagnostic({ event: "client_close", sessionId: "private-user-name", code: "secret-token",
      reason: "private speech", closeCode: 1006, sinceReadyMs: 22.6,
      readySeen: true, firstInputSeen: false, authorization: "Bearer secret",
      audio: "private-pcm", error: { message: "private-file.xlsx" } } as any);
    const value = JSON.parse(log.mock.calls[0][1] as string);
    expect(value).toEqual({ event: "client_close", code: "UNEXPECTED_ERROR", reason: "UNEXPECTED_ERROR",
      closeCode: 1006, sinceReadyMs: 23, readySeen: true, firstInputSeen: false });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private|secret-token|Bearer/);
  });
  it("ignores invalid event names, non-finite timings and bad status codes", () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    hintFoxDiagnostic({ event: "private speech" });
    expect(log).not.toHaveBeenCalled();
    hintFoxDiagnostic({ event: "ready", sinceReadyMs: Infinity, sinceConnectMs: -1, httpStatus: 1000, closeCode: 1 });
    expect(JSON.parse(log.mock.calls[0][1] as string)).toEqual({ event: "ready" });
  });
  it("logging failure cannot break a voice session", () => {
    vi.spyOn(console, "info").mockImplementation(() => { throw Error("sink failed"); });
    expect(() => hintFoxDiagnostic({ event: "ready" })).not.toThrow();
  });
  it("logs only allowlisted wire types and bounded ordering metadata", () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    hintFoxDiagnostic({ event: "wire_out", frameType: "audio.delta", seq: 12, epoch: 2, wireOrder: 19,
      clientReady: true, audio: "private-pcm", text: "private-speech" } as any);
    expect(JSON.parse(log.mock.calls[0][1] as string)).toEqual({
      event: "wire_out", frameType: "audio.delta", seq: 12, epoch: 2, wireOrder: 19, clientReady: true });
    hintFoxDiagnostic({ event: "wire_out", frameType: "private-speech", seq: -1, epoch: Infinity });
    expect(JSON.parse(log.mock.calls[1][1] as string)).toEqual({ event: "wire_out" });
  });
});
