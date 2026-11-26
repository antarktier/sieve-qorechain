import { useState } from "react";
import { Badge, Button, DataTable, EmptyState, ErrorBanner } from "../components";
import type { DatabaseSummary } from "@sieve/sdk";
import { useSieve } from "../state.tsx";
import { count, dateText, Section, StatusLine, TextField, useAction } from "../ui.tsx";
import type { Navigate } from "./common.tsx";
import { draftIndex, IndexEditor, specsOf, type DraftIndex } from "./IndexEditor.tsx";

export function Databases({ navigate }: { navigate: Navigate }) {
  const { databases, dbId, selectDatabase, identity, client, session, touch } = useSieve();
  return (
    <div className="section-stack">
      <Section title="Published databases">
        {databases === null ? (
          <p className="muted" role="status">
            Loading databases…
          </p>
        ) : databases.length === 0 ? (
          <EmptyState
            title="No databases yet"
            description="Create the first one below. Its first version is signed with your ML-DSA-87 key."
          />
        ) : (
          <DataTable<DatabaseSummary>
            caption="Published databases"
            rows={databases}
            rowKey={(d) => d.dbId}
            columns={[
              {
                key: "name",
                header: "Database",
                render: (d) => (
                  <span className="cell-title">
                    {d.dbId} {d.dbId === dbId && <Badge tone="accent">Open</Badge>}
                  </span>
                ),
              },
              {
                key: "version",
                header: "Version",
                align: "right",
                render: (d) => count(d.head.version),
              },
              {
                key: "epoch",
                header: "Key epoch",
                align: "right",
                render: (d) => count(d.head.epoch),
              },
              {
                key: "records",
                header: "Records",
                align: "right",
                render: (d) => count(d.head.recordsCount),
              },
              {
                key: "members",
                header: "Active members",
                align: "right",
                render: (d) => count(d.memberCount),
              },
              { key: "updated", header: "Last commit", render: (d) => dateText(d.updatedAt) },
              {
                key: "open",
                header: "Action",
                render: (d) =>
                  d.dbId === dbId ? (
                    <Button variant="text" onClick={() => navigate("/records")}>
                      Browse records
                    </Button>
                  ) : (
                    <Button variant="text" onClick={() => selectDatabase(d.dbId)}>
                      Open {d.dbId}
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Section>

      {session?.me && <Collections />}

      {identity && client ? (
        <CreateDatabase
          onCreated={(id) => {
            selectDatabase(id);
            touch();
          }}
        />
      ) : (
        <EmptyState
          title="Create your keys to add a database"
          description="Databases are created and signed in this browser."
          action={<Button onClick={() => navigate("/keys")}>Go to keys</Button>}
        />
      )}
    </div>
  );
}

function CreateDatabase({ onCreated }: { onCreated: (dbId: string) => void }) {
  const { client } = useSieve();
  const [name, setName] = useState("");
  const [collection, setCollection] = useState("");
  const [indexes, setIndexes] = useState<DraftIndex[]>(() => [draftIndex()]);
  const action = useAction();
  return (
    <Section title="Create a database">
      <form
        className="surface-card card-pad"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(
            async () => {
              await client!.createDatabase(name.trim(), {
                name: collection.trim(),
                indexes: specsOf(indexes),
              });
              return name.trim();
            },
            (id) => {
              onCreated(id);
              setName("");
              setCollection("");
              setIndexes([draftIndex()]);
              return `Created ${id}. Version 1 is signed and committed.`;
            },
          );
        }}
      >
        <div className="form-grid">
          <TextField
            label="Database name"
            hint="Lowercase letters, digits, - or _. Public on Diana."
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <TextField
            label="First collection"
            hint="Use an opaque name if it is sensitive. Collection identifiers appear on Diana."
            value={collection}
            onChange={(e) => setCollection(e.target.value)}
            required
          />
        </div>
        <IndexEditor value={indexes} onChange={setIndexes} />
        <ErrorBanner errors={action.error ? [{ message: action.error }] : []} />
        <div className="actions">
          <Button type="submit" disabled={action.busy || !name || !collection}>
            {action.busy ? "Encrypting and signing…" : "Create database"}
          </Button>
        </div>
        <StatusLine status={action.status} />
      </form>
    </Section>
  );
}

function Collections() {
  const { session, touch } = useSieve();
  const [name, setName] = useState("");
  const [indexes, setIndexes] = useState<DraftIndex[]>(() => [draftIndex()]);
  const action = useAction();
  if (!session) return null;
  return (
    <Section title={`Collections in ${session.dbId}`}>
      {session.collections.length > 0 && (
        <ul className="list" aria-label="Collections">
          {session.collections.map((c) => (
            <li className="setting" key={c.name}>
              <span className="row-main">
                <strong>{c.name}</strong>
                <small>
                  {c.indexes.length === 0
                    ? "No searchable fields"
                    : c.indexes
                        .map((s) => `${s.field} (${s.mode === "exact" ? "exact" : "keywords"})`)
                        .join(", ")}
                </small>
              </span>
            </li>
          ))}
        </ul>
      )}
      {session.canWrite && (
        <form
          className="surface-card card-pad"
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(
              () => session.createCollection(name.trim(), specsOf(indexes)),
              (c) => {
                touch();
                setName("");
                setIndexes([draftIndex()]);
                return `Added collection. Version ${c.version} committed.`;
              },
            );
          }}
        >
          <h3 className="card-title">Add a collection</h3>
          <TextField
            label="Collection name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <IndexEditor value={indexes} onChange={setIndexes} />
          <ErrorBanner errors={action.error ? [{ message: action.error }] : []} />
          <div className="actions">
            <Button type="submit" disabled={action.busy || !name}>
              {action.busy ? "Signing…" : "Add collection"}
            </Button>
          </div>
          <StatusLine status={action.status} />
        </form>
      )}
    </Section>
  );
}
