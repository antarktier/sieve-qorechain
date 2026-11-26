import { useEffect, useState } from "react";
import { equalBytes, stateRoot, toHex, type DatabaseState } from "@sieve/core";
import { Badge, Button, ErrorBanner, GroupedList, SettingRow } from "../components";
import {
  SCHEMA_COLLECTION,
  verifyBundle,
  type BundleCheck,
  type DatabaseSession,
} from "@sieve/sdk";
import { parseRecordLeaf } from "@sieve/sdk";
import { messageOf, useSieve } from "../state.tsx";
import { count, Hash, Section, StatusLine, TextArea, useAction } from "../ui.tsx";
import { commitments, inTest } from "../runtime.ts";
import type { Navigate } from "./common.tsx";

export function Commitments({ navigate }: { navigate: Navigate }) {
  const { api, dbId, session, revision } = useSieve();
  const [state, setState] = useState<DatabaseState>();
  const [error, setError] = useState("");
  useEffect(() => {
    setState(undefined);
    setError("");
    if (!dbId) return;
    let live = true;
    void Promise.all([api.database(dbId), commitments.head(dbId)])
      .then(([database, head]) => {
        if (
          !head ||
          head.version !== database.head.version ||
          !equalBytes(head.stateRoot, stateRoot(database.head))
        )
          throw new Error("Database state differs from the current Diana commitment.");
        if (live) setState(database.head);
      })
      .catch((error: unknown) => {
        if (live) setError(messageOf(error));
      });
    return () => {
      live = false;
    };
  }, [api, dbId, revision]);
  return (
    <div className="section-stack">
      {error && <ErrorBanner errors={[{ message: error }]} />}
      {state?.dbId === dbId && <StateView state={state} session={session} />}
      {!dbId && <p className="muted">Choose a database to inspect its commitment.</p>}
      {dbId && !state && !error && <p role="status">Checking the Diana commitment…</p>}
      {state && !session && (
        <Button variant="text" onClick={() => navigate("/keys")}>
          Unlock an identity to check decrypted records
        </Button>
      )}
      <BundleVerifier />
    </div>
  );
}

function StateView({
  state: s,
  session,
}: {
  state: DatabaseState;
  session: DatabaseSession | null;
}) {
  const { config } = useSieve();
  const integrity = useAction();
  return (
    <>
      <Section
        title="Committed state"
        action={<Badge tone="success">Matches Diana commitment</Badge>}
      >
        <GroupedList label="Committed state">
          <SettingRow label="Commitment source" value={commitments.describe} />
          {config?.registry && (
            <SettingRow
              label="Registry contract"
              value={
                <a
                  className="tx-link"
                  href={`${config.explorer}/address/${config.registry}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Hash value={config.registry} head={8} tail={6} />
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              }
            />
          )}
          <SettingRow label="Version" value={count(s.version)} />
          <SettingRow label="State root" value={<Hash value={toHex(stateRoot(s))} copy />} />
          <SettingRow
            label="Previous state root"
            value={<Hash value={toHex(s.prevStateRoot)} copy />}
          />
          <SettingRow label="Records root" value={<Hash value={toHex(s.recordsRoot)} copy />} />
          <SettingRow label="Records committed" value={count(s.recordsCount)} />
          <SettingRow label="Index root" value={<Hash value={toHex(s.indexRoot)} copy />} />
          <SettingRow label="Posting lists committed" value={count(s.indexCount)} />
          <SettingRow label="Access list root" value={<Hash value={toHex(s.aclRoot)} copy />} />
          <SettingRow label="Key epoch" value={count(s.epoch)} />
        </GroupedList>
      </Section>
      {session && (
        <Section title="Database integrity">
          <div className="surface-card card-pad">
            <p className="muted">
              Reconstructs the public manifest, recomputes both Merkle roots, and checks every
              collection listing for omissions and tampering.
            </p>
            <ErrorBanner
              errors={
                integrity.error ? [{ message: `Integrity check failed: ${integrity.error}` }] : []
              }
            />
            <div className="actions">
              <Button
                variant="secondary"
                disabled={integrity.busy}
                onClick={() =>
                  void integrity.run(
                    async () => {
                      const manifest = await session.manifest();
                      const collections = new Set(
                        manifest.recordLeaves.map((l) => parseRecordLeaf(l).collection),
                      );
                      let records = 0;
                      for (const c of collections) {
                        const rows = await session.list(c, false);
                        if (c !== SCHEMA_COLLECTION) records += rows.length;
                      }
                      collections.delete(SCHEMA_COLLECTION);
                      return {
                        records,
                        lists: manifest.indexLeaves.length,
                        collections: collections.size,
                      };
                    },
                    (r) =>
                      `Verified ${count(r.records)} records in ${count(r.collections)} ${r.collections === 1 ? "collection" : "collections"}, the encrypted schema, and ${count(r.lists)} posting lists against version ${count(s.version)}.`,
                  )
                }
              >
                {integrity.busy ? "Checking…" : "Check integrity"}
              </Button>
            </div>
            <StatusLine status={integrity.status} />
          </div>
        </Section>
      )}
    </>
  );
}

function BundleVerifier() {
  const [text, setText] = useState("");
  const [result, setResult] = useState<BundleCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const verifyNow = async (input: string) => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await verifyBundle(input, commitments));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Verify a proof bundle">
      <form
        className="surface-card card-pad"
        onSubmit={(e) => {
          e.preventDefault();
          void verifyNow(text);
        }}
      >
        <p className="muted">
          Anyone can check an exported query proof without keys: the posting lists must be complete
          for the committed index root and every returned record must be in the committed records
          root.
        </p>
        <TextArea label="Proof bundle JSON" value={text} onChange={setText} rows={6} />
        <label className="field">
          <span>Or load a file</span>
          <input
            type="file"
            accept="application/json,.json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void file.text().then((t) => (setText(t), verifyNow(t)));
            }}
          />
        </label>
        <ErrorBanner errors={error ? [{ message: `Proof rejected: ${error}` }] : []} />
        <div className="actions">
          <Button type="submit" disabled={busy || !text.trim()}>
            {busy ? "Verifying…" : "Verify proof"}
          </Button>
          {!inTest && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                void fetch("/demo-proof.json")
                  .then(async (response) => {
                    if (!response.ok) throw new Error("Could not load the Diana proof");
                    const proof = await response.text();
                    setText(proof);
                    await verifyNow(proof);
                  })
                  .catch((error: unknown) => setError(messageOf(error)));
              }}
            >
              Verify Diana demo proof
            </Button>
          )}
        </div>
        {result && (
          <GroupedList label="Proof result">
            <SettingRow
              label="Proofs"
              value={<Badge tone="success">Valid for version {count(result.version)}</Badge>}
            />
            <SettingRow
              label="Commitment"
              value={
                result.committed === "matches-head" ? (
                  <Badge tone="success">Matches the latest commitment</Badge>
                ) : result.committed === "matches-signed-history" ? (
                  <Badge tone="info">Matches an earlier signed version</Badge>
                ) : (
                  <Badge tone="danger">State root not found in commitments</Badge>
                )
              }
            />
            <SettingRow label="State root" value={<Hash value={result.stateRoot} copy />} />
            {result.matches.map((m, i) => (
              <SettingRow
                key={i}
                label={`Token ${i + 1} (${m.token}…)`}
                value={
                  m.absent
                    ? "Proven absent"
                    : `${count(m.recordIds.length)} records: ${m.recordIds.join(", ")}`
                }
              />
            ))}
          </GroupedList>
        )}
      </form>
    </Section>
  );
}
