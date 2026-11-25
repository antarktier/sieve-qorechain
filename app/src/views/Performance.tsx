import { useEffect, useMemo, useState } from "react";
import {
  Button,
  DataTable,
  EmptyState,
  MetricStrip,
  PercentileBandChart,
  type PercentilePoint,
} from "../components";
import type { StorageStats } from "../sdk/api.ts";
import {
  percentile,
  summarize,
  type PerfOp,
  type PerfSample,
  type PerfSummary,
} from "../sdk/perf.ts";
import { messageOf, useSieve } from "../state.tsx";
import { bytesText, count, msText, Section } from "../ui.tsx";
import type { Navigate } from "./common.tsx";

const opLabel: Record<PerfOp, string> = {
  query: "Verified query",
  list: "List collection",
  write: "Encrypt, sign and commit",
  "verify-history": "Verify history",
  open: "Open database",
};

/** Hourly p50/p90/p99 of verified query latency, only for hours with samples. */
function hourly(samples: PerfSample[]): PercentilePoint[] {
  const buckets = new Map<number, number[]>();
  for (const s of samples) {
    const hour = Math.floor(s.at / 3_600_000);
    buckets.set(hour, [...(buckets.get(hour) ?? []), s.ms]);
  }
  const fmt = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([hour, ms]) => {
      const sorted = ms.sort((a, b) => a - b);
      return {
        label: fmt.format(hour * 3_600_000),
        p50: percentile(sorted, 50),
        p90: percentile(sorted, 90),
        p99: percentile(sorted, 99),
        samples: sorted.length,
      };
    });
}

export function Performance({ navigate }: { navigate: Navigate }) {
  const { api, dbId, perf, revision } = useSieve();
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [samples, setSamples] = useState<PerfSample[]>(() => perf.all());

  useEffect(() => {
    setSamples(perf.all());
    if (!dbId) return;
    let live = true;
    api.stats(dbId).then(
      (s) => live && setStats(s),
      (e: unknown) => live && setStatsError(messageOf(e)),
    );
    return () => {
      live = false;
    };
  }, [api, dbId, perf, revision]);

  const mine = useMemo(() => samples.filter((s) => s.dbId === dbId), [samples, dbId]);
  const rows = useMemo(() => summarize(mine), [mine]);
  const queryPoints = useMemo(() => hourly(mine.filter((s) => s.op === "query")), [mine]);

  if (!dbId) {
    return (
      <EmptyState
        title="No database selected"
        description="Open a database to see its storage and latency."
        action={<Button onClick={() => navigate("/")}>Go to databases</Button>}
      />
    );
  }

  return (
    <div className="section-stack">
      <Section title={`Storage of ${dbId}`}>
        {stats ? (
          <MetricStrip
            items={[
              { label: "Encrypted records", value: count(stats.records) },
              {
                label: "Ciphertext",
                value: bytesText(stats.ciphertextBytes),
                detail: stats.records
                  ? `${bytesText(stats.ciphertextBytes / stats.records)} per record`
                  : undefined,
              },
              { label: "Index entries", value: count(stats.indexEntries) },
              { label: "Index size", value: bytesText(stats.postingBytes) },
              { label: "Versions", value: count(stats.versions) },
            ]}
          />
        ) : (
          <p className="muted" role="status">
            {statsError
              ? `Storage figures are unavailable: ${statsError}`
              : "Loading storage figures…"}
          </p>
        )}
        <p className="muted small">
          Reported by the service. Counts match the committed roots; byte sizes are what the service
          stores.
        </p>
      </Section>

      <Section
        title="Latency measured in this browser"
        action={
          mine.length > 0 && (
            <Button
              variant="text"
              onClick={() => {
                perf.clear();
                setSamples([]);
              }}
            >
              Clear measurements
            </Button>
          )
        }
      >
        {rows.length === 0 ? (
          <EmptyState
            title="No measurements yet"
            description="Run queries or open records. Each operation is timed end to end, including proof checks."
          />
        ) : (
          <DataTable<PerfSummary>
            caption="Latency by operation"
            rows={rows}
            rowKey={(r) => r.op}
            columns={[
              { key: "op", header: "Operation", render: (r) => opLabel[r.op] },
              { key: "n", header: "Samples", align: "right", render: (r) => count(r.samples) },
              { key: "p50", header: "p50", align: "right", render: (r) => msText(r.p50) },
              { key: "p90", header: "p90", align: "right", render: (r) => msText(r.p90) },
              { key: "p99", header: "p99", align: "right", render: (r) => msText(r.p99) },
              {
                key: "v",
                header: "Proof check p50",
                align: "right",
                render: (r) => msText(r.verifyP50),
              },
              {
                key: "b",
                header: "Ciphertext p50",
                align: "right",
                render: (r) => bytesText(r.bytesP50),
              },
            ]}
          />
        )}
      </Section>

      {mine.some((s) => s.op === "query") && (
        <PercentileBandChart
          title="Verified query latency by hour"
          unit="ms"
          points={queryPoints}
          emptySummary={
            queryPoints.length === 1
              ? `All ${count(queryPoints[0]!.samples ?? 0)} queries ran in one hour: p50 ${msText(queryPoints[0]!.p50)}, p90 ${msText(queryPoints[0]!.p90 ?? Number.NaN)}. The trend appears once queries span two or more hours.`
              : undefined
          }
        />
      )}
    </div>
  );
}
