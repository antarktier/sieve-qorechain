import { isAddress } from "viem";
import { hasRegisteredKey } from "@sieve/sdk";
import { deployment, rpc } from "../runtime.ts";
import { useState } from "react";
import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  ErrorBanner,
  GroupedList,
  Select,
  SettingRow,
} from "../components";
import type { Member, Role } from "@sieve/sdk";
import type { DatabaseSession } from "@sieve/sdk";
import { cardFromText } from "@sieve/sdk";
import { useSieve } from "../state.tsx";
import { count, Hash, Section, StatusLine, TextArea, useAction } from "../ui.tsx";
import { RequireSession, type Navigate } from "./common.tsx";

export function Access({ navigate }: { navigate: Navigate }) {
  return (
    <RequireSession navigate={navigate}>
      {(s) => <AccessView session={s} navigate={navigate} />}
    </RequireSession>
  );
}

const roleLabel: Record<Role, string> = { owner: "Owner", writer: "Writer", reader: "Reader" };
const roleOptions: { value: Role; label: string }[] = [
  { value: "reader", label: "Reader: search and read" },
  { value: "writer", label: "Writer: also add and edit records" },
];

function AccessView({ session, navigate }: { session: DatabaseSession; navigate: Navigate }) {
  const { touch } = useSieve();
  const [recipientAddress, setRecipientAddress] = useState("");
  const [cardText, setCardText] = useState("");
  const [role, setRole] = useState<Role>("reader");
  const [revoking, setRevoking] = useState<Member | null>(null);
  const [rotating, setRotating] = useState(false);
  const action = useAction();
  const heldEpochs = [...session.keys.keys()].sort((a, b) => a - b);

  return (
    <div className="section-stack">
      <ErrorBanner errors={action.error ? [{ message: action.error }] : []} />
      <StatusLine status={action.status} />
      <Section
        title={`${count(session.members.length)} ${session.members.length === 1 ? "member" : "members"}`}
      >
        <DataTable<Member>
          caption="Members"
          rows={session.members}
          rowKey={(m) => m.memberId}
          columns={[
            {
              key: "name",
              header: "Name",
              render: (m) => (
                <span className="cell-title">
                  {m.label} {m.memberId === session.me?.memberId && <Badge>You</Badge>}
                </span>
              ),
            },
            { key: "role", header: "Role", render: (m) => roleLabel[m.role] },
            {
              key: "id",
              header: "Member ID",
              render: (m) => <Hash value={m.memberId} head={8} tail={6} />,
            },
            {
              key: "added",
              header: "Added in",
              align: "right",
              render: (m) => `v${count(m.addedVersion)}`,
            },
            {
              key: "status",
              header: "Status",
              render: (m) =>
                m.revokedVersion === null ? (
                  <Badge tone="success">Active</Badge>
                ) : (
                  <Badge tone="warn">Revoked in v{count(m.revokedVersion)}</Badge>
                ),
            },
            ...(session.canAdmin
              ? [
                  {
                    key: "act",
                    header: "Action",
                    render: (m: Member) =>
                      m.revokedVersion === null && m.memberId !== session.me?.memberId ? (
                        <Button variant="text" danger onClick={() => setRevoking(m)}>
                          Revoke {m.label}
                        </Button>
                      ) : null,
                  },
                ]
              : []),
          ]}
        />
        <p className="muted small">
          Every member&rsquo;s ML-KEM-1024 key is bound to their ML-DSA-87 key by a signature, and
          the list is committed in the state root.
        </p>
      </Section>

      <Section title="Key epochs">
        <GroupedList label="Key epochs">
          <SettingRow label="Current epoch" value={count(session.head.state.epoch)} />
          <SettingRow label="Epochs you can decrypt" value={heldEpochs.join(", ")} />
        </GroupedList>
        {session.canAdmin && (
          <div className="actions">
            <Button variant="secondary" onClick={() => setRotating(true)} disabled={action.busy}>
              Rotate key
            </Button>
          </div>
        )}
      </Section>

      {session.canAdmin ? (
        <Section title="Grant access">
          <form
            className="surface-card card-pad"
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(
                async () => {
                  const card = cardFromText(cardText);
                  if (!isAddress(recipientAddress))
                    throw new Error("Enter the recipient's EVM address.");
                  if (
                    !(await hasRegisteredKey(
                      rpc,
                      deployment.registry,
                      recipientAddress,
                      card.signPublicKey,
                    ))
                  ) {
                    throw new Error("The card does not match a possession-proven key on Diana.");
                  }
                  await session.grant(card, role);
                  return card.label;
                },
                (label) => {
                  touch();
                  setCardText("");
                  setRecipientAddress("");
                  return `Granted ${label} access. Their keys are sealed with ML-KEM-1024.`;
                },
              );
            }}
          >
            <TextArea
              label="Recipient card"
              hint='Ask the person for the card on their Keys page. It starts with "sieve-recipient-v1:".'
              value={cardText}
              onChange={setCardText}
              rows={4}
            />
            <label className="field">
              <span>Recipient EVM address</span>
              <input
                required
                value={recipientAddress}
                onChange={(e) => setRecipientAddress(e.target.value)}
              />
            </label>
            <Select label="Role" value={role} options={roleOptions} onChange={setRole} />
            <div className="actions">
              <Button type="submit" disabled={action.busy || !cardText.trim()}>
                {action.busy ? "Sealing keys and signing…" : "Grant access"}
              </Button>
              <Button variant="text" onClick={() => navigate("/keys")}>
                Show my own card
              </Button>
            </div>
          </form>
        </Section>
      ) : (
        <p className="muted">Only owners can grant or revoke access.</p>
      )}

      <ConfirmDialog
        open={revoking !== null}
        title={`Revoke ${revoking?.label ?? ""}?`}
        description="Sieve starts a new key epoch that they cannot open, so they cannot read anything written from now on. Data they already read cannot be taken back."
        confirmLabel="Revoke and rotate key"
        onCancel={() => setRevoking(null)}
        onConfirm={() => {
          const m = revoking!;
          setRevoking(null);
          void action.run(
            () => session.revoke(m.memberId),
            (c) => {
              touch();
              return `Revoked ${m.label}. Version ${count(c.version)} uses key epoch ${count(session.head.state.epoch)}.`;
            },
          );
        }}
      />
      <ConfirmDialog
        open={rotating}
        title="Rotate the database key?"
        description="New records use a fresh key sealed to every active member. Existing records stay readable with their current key."
        confirmLabel="Rotate key"
        onCancel={() => setRotating(false)}
        onConfirm={() => {
          setRotating(false);
          void action.run(
            () => session.rotate(),
            () => {
              touch();
              return `Rotated. New records use key epoch ${count(session.head.state.epoch)}.`;
            },
          );
        }}
      />
    </div>
  );
}
