import { useCallback, useState } from "react";
import { Identity } from "../PublishingIdentity.tsx";
import { useSieve } from "../state.tsx";
import { message } from "../view.tsx";

export function Keys() {
  const { account, setAccount } = useSieve();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback((action: () => Promise<void>) => {
    setError("");
    setBusy(true);
    void action()
      .catch((error: unknown) => setError(message(error)))
      .finally(() => setBusy(false));
  }, []);
  return (
    <>
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
      <Identity account={account} setAccount={setAccount} busy={busy} run={run} />
    </>
  );
}
