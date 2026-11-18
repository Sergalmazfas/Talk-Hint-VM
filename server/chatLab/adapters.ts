import type { LabVariant, LabReply, LabMessage, LabUsage } from "../../shared/chatLab";
import { bounded, fail } from "./contracts";

export interface LabAdapter {
  preflight(model: string): Promise<{ available: boolean; provider: string; note: string }>;
  generate(v: LabVariant, messages: LabMessage[], signal: AbortSignal): Promise<LabReply>;
}
export const providerOf = (model: string) => model.startsWith("claude-") ? "anthropic" : model.startsWith("gemini-") ? "google" : "openai";
export function configured(model: string) {
  return !!(providerOf(model) === "anthropic" ? process.env.ANTHROPIC_API_KEY :
    providerOf(model) === "google" ? process.env.GEMINI_API_KEY || process.env.GEMINI_API_KAY : process.env.OPENAI_API_KEY);
}
function usage(input: unknown, output: unknown, raw: unknown): LabUsage | undefined {
  return Number.isSafeInteger(input) && Number.isSafeInteger(output) && Number(input) >= 0 && Number(output) >= 0
    ? { input: Number(input), output: Number(output), raw } : undefined;
}
export class ExistingProviderAdapter implements LabAdapter {
  constructor(private http: typeof fetch = fetch) {}
  private endpoint(model: string) {
    const provider = providerOf(model);
    if (!configured(model)) fail("LAB_MODEL_NOT_CONFIGURED", 503);
    if (provider === "anthropic") return { provider, base: "https://api.anthropic.com/v1",
      headers: { "x-api-key": process.env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01" } as Record<string, string> };
    if (provider === "google") return { provider, base: "https://generativelanguage.googleapis.com/v1beta",
      headers: { "x-goog-api-key": (process.env.GEMINI_API_KEY || process.env.GEMINI_API_KAY)! } as Record<string, string> };
    return { provider, base: "https://api.openai.com/v1",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` } as Record<string, string> };
  }
  private async request(model: string, path: string, body?: unknown, signal?: AbortSignal) {
    const e = this.endpoint(model);
    // Sole network boundary: three fixed provider origins, no redirects, no caller-controlled URLs.
    const r = await this.http(e.base + path, { method: body === undefined ? "GET" : "POST", redirect: "error",
      headers: { ...e.headers, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: signal ?? AbortSignal.timeout(15000) });
    const requestId = r.headers.get("x-request-id") || r.headers.get("request-id") || undefined;
    // Provider error bodies may contain echoed private context/credentials; never log them.
    if (!r.ok) throw Object.assign(Error(`LAB_PROVIDER_HTTP_${r.status}`), { status: 502, requestId });
    const text = await r.text();
    if (Buffer.byteLength(text) > 1_000_000) fail("LAB_PROVIDER_RESPONSE_TOO_LARGE", 502);
    return { b: JSON.parse(text), requestId };
  }
  async preflight(model: string) {
    const provider = providerOf(model);
    const path = provider === "google" ? `/models/${encodeURIComponent(model)}` : `/models/${encodeURIComponent(model)}`;
    const { b } = await this.request(model, path);
    if (!b.id && !b.name) fail("LAB_MODEL_METADATA_INVALID", 502);
    return { available: true, provider, note: "Метаданные доступны. Это не проверка генерации, tool schemas или тарифа." };
  }
  async generate(v: LabVariant, messages: LabMessage[], signal: AbortSignal): Promise<LabReply> {
    bounded(messages, 120000); const provider = providerOf(v.model);
    let b: any, requestId: string | undefined;
    if (provider === "openai") {
      const input = messages.flatMap((m): any[] => m.role === "tool"
        ? [{ type: "function_call_output", call_id: m.callId, output: m.text }]
        : m.role === "assistant" && m.wire ? m.wire : [...(m.text ? [{ role: m.role, content: m.text }] : []), ...(m.calls ?? []).map(c => ({
          type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.args),
        }))]);
      ({ b, requestId } = await this.request(v.model, "/responses", {
        model: v.model, instructions: v.instructions, tools: v.tools, input, reasoning: { effort: "low" },
        max_output_tokens: v.maxOutputTokens, parallel_tool_calls: false, store: false, stream: false,
        ...(v.track === "agata-text" ? { service_tier: "default" } : {}),
      }, signal));
      const outputs = Array.isArray(b.output) ? b.output : [];
      return { text: outputs.filter((i: any) => i.type === "message").flatMap((i: any) => i.content ?? [])
        .filter((c: any) => c.type === "output_text").map((c: any) => c.text).join(""),
      calls: outputs.filter((i: any) => i.type === "function_call").map((i: any) => ({ id: i.call_id, name: i.name, args: JSON.parse(i.arguments) })),
      usage: usage(b.usage?.input_tokens, b.usage?.output_tokens, b.usage), requestId, complete: b.status === "completed", wire: outputs };
    }
    if (provider === "anthropic") {
      const input: any[] = [];
      for (const m of messages) {
        const content = m.role === "tool" ? [{ type: "tool_result", tool_use_id: m.callId, content: m.text }]
          : m.role === "assistant" && m.wire ? m.wire : [...(m.text ? [{ type: "text", text: m.text }] : []),
            ...(m.calls ?? []).map(c => ({ type: "tool_use", id: c.id, name: c.name, input: c.args }))];
        const role = m.role === "tool" ? "user" : m.role;
        if (input.at(-1)?.role === role) input.at(-1).content.push(...content);
        else input.push({ role, content });
      }
      ({ b, requestId } = await this.request(v.model, "/messages", {
        model: v.model, system: v.instructions, messages: input,
        ...(v.tools.length ? {
          tools: v.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters })),
          tool_choice: { type: "auto", disable_parallel_tool_use: true },
        } : {}), max_tokens: v.maxOutputTokens,
        thinking: v.model === "claude-opus-5-5" ? { type: "adaptive", display: "omitted" } : { type: "between_tools" },
        output_config: { effort: v.model === "claude-opus-5-5" ? "low" : "high" },
      }, signal));
      return { text: (b.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n"),
        calls: (b.content ?? []).filter((c: any) => c.type === "tool_use").map((c: any) => ({ id: c.id, name: c.name, args: c.input })),
        usage: usage(b.usage?.input_tokens === undefined ? undefined : b.usage.input_tokens +
          (b.usage.cache_creation_input_tokens ?? 0) + (b.usage.cache_read_input_tokens ?? 0), b.usage?.output_tokens, b.usage),
        requestId, complete: ["end_turn", "tool_use"].includes(b.stop_reason), wire: b.content };
    }
    // Google compatibility is deliberately fail-closed until its tools protocol is verified.
    fail("LAB_GOOGLE_TOOLS_COMPATIBILITY_UNVERIFIED", 422);
  }
}
