import { useEffect, useState } from "react";
import { stateRoot, toHex } from "@sieve/core";
import { Badge, Button, ErrorBanner, GroupedList, SettingRow } from "../components";
import {
  SCHEMA_COLLECTION,
  verifyBundle,
  type BundleCheck,
  type DatabaseSession,
} from "../sdk/client.ts";
import { parseRecordLeaf } from "../sdk/manifest.ts";
import { messageOf, useSieve } from "../state.tsx";
import { count, Hash, Section, StatusLine, TextArea, useAction } from "../ui.tsx";
import { RequireSession, type Navigate } from "./common.tsx";

export function Commitments({ navigate }: { navigate: Navigate }) {
  return (
    <div className="section-stack">
      <RequireSession navigate={navigate}>{(s) => <StateView session={s} />}</RequireSession>
      <BundleVerifier />
    </div>
  );
}

function StateView({ session }: { session: DatabaseSession }) {
  const { client, config, revision } = useSieve();
  const [committed, setCommitted] = useState<
    { version: number; stateRoot: string } | null | undefined
  >(undefined);
  const integrity = useAction();
  const s = session.head.state;

  useEffect(() => {
    let live = true;
    client!.commitments.head(session.dbId).then(
      (c) => live && setCommitted(c ? { version: c.version, stateRoot: toHex(c.stateRoot) } : null),
      () => live && setCommitted(null),
    );
    return () => {
      live = false;
    };
  }, [client, session, revision]);

  const matches =
    committed &&
    committed.version === s.version &&
    committed.stateRoot === toHex(session.head.stateRoot);
  return (
    <>
      <Section
        title="Committed state"
        action={
          committed !== undefined &&
          (matches ? (
            <Badge tone="success">Service matches commitment</Badge>
          ) : (
            <Badge tone="danger">Mismatch</Badge>
          ))
        }
      >
        <GroupedList label="Committed state">
          <SettingRow label="Commitment source" value={client!.commitments.describe} />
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
      <Section title="Database integrity">
        <div className="surface-card card-pad">
          <p className="muted">
            Downloads the full public manifest, recomputes both Merkle roots, and checks every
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
    </>
  );
}

function BundleVerifier() {
  const { client, api } = useSieve();
  const [text, setText] = useState("");
  const [result, setResult] = useState<BundleCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const verifyNow = async (input: string) => {
    if (!client) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const raw = JSON.parse(input) as { dbId?: string };
      const history = raw.dbId ? await api.versions(raw.dbId).catch(() => undefined) : undefined;
      setResult(await verifyBundle(input, client.commitments, history));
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
          <Button type="submit" disabled={busy || !text.trim() || !client}>
            {busy ? "Verifying…" : "Verify proof"}
          </Button>
          {!client && (
            <span className="muted small">
              Create your keys first; verification runs with this browser&rsquo;s engine.
            </span>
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
