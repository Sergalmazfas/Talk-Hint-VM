import { describe, expect, it } from "vitest";
import { z } from "zod";
import { cardFailure } from "./cardDiagnostics";
import { RetellApiError } from "../secretaryLab/retellApi";

describe("bounded card diagnostics", () => {
  it("bounds legacy and unrecognized Retell errors instead of echoing their details", () => {
    const diagnostic = cardFailure(new RetellApiError(400, "private-message", "private-operation", "private-reason"), "backend_start");
    expect(diagnostic).toMatchObject({
      check: "retell_unknown_operation",
      retell: { operation: "unknown_operation", reason: "unknown_error" },
    });
    expect(JSON.stringify(diagnostic)).not.toContain("private");
    expect(cardFailure(new RetellApiError(400, "private"), "authentication").retell).toBeUndefined();
  });
  it("records known backend checks, not provider messages or arbitrary error codes", () => {
    expect(cardFailure(new Error("The task is empty, too long, or contains protected card or authentication data."),
      "backend_start").check).toBe("secretary_instruction");
    for (const message of ["__proto__", "constructor", "private phone and token"]) {
      const value = cardFailure(Object.assign(new Error(message), { code: "private code", check: "private check" }), "backend_start");
      expect(value).toMatchObject({ code: "CALL_APPROVAL_REJECTED", check: "backend_start" });
      expect(JSON.stringify(value)).not.toContain(message);
      expect(value.note).toContain("не запускайте повторный звонок");
    }
  });
  it("never emits attacker-defined field names, rejected values or raw Zod messages", () => {
    const parsed = z.object({ decision: z.enum(["approve", "deny"]) }).strict()
      .safeParse({ decision: "private-value", "private-field": "private-value" });
    if (parsed.success) throw new Error("Expected failure");
    const diagnostic = cardFailure(parsed.error, "card_arguments");
    expect(diagnostic.validation).toEqual([
      { field: "decision", rule: "invalid_enum_value" }, { field: "arguments", rule: "unrecognized_keys" },
    ]);
    expect(JSON.stringify(diagnostic)).not.toContain("private");
  });
  it("distinguishes an expired card from an expired OAuth access credential", () => {
    const error = { code: "CREDENTIAL_EXPIRED", check: "credential_expiry" };
    expect(cardFailure(error, "card_approval").code).toBe("CREDENTIAL_EXPIRED");
    expect(cardFailure(error, "authentication").code).toBe("CALL_APPROVAL_REJECTED");
  });
});
