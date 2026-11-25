import { useMemo, useState } from "react";
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "@sieve/core";
import { Button, ConfirmDialog, ErrorBanner, GroupedList, SettingRow } from "../components";
import {
  cardToText,
  exportSeeds,
  importSeeds,
  newIdentity,
  recipientCardOf,
  type Identity,
} from "../sdk/identity.ts";
import { useSieve } from "../state.tsx";
import { API_BASE } from "../state.tsx";
import { CopyButton, download, Hash, Section, StatusLine, TextField, useAction } from "../ui.tsx";

export function Keys() {
  const { identity, setIdentity, config } = useSieve();
  return (
    <div className="section-stack">
      {identity ? (
        <IdentityDetails identity={identity} onRemove={() => setIdentity(null)} />
      ) : (
        <CreateIdentity onReady={setIdentity} />
      )}
      <Section title="Service">
        <GroupedList label="Service">
          <SettingRow label="API" value={<span className="hash wrap">{API_BASE}</span>} />
          {config && (
            <SettingRow
              label="Network"
              value={
                config.network === "local"
                  ? "Local devnet (no chain)"
                  : `QoreChain Diana (${config.chainId}, EVM ${config.evmChainId})`
              }
            />
          )}
          {config?.registry && (
            <SettingRow label="Commitment registry" value={<Hash value={config.registry} copy />} />
          )}
        </GroupedList>
      </Section>
    </div>
  );
}

function CreateIdentity({ onReady }: { onReady: (i: Identity) => void }) {
  const [label, setLabel] = useState("");
  const create = useAction();
  return (
    <>
      <Section title="Create your keys">
        <form
          className="surface-card card-pad"
          onSubmit={(e) => {
            e.preventDefault();
            void create.run(
              async () => newIdentity(label.trim()),
              (i) => {
                onReady(i);
                return "Keys created.";
              },
            );
          }}
        >
          <p className="muted">
            Sieve creates an ML-DSA-87 signing key and an ML-KEM-1024 encryption key in this
            browser. Private keys never leave it; download the recovery file afterwards.
          </p>
          <TextField
            label="Display name"
            hint="Shown to other members of databases you join."
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            required
            maxLength={64}
          />
          <ErrorBanner errors={create.error ? [{ message: create.error }] : []} />
          <div className="actions">
            <Button type="submit" disabled={create.busy || !label.trim()}>
              Create keys
            </Button>
          </div>
          <StatusLine status={create.status} />
        </form>
      </Section>
      <Section title="Restore from a recovery file">
        <div className="surface-card card-pad">
          <ErrorBanner errors={create.error ? [] : []} />
          <label className="field">
            <span>Recovery file</span>
            <input
              type="file"
              accept="application/json,.json"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file)
                  void create.run(
                    async () => importSeeds(await file.text()),
                    (i) => (onReady(i), `Restored keys for ${i.label}.`),
                  );
              }}
            />
          </label>
        </div>
      </Section>
    </>
  );
}

function IdentityDetails({ identity, onRemove }: { identity: Identity; onRemove: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const card = useMemo(() => cardToText(recipientCardOf(identity)), [identity]);
  return (
    <>
      <Section title={identity.label}>
        <GroupedList label="Your keys">
          <SettingRow label="Member ID" value={<Hash value={identity.memberId} copy />} />
          <SettingRow
            label="Signing key"
            value={`ML-DSA-87 · fingerprint ${toHex(sha256(identity.signPublicKey)).slice(0, 16)}`}
          />
          <SettingRow
            label="Encryption key"
            value={`ML-KEM-1024 + X25519 · fingerprint ${toHex(sha256(identity.seal.mlkemPublicKey)).slice(0, 16)}`}
          />
        </GroupedList>
      </Section>
      <Section title="Recipient card">
        <div className="surface-card card-pad">
          <p className="muted">
            Give this to a database owner so they can grant you access. It holds only public keys,
            signed by your ML-DSA-87 key.
          </p>
          <div className="actions">
            <CopyButton text={card} label="Copy recipient card" />
            <Button
              variant="secondary"
              size="compact"
              onClick={() => download(`sieve-recipient-${identity.label}.txt`, card, "text/plain")}
            >
              Download card
            </Button>
          </div>
        </div>
      </Section>
      <Section title="Recovery">
        <div className="surface-card card-pad">
          <p className="muted">
            The recovery file contains your private seeds. Anyone with it can read your databases.
            Keep it offline.
          </p>
          <div className="actions">
            <Button
              variant="secondary"
              size="compact"
              onClick={() =>
                download(`sieve-recovery-${identity.label}.json`, exportSeeds(identity))
              }
            >
              Download recovery file
            </Button>
            <Button variant="text" danger onClick={() => setConfirm(true)}>
              Remove keys from this browser
            </Button>
          </div>
        </div>
      </Section>
      <ConfirmDialog
        open={confirm}
        title="Remove your keys from this browser?"
        description="Without the recovery file you lose access to every database. Membership is not revoked."
        confirmLabel="Remove keys"
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          onRemove();
        }}
      />
    </>
  );
}
