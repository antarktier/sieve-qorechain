import { Plus, X } from "lucide-react";
import { useState } from "react";
import type { IndexMode } from "@sieve/core";
import {
  Badge,
  Button,
  DataTable,
  Disclosure,
  EmptyState,
  ErrorBanner,
  GroupedList,
  Select,
  SettingRow,
} from "../components";
import type { DatabaseSession, DecryptedRow, QueryResult } from "../sdk/client.ts";
import { count, download, Hash, msText, Section, StatusLine, useAction } from "../ui.tsx";
import { RequireSession, type Navigate } from "./common.tsx";
import { displayValue, useCollection } from "./Records.tsx";

export function Query({ navigate }: { navigate: Navigate }) {
  return <RequireSession navigate={navigate}>{(s) => <QueryView session={s} />}</RequireSession>;
}

interface DraftClause {
  key: number;
  index: string;
  term: string;
}
let nextKey = 1;

function QueryView({ session }: { session: DatabaseSession }) {
  const [collection, setCollection] = useCollection(session);
  const spec = session.collections.find((c) => c.name === collection);
  const indexOptions = (spec?.indexes ?? []).map((s) => ({
    value: `${s.field}:${s.mode}`,
    label: `${s.field} · ${s.mode === "exact" ? "exact match" : "keywords"}`,
  }));
  const [clauses, setClauses] = useState<DraftClause[]>([{ key: nextKey++, index: "", term: "" }]);
  const [result, setResult] = useState<QueryResult | null>(null);
  const action = useAction();

  if (session.collections.length === 0)
    return (
      <EmptyState
        title="No collections yet"
        description="Add a collection on the Databases page."
      />
    );

  const resolved = clauses.map((c) => ({
    ...c,
    index: indexOptions.some((o) => o.value === c.index) ? c.index : (indexOptions[0]?.value ?? ""),
  }));

  return (
    <div className="section-stack">
      <form
        className="surface-card card-pad"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(
            () =>
              session.query(
                collection,
                resolved.map((c) => {
                  const [field, mode] = c.index.split(":") as [string, IndexMode];
                  return { field, mode, term: c.term };
                }),
              ),
            (r) => {
              setResult(r);
              return `${count(r.rows.length)} verified ${r.rows.length === 1 ? "match" : "matches"}.`;
            },
          );
        }}
      >
        <div className="toolbar">
          <Select
            label="Collection"
            value={collection}
            options={session.collections.map((c) => ({ value: c.name, label: c.name }))}
            onChange={(c) => {
              setCollection(c);
              setResult(null);
            }}
          />
        </div>
        {indexOptions.length === 0 ? (
          <p className="muted">
            This collection has no searchable fields. Add one when you create a collection.
          </p>
        ) : (
          <fieldset className="record-fields">
            <legend className="field-legend">Records must match every condition</legend>
            {resolved.map((c, i) => (
              <div className="clause-row" key={c.key}>
                <Select
                  label={`Condition ${i + 1} field`}
                  value={c.index}
                  options={indexOptions}
                  onChange={(index) =>
                    setClauses(clauses.map((x) => (x.key === c.key ? { ...x, index } : x)))
                  }
                />
                <label className="field">
                  <span>Condition {i + 1} value</span>
                  <input
                    value={c.term}
                    required
                    autoComplete="off"
                    onChange={(e) =>
                      setClauses(
                        clauses.map((x) => (x.key === c.key ? { ...x, term: e.target.value } : x)),
                      )
                    }
                  />
                </label>
                {clauses.length > 1 && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove condition ${i + 1}`}
                    onClick={() => setClauses(clauses.filter((x) => x.key !== c.key))}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
            <div className="actions">
              <Button
                variant="secondary"
                size="compact"
                onClick={() => setClauses([...clauses, { key: nextKey++, index: "", term: "" }])}
              >
                <Plus size={15} aria-hidden="true" /> Add condition
              </Button>
            </div>
          </fieldset>
        )}
        <ErrorBanner errors={action.error ? [{ message: `Query failed: ${action.error}` }] : []} />
        <div className="actions">
          <Button type="submit" disabled={action.busy || indexOptions.length === 0}>
            {action.busy ? "Searching and verifying…" : "Run verified query"}
          </Button>
        </div>
        <StatusLine status={action.status} />
      </form>

      {result && (
        <>
          <Section title="Verification">
            <GroupedList label="Verification">
              <SettingRow
                label="Result"
                value={<Badge tone="success">Complete and authentic</Badge>}
              />
              <SettingRow
                label="Checked against"
                value={`Version ${count(result.report.version)} · ${result.report.source === "chain" ? "on-chain commitment" : "service head (local devnet)"}`}
              />
              <SettingRow
                label="State root"
                value={<Hash value={result.report.stateRoot} copy />}
              />
              <SettingRow label="Search tokens sent" value={count(result.report.tokens)} />
              <SettingRow
                label="Posting lists proven complete"
                value={count(result.report.listsProven)}
              />
              <SettingRow
                label="Tokens proven absent"
                value={count(result.report.absencesProven)}
              />
              <SettingRow
                label="Records proven in state"
                value={count(result.report.recordsProven)}
              />
              <SettingRow label="Proof checking time" value={msText(result.report.verifyMs)} />
            </GroupedList>
            <div className="actions">
              <Button
                variant="secondary"
                size="compact"
                onClick={() =>
                  download(
                    `sieve-proof-${result.bundle.dbId}-v${result.report.version}.json`,
                    JSON.stringify(result.bundle, null, 2),
                  )
                }
              >
                Export proof bundle
              </Button>
            </div>
          </Section>
          <Section
            title={`${count(result.rows.length)} ${result.rows.length === 1 ? "match" : "matches"}`}
          >
            {result.rows.length === 0 ? (
              <EmptyState
                title="No records match"
                description="The service proved that no committed record matches, so this is not an omission."
              />
            ) : (
              <DataTable<DecryptedRow>
                caption="Query matches"
                rows={result.rows}
                rowKey={(r) => r.recordId}
                columns={[
                  {
                    key: "id",
                    header: "Record ID",
                    render: (r) => <span className="cell-title">{r.recordId}</span>,
                  },
                  {
                    key: "fields",
                    header: "Fields",
                    render: (r) => (
                      <dl className="inline-fields">
                        {Object.entries(r.fields).map(([k, v]) => (
                          <div key={k}>
                            <dt>{k}</dt>
                            <dd>{displayValue(v)}</dd>
                          </div>
                        ))}
                      </dl>
                    ),
                  },
                  {
                    key: "rev",
                    header: "Revision",
                    align: "right",
                    render: (r) => count(r.revision),
                  },
                ]}
              />
            )}
          </Section>
        </>
      )}

      <Disclosure summary="What the service learns from a query">
        <ul className="plain-list">
          <li>
            It sees one opaque 32-byte token per searched word and key epoch, not the word itself.
          </li>
          <li>
            Repeating a search sends the same tokens, so the service can tell two searches are
            equal.
          </li>
          <li>It learns which encrypted records match (access pattern) and how many.</li>
          <li>It does not learn field values, collection names, or which field was searched.</li>
          <li>
            After a key rotation, new records get new tokens; older records keep their older tokens
            until edited.
          </li>
        </ul>
      </Disclosure>
    </div>
  );
}
