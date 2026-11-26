import { useEffect, useState } from "react";
import { Badge, DataTable, ErrorBanner } from "../components";
import { checkHistory, type HistoryCheck } from "@sieve/sdk";
import { equalBytes, stateRoot } from "@sieve/core";
import { commitments } from "../runtime.ts";
import { messageOf, useSieve } from "../state.tsx";
import { count, dateText, Hash, Section } from "../ui.tsx";

function changes(h: HistoryCheck): string {
  const s = h.entry.summary;
  if (h.entry.state.version === 1) return "Database created";
  const parts: string[] = [];
  if (s.puts) parts.push(`${count(s.puts)} written`);
  if (s.deletes) parts.push(`${count(s.deletes)} deleted`);
  if (s.aclChanged) parts.push("access changed");
  if (!s.puts && !s.deletes && !s.aclChanged) parts.push("key rotated");
  return parts.join(", ");
}

export function History() {
  const { api, dbId, config, revision } = useSieve();
  const [checks, setChecks] = useState<HistoryCheck[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!dbId) return;
    let live = true;
    setChecks(null);
    setError(null);
    void Promise.all([api.versions(dbId), api.members(dbId), commitments.head(dbId)])
      .then(([versions, members, head]) => {
        const current = versions[0]?.state;
        if (
          !head ||
          !current ||
          head.version !== current.version ||
          !equalBytes(head.stateRoot, stateRoot(current))
        ) {
          throw new Error("Version history differs from the current Diana commitment.");
        }
        if (live) setChecks(checkHistory(versions, members, commitments.registry));
      })
      .catch((error: unknown) => {
        if (live) setError(messageOf(error));
      });
    return () => {
      live = false;
    };
  }, [api, dbId, revision]);
  if (!dbId) return <p className="muted">Choose a database to inspect its signed history.</p>;

  const bad = checks?.filter((c) => c.problems.length > 0).length ?? 0;
  return (
    <div className="section-stack">
      <ErrorBanner
        errors={
          error
            ? [{ message: error }]
            : bad
              ? [
                  {
                    message: `${count(bad)} ${bad === 1 ? "version fails" : "versions fail"} verification. Do not trust this database.`,
                  },
                ]
              : []
        }
      />
      {!checks && !error && (
        <p className="muted" role="status">
          Checking signatures and hash links…
        </p>
      )}
      {checks && (
        <Section
          title={`${count(checks.length)} ${checks.length === 1 ? "version" : "versions"}`}
          action={bad === 0 ? <Badge tone="success">Every version verified</Badge> : undefined}
        >
          <DataTable<HistoryCheck>
            caption="Version history"
            rows={checks}
            rowKey={(c) => String(c.entry.state.version)}
            columns={[
              {
                key: "v",
                header: "Version",
                align: "right",
                render: (c) => count(c.entry.state.version),
              },
              { key: "when", header: "Committed", render: (c) => dateText(c.entry.committedAt) },
              { key: "what", header: "Change", render: changes },
              { key: "by", header: "Signed by", render: (c) => c.signerLabel },
              {
                key: "epoch",
                header: "Key epoch",
                align: "right",
                render: (c) => count(c.entry.state.epoch),
              },
              {
                key: "root",
                header: "State root",
                render: (c) => <Hash value={c.stateRoot} head={8} tail={6} />,
              },
              ...(checks.some((c) => c.entry.txHash)
                ? [
                    {
                      key: "tx",
                      header: "Chain",
                      render: (c: HistoryCheck) =>
                        c.entry.txHash && config ? (
                          <a
                            className="tx-link"
                            href={`${config.explorer}/tx/${c.entry.txHash}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <Hash value={c.entry.txHash} head={8} tail={6} />
                            <span className="sr-only"> (opens in a new tab)</span>
                          </a>
                        ) : (
                          <span className="muted">Not anchored</span>
                        ),
                    },
                  ]
                : []),
              {
                key: "ok",
                header: "Check",
                render: (c) =>
                  c.problems.length === 0 ? (
                    <Badge tone="success">Verified</Badge>
                  ) : (
                    <Badge tone="danger">{c.problems.join("; ")}</Badge>
                  ),
              },
            ]}
          />
          <p className="muted small">
            Each version must link to the previous state root and carry a valid ML-DSA-87 signature
            from a member who was active and allowed to write at that version.
          </p>
        </Section>
      )}
    </div>
  );
}
