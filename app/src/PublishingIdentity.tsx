import { useState } from "react";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

import { cardToText, dianaAccount, hasRegisteredKey, recipientCardOf } from "@sieve/sdk";

import { deployment, inTest, rpc } from "./runtime.ts";
import { Action, Field, Panel, download } from "./view.tsx";
type Run = (action: () => Promise<void>) => void;

export type Account = ReturnType<typeof dianaAccount>;

export function Identity({
  account,
  setAccount,
  busy,
  run,
}: {
  account?: Account;
  setAccount: (a?: Account) => void;
  busy: boolean;
  run: Run;
}) {
  const [label, setLabel] = useState("");
  const [phrase, setPhrase] = useState("");
  const [generated, setGenerated] = useState("");
  const [registered, setRegistered] = useState<boolean>();
  const check = (item: Account) =>
    hasRegisteredKey(rpc, deployment.registry, item.account.address, item.identity.signPublicKey);
  return (
    <Panel title="Publishing identity">
      {account ? (
        <div className="form-stack">
          <dl className="detail-list">
            <div>
              <dt>Identity</dt>
              <dd>{account.identity.label}</dd>
            </div>
            <div>
              <dt>Native account</dt>
              <dd>
                <code>{account.bech32}</code>
              </dd>
            </div>
            <div>
              <dt>EVM account</dt>
              <dd>
                <code>{account.account.address}</code>
              </dd>
            </div>
            {registered !== undefined && (
              <div>
                <dt>PQ key registration</dt>
                <dd>{registered ? "Proof of possession verified" : "Registration required"}</dd>
              </div>
            )}
          </dl>
          {generated && (
            <div className="backup">
              <p>Save your recovery phrase before locking this identity.</p>
              <Action
                secondary
                onClick={() => download("sieve-diana-recovery.txt", generated, "text/plain")}
              >
                Download recovery phrase
              </Action>
            </div>
          )}
          <div className="actions">
            <Action
              busy={busy}
              secondary
              onClick={() => run(async () => setRegistered(await check(account)))}
            >
              Check PQ registration
            </Action>
            <Action
              secondary
              onClick={() =>
                download(
                  "sieve-recipient.txt",
                  cardToText(recipientCardOf(account.identity)),
                  "text/plain",
                )
              }
            >
              Download public recipient card
            </Action>
            <Action
              busy={busy}
              secondary
              onClick={() => {
                setGenerated("");
                setRegistered(undefined);
                setAccount(undefined);
              }}
            >
              Lock identity
            </Action>
          </div>
          {!inTest && (
            <p className="muted">
              Fund the native account, register its PQ key and open a registry-scoped EVM window
              using the{" "}
              <a href="https://github.com/antarktier/sieve/blob/main/docs/deployment.md#configure-a-publishing-account">
                Diana setup instructions
              </a>
              .
            </p>
          )}
        </div>
      ) : (
        <form
          className="form-stack"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              const from = dianaAccount(label.trim(), phrase);
              setAccount(from);
              setPhrase("");
            });
          }}
        >
          <p className="muted">
            Unlock a dedicated Diana testnet account. Recovery phrases and private keys stay in this
            browser session.
          </p>
          <Field label="Identity label">
            <input
              required
              value={label}
              maxLength={64}
              onChange={(e) => setLabel(e.target.value)}
            />
          </Field>
          <Field label="Diana recovery phrase">
            <input
              type="password"
              required
              value={phrase}
              autoComplete="off"
              onChange={(e) => setPhrase(e.target.value)}
            />
          </Field>
          <div className="actions">
            <Action busy={busy}>Unlock identity</Action>
            <Action
              busy={busy}
              secondary
              onClick={() =>
                run(async () => {
                  if (!label.trim()) throw new Error("Enter an identity label first.");
                  const phrase = generateMnemonic(wordlist, 256);
                  setAccount(dianaAccount(label.trim(), phrase));
                  setGenerated(phrase);
                })
              }
            >
              Generate Diana identity
            </Action>
          </div>
        </form>
      )}
    </Panel>
  );
}
