/** Operation timings measured in this browser, kept locally for the performance view. */
export type PerfOp = "query" | "list" | "write" | "verify-history" | "open";

export interface PerfSample {
  op: PerfOp;
  dbId: string;
  /** Wall-clock milliseconds, network + verification + decryption. */
  ms: number;
  /** Milliseconds spent verifying proofs in this browser. */
  verifyMs: number;
  /** Bytes received from the service for this operation. */
  bytes: number;
  at: number;
}

export interface PerfLog {
  add(sample: PerfSample): void;
  all(): PerfSample[];
  clear(): void;
}

const KEY = "sieve-perf-v1";
const LIMIT = 2000;

export function localPerfLog(storage: Storage = localStorage): PerfLog {
  const read = (): PerfSample[] => {
    try {
      const raw = JSON.parse(storage.getItem(KEY) ?? "[]") as unknown;
      return Array.isArray(raw) ? (raw as PerfSample[]) : [];
    } catch {
      return [];
    }
  };
  return {
    add(sample) {
      const next = [...read(), sample].slice(-LIMIT);
      storage.setItem(KEY, JSON.stringify(next));
    },
    all: read,
    clear() {
      storage.removeItem(KEY);
    },
  };
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank]!;
}

export interface PerfSummary {
  op: PerfOp;
  samples: number;
  p50: number;
  p90: number;
  p99: number;
  verifyP50: number;
  bytesP50: number;
}

export function summarize(samples: PerfSample[]): PerfSummary[] {
  const byOp = new Map<PerfOp, PerfSample[]>();
  for (const s of samples) byOp.set(s.op, [...(byOp.get(s.op) ?? []), s]);
  return [...byOp.entries()].map(([op, list]) => {
    const ms = list.map((s) => s.ms).sort((a, b) => a - b);
    const verify = list.map((s) => s.verifyMs).sort((a, b) => a - b);
    const bytes = list.map((s) => s.bytes).sort((a, b) => a - b);
    return {
      op,
      samples: list.length,
      p50: percentile(ms, 50),
      p90: percentile(ms, 90),
      p99: percentile(ms, 99),
      verifyP50: percentile(verify, 50),
      bytesP50: percentile(bytes, 50),
    };
  });
}
