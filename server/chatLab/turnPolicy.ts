import type { LabTool } from "../../shared/chatLab";
import { TABLE_TOOL_NAMES } from "../tables/tools";
import { DOCUMENT_WRITE_TOOLS } from "../documents/tools";
import { savedToolPolicy } from "../chat/memory/toolPolicy";
import type { ToolReceipt } from "./sandbox";

/** Production per-turn availability limits; no global runtime flags are modified. */
export class TurnPolicy {
  searches = 0; searchFailed = false; historyReads = 0; historyFailed = false;
  memoryProposals = 0; documentWrites = 0; tableCalls = 0; correctionUsed = false;
  constructor(private tools: LabTool[]) {}
  offered() {
    const p = savedToolPolicy({ reader: true, writesEnabled: this.tools.some(t => t.name === "propose_memory_change"),
      historyReads: this.historyReads, historyFailed: this.historyFailed, memoryProposals: this.memoryProposals, correctionUsed: this.correctionUsed });
    return this.tools.filter(t => {
      if (t.name === "propose_call_plan") return true;
      if (t.name === "search_places") return this.searches < 2 && !this.searchFailed && !this.correctionUsed;
      if (TABLE_TOOL_NAMES.has(t.name)) return this.tableCalls < 8 && !this.correctionUsed;
      if (DOCUMENT_WRITE_TOOLS.has(t.name)) return !this.documentWrites && !this.correctionUsed;
      if (t.name === "propose_memory_change") return p.memoryProposalAvailable;
      return p.historyAvailable;
    });
  }
  after(receipt: ToolReceipt) {
    const name = receipt.call.name, error = !!(receipt.result as any)?.error;
    if (name === "search_places") { this.searches++; this.searchFailed ||= error; }
    else if (TABLE_TOOL_NAMES.has(name)) this.tableCalls++;
    else if (DOCUMENT_WRITE_TOOLS.has(name)) this.documentWrites++;
    else if (name === "propose_memory_change") this.memoryProposals++;
    else if (name !== "propose_call_plan") { this.historyReads++; this.historyFailed ||= error; }
  }
}
