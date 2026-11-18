import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LAB_BASE, type LabCase, type LabVariant, type LabVariantInput, type LabEntity, type LabQuote, type LabRun, type LabSelection, type LabStatus } from "@shared/chatLab";

async function call<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${LAB_BASE}${path}`, {
    credentials: "include", headers: { "Content-Type": "application/json", "X-Chat-Lab": "1" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(data.error || `Запрос не выполнен (${r.status})`);
  return data as T;
}
const keys = { status: ["chat-lab", "status"], catalog: ["chat-lab", "catalog"], runs: ["chat-lab", "runs"] };
export const useLabStatus = () => useQuery({ queryKey: keys.status, queryFn: () => call<LabStatus>("/status"), retry: false });
export const useLabCatalog = () => useQuery({
  queryKey: keys.catalog, queryFn: () => call<{
    cases: LabEntity<LabCase>[]; variants: LabEntity<LabVariant>[]; models: { id: string; configured: boolean; provider: string }[];
  }>("/catalog"), retry: false,
});
export const useLabRuns = () => useQuery({ queryKey: keys.runs, queryFn: () => call<{ runs: LabRun[] }>("/runs"), refetchInterval: 5000, retry: false });
export const useLabRun = (id: string | null) => useQuery({
  queryKey: ["chat-lab", "run", id], enabled: !!id, refetchInterval: 3000, retry: false,
  queryFn: () => call<{ run: LabRun; turns: any[]; evaluations: any[]; reviews: any[]; charges: any[] }>(`/runs/${id}`),
});
function mutation<T>(path: string, invalidate: string[]) {
  const q = useQueryClient();
  return useMutation({ mutationFn: (body: T) => call<any>(path, body), onSuccess: () => q.invalidateQueries({ queryKey: invalidate }) });
}
export const useLabEnable = () => mutation<{ enabled: boolean }>("/control", keys.status);
export const useLabSeed = () => mutation<Record<string, never>>("/seed", keys.catalog);
export const useLabSaveCase = () => mutation<LabCase>("/cases", keys.catalog);
export const useLabSaveVariant = () => mutation<LabVariantInput>("/variants", keys.catalog);
export const useLabPreflight = () => mutation<{ model: string }>("/preflight", keys.catalog);
export const useLabQuote = () => mutation<LabSelection>("/quote", keys.runs) as ReturnType<typeof useMutation<LabQuote, Error, LabSelection>>;
export const useLabStart = () => mutation<{ selection: LabSelection; quoteHash: string; consent: true; promptReviewed: true; idempotencyKey: string }>("/runs", keys.runs);
export const useLabStop = (id: string | null) => mutation<Record<string, never>>(`/runs/${id}/stop`, keys.runs);
export const useLabReview = (id: string | null) => mutation<{
  verdict: "accept" | "reject" | "dispute"; variantHash: string; note: string;
}>(`/runs/${id}/reviews`, ["chat-lab"]);
export const useLabVerify = () => mutation<Record<string, never>>("/verify", keys.runs);
