import { Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toHex, type FieldValue, type RecordFields } from "@sieve/core";
import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  EmptyState,
  ErrorBanner,
  Select,
} from "../components";
import type { DatabaseSession, DecryptedRow } from "@sieve/sdk";
import { messageOf, useSieve } from "../state.tsx";
import { bytesText, count, Hash, Section, StatusLine, TextField, useAction } from "../ui.tsx";
import { RequireSession, type Navigate } from "./common.tsx";

export function Records({ navigate }: { navigate: Navigate }) {
  return <RequireSession navigate={navigate}>{(s) => <RecordsView session={s} />}</RequireSession>;
}

export function useCollection(session: DatabaseSession) {
  const [collection, setCollection] = useState(() => session.collections[0]?.name ?? "");
  useEffect(() => {
    if (!session.collections.some((c) => c.name === collection))
      setCollection(session.collections[0]?.name ?? "");
  }, [session, collection]);
  return [collection, setCollection] as const;
}

export const displayValue = (v: FieldValue | undefined): string =>
  v === undefined
    ? ""
    : v === null
      ? "empty"
      : typeof v === "boolean"
        ? v
          ? "true"
          : "false"
        : typeof v === "number"
          ? new Intl.NumberFormat().format(v)
          : v;

function RecordsView({ session }: { session: DatabaseSession }) {
  const { revision, touch } = useSieve();
  const [collection, setCollection] = useCollection(session);
  const [rows, setRows] = useState<DecryptedRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<DecryptedRow | "new" | null>(null);

  useEffect(() => {
    if (!collection) return;
    let live = true;
    setRows(null);
    setError(null);
    session.list(collection).then(
      (r) => live && setRows(r),
      (e: unknown) => live && setError(messageOf(e)),
    );
    return () => {
      live = false;
    };
  }, [session, collection, revision]);

  const spec = session.collections.find((c) => c.name === collection);
  const columns = useMemo(() => {
    const names = new Set<string>();
    for (const r of rows ?? []) for (const k of Object.keys(r.fields)) names.add(k);
    return [...names].sort().slice(0, 5);
  }, [rows]);

  if (session.collections.length === 0) {
    return (
      <EmptyState
        title="No collections yet"
        description="Add a collection on the Databases page."
      />
    );
  }

  return (
    <div className="section-stack">
      <div className="toolbar">
        <Select
          label="Collection"
          value={collection}
          options={session.collections.map((c) => ({ value: c.name, label: c.name }))}
          onChange={setCollection}
        />
        {session.canWrite && (
          <Button onClick={() => setEditing("new")}>
            <Plus size={16} aria-hidden="true" /> New record
          </Button>
        )}
      </div>
      <ErrorBanner errors={error ? [{ message: `Verification failed: ${error}` }] : []} />
      {editing && spec && (
        <RecordEditor
          session={session}
          collection={collection}
          indexed={new Map(spec.indexes.map((s) => [s.field, s.mode]))}
          row={editing === "new" ? null : editing}
          onDone={(changed) => {
            setEditing(null);
            if (changed) touch();
          }}
        />
      )}
      {rows && (
        <Section
          title={`${count(rows.length)} ${rows.length === 1 ? "record" : "records"}`}
          action={
            <span className="muted small">
              Complete and unmodified at version {count(session.head.state.version)} ·{" "}
              <Hash value={toHex(session.head.stateRoot)} head={8} tail={6} />
            </span>
          }
        >
          {rows.length === 0 ? (
            <EmptyState
              title="This collection is empty"
              description={
                session.canWrite
                  ? "Add a record. It is encrypted before it leaves this browser."
                  : undefined
              }
            />
          ) : (
            <DataTable<DecryptedRow>
              caption={`Records in ${collection}`}
              rows={rows}
              rowKey={(r) => r.recordId}
              onRowClick={session.canWrite ? (r) => setEditing(r) : undefined}
              columns={[
                {
                  key: "id",
                  header: "Record ID",
                  render: (r) => <span className="cell-title">{r.recordId}</span>,
                },
                ...columns.map((c) => ({
                  key: `f-${c}`,
                  header: c,
                  render: (r: DecryptedRow) => (
                    <span className="cell-clip">{displayValue(r.fields[c])}</span>
                  ),
                })),
                {
                  key: "rev",
                  header: "Revision",
                  align: "right" as const,
                  render: (r) => count(r.revision),
                },
                {
                  key: "epoch",
                  header: "Key epoch",
                  align: "right" as const,
                  render: (r) => count(r.epoch),
                },
                {
                  key: "size",
                  header: "Ciphertext",
                  align: "right" as const,
                  render: (r) => bytesText(r.ciphertextBytes),
                },
                ...(session.canWrite
                  ? [
                      {
                        key: "edit",
                        header: "Action",
                        render: (r: DecryptedRow) => (
                          <Button
                            variant="text"
                            onClick={(e) => (e.stopPropagation(), setEditing(r))}
                          >
                            Edit {r.recordId}
                          </Button>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          )}
        </Section>
      )}
      {!rows && !error && (
        <p className="muted" role="status">
          Fetching and verifying records…
        </p>
      )}
    </div>
  );
}

type FieldType = "text" | "number" | "boolean" | "null";

interface DraftField {
  key: number;
  name: string;
  type: FieldType;
  value: string;
}

let nextKey = 1;
const typeOf = (v: FieldValue): FieldType =>
  v === null
    ? "null"
    : typeof v === "number"
      ? "number"
      : typeof v === "boolean"
        ? "boolean"
        : "text";
const typeOptions: { value: FieldType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "boolean", label: "True or false" },
  { value: "null", label: "Empty" },
];

function toFields(drafts: DraftField[]): RecordFields {
  const out: RecordFields = {};
  for (const d of drafts) {
    const name = d.name.trim();
    if (!name) continue;
    if (name in out) throw new Error(`Field ${name} appears twice.`);
    if (d.type === "number") {
      const n = Number(d.value);
      if (d.value.trim() === "" || !Number.isFinite(n))
        throw new Error(`Field ${name} needs a number.`);
      out[name] = n;
    } else if (d.type === "boolean") out[name] = d.value === "true";
    else if (d.type === "null") out[name] = null;
    else out[name] = d.value;
  }
  return out;
}

function RecordEditor({
  session,
  collection,
  indexed,
  row,
  onDone,
}: {
  session: DatabaseSession;
  collection: string;
  indexed: Map<string, string>;
  row: DecryptedRow | null;
  onDone: (changed: boolean) => void;
}) {
  const [recordId, setRecordId] = useState(row?.recordId ?? "");
  const [drafts, setDrafts] = useState<DraftField[]>(() =>
    row
      ? Object.entries(row.fields).map(([name, v]) => ({
          key: nextKey++,
          name,
          type: typeOf(v),
          value: v === null ? "" : String(v),
        }))
      : [...indexed.keys()].map((name) => ({
          key: nextKey++,
          name,
          type: "text" as FieldType,
          value: "",
        })),
  );
  const [confirm, setConfirm] = useState(false);
  const action = useAction();
  const set = (key: number, patch: Partial<DraftField>) =>
    setDrafts(drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  return (
    <Section title={row ? `Edit ${row.recordId}` : "New record"}>
      <form
        className="surface-card card-pad"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(
            () =>
              session.write(collection, [
                { type: "put", recordId: recordId.trim(), fields: toFields(drafts) },
              ]),
            () => {
              onDone(true);
              return "Saved.";
            },
          );
        }}
      >
        {row ? (
          <p className="muted small">
            Revision {count(row.revision)} · saving creates revision {count(row.revision + 1)} under
            key epoch {count(session.head.state.epoch)}.
          </p>
        ) : (
          <TextField
            label="Record ID"
            hint="1 to 64 bytes. The ID is public on Diana. Use an opaque ID for sensitive records."
            value={recordId}
            onChange={(e) => setRecordId(e.target.value)}
            required
            maxLength={64}
          />
        )}
        <fieldset className="record-fields">
          <legend className="field-legend">Fields</legend>
          {drafts.map((d, i) => (
            <div className="record-row" key={d.key}>
              <label className="field">
                <span>
                  Field {i + 1} name{" "}
                  {indexed.has(d.name) && (
                    <Badge tone="info">
                      {indexed.get(d.name) === "exact" ? "Exact index" : "Keyword index"}
                    </Badge>
                  )}
                </span>
                <input
                  value={d.name}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => set(d.key, { name: e.target.value })}
                />
              </label>
              <Select
                label={`Field ${i + 1} type`}
                value={d.type}
                options={typeOptions}
                onChange={(type) =>
                  set(d.key, { type, value: type === "boolean" ? "true" : d.value })
                }
              />
              {d.type === "boolean" ? (
                <Select
                  label={`Field ${i + 1} value`}
                  value={d.value === "false" ? "false" : "true"}
                  options={[
                    { value: "true", label: "True" },
                    { value: "false", label: "False" },
                  ]}
                  onChange={(value) => set(d.key, { value })}
                />
              ) : d.type === "null" ? (
                <span className="muted small">No value</span>
              ) : (
                <label className="field">
                  <span>Field {i + 1} value</span>
                  <input
                    value={d.value}
                    inputMode={d.type === "number" ? "decimal" : undefined}
                    autoComplete="off"
                    onChange={(e) => set(d.key, { value: e.target.value })}
                  />
                </label>
              )}
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove field ${i + 1}`}
                onClick={() => setDrafts(drafts.filter((x) => x.key !== d.key))}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ))}
          <div>
            <Button
              variant="secondary"
              size="compact"
              onClick={() =>
                setDrafts([...drafts, { key: nextKey++, name: "", type: "text", value: "" }])
              }
            >
              <Plus size={15} aria-hidden="true" /> Add field
            </Button>
          </div>
        </fieldset>
        <ErrorBanner errors={action.error ? [{ message: action.error }] : []} />
        <div className="actions">
          <Button type="submit" disabled={action.busy || !recordId.trim()}>
            {action.busy ? "Encrypting and signing…" : row ? "Save changes" : "Add record"}
          </Button>
          <Button variant="secondary" onClick={() => onDone(false)} disabled={action.busy}>
            Cancel
          </Button>
          {row && (
            <Button variant="text" danger onClick={() => setConfirm(true)} disabled={action.busy}>
              Delete record
            </Button>
          )}
        </div>
        <StatusLine status={action.status} />
      </form>
      <ConfirmDialog
        open={confirm}
        title={`Delete ${row?.recordId ?? ""}?`}
        description="The record and its index entries are removed in a new signed version. Earlier versions keep their commitments."
        confirmLabel="Delete record"
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          void action.run(
            () => session.write(collection, [{ type: "delete", recordId: row!.recordId }]),
            () => {
              onDone(true);
              return "Deleted.";
            },
          );
        }}
      />
    </Section>
  );
}
