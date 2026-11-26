import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  SieveClient,
  dianaApi,
  localPerfLog,
  type DatabaseSummary,
  type ServiceConfig,
  type SieveApi,
  type DatabaseSession,
  type Identity,
  type PerfLog,
} from "@sieve/sdk";
import { commitments, deployment, publicDb, rpc, snapshot } from "./runtime.ts";
import type { Account } from "./PublishingIdentity.tsx";
import { send, transactionError } from "../../scripts/transactions.ts";
import { message } from "./view.tsx";

const seed = await snapshot;

export interface SieveState {
  api: SieveApi;
  config: ServiceConfig | null;
  configError: string | null;
  identity: Identity | null;
  account?: Account;
  setAccount: (account?: Account) => void;
  client: SieveClient | null;
  perf: PerfLog;
  databases: DatabaseSummary[] | null;
  refreshDatabases: () => Promise<void>;
  dbId: string | null;
  selectDatabase: (dbId: string | null) => void;
  session: DatabaseSession | null;
  sessionError: string | null;
  sessionLoading: boolean;
  /** Re-open the session (after a write elsewhere) and bump `revision`. */
  reload: () => Promise<void>;
  /** Increments whenever the session head changes; views refetch on change. */
  revision: number;
  touch: () => void;
}

const Context = createContext<SieveState | null>(null);

export function useSieve(): SieveState {
  const value = useContext(Context);
  if (!value) throw new Error("useSieve outside SieveProvider");
  return value;
}

export const messageOf = message;

const DB_KEY = "sieve-db";

export function SieveProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<Account>();
  const identity = account?.identity ?? null;
  const api = useMemo(
    () =>
      account
        ? dianaApi(
            rpc,
            deployment,
            {
              address: account.account.address,
              identity: account.identity,
              send: async (to, data) => {
                try {
                  return await send(rpc, account.account, { to, data }, "Publish");
                } catch (error) {
                  throw new Error(transactionError(error) ?? message(error));
                }
              },
            },
            seed,
          )
        : publicDb,
    [account],
  );
  const perf = useMemo(() => localPerfLog(), []);
  const [config, setConfig] = useState<ServiceConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [databases, setDatabases] = useState<DatabaseSummary[] | null>(null);
  const [dbId, setDbId] = useState<string | null>(() => localStorage.getItem(DB_KEY));
  const [session, setSession] = useState<DatabaseSession | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    api.config().then(
      (c) => {
        setConfig(c);
        setConfigError(null);
      },
      (e: unknown) => setConfigError(messageOf(e)),
    );
  }, [api]);

  const client = useMemo(
    () => (config && identity ? new SieveClient(api, identity, commitments, perf) : null),
    [api, config, identity, perf],
  );

  const refreshDatabases = useCallback(async () => {
    try {
      setDatabases(await api.databases());
    } catch (e) {
      setConfigError(messageOf(e));
    }
  }, [api]);

  useEffect(() => {
    if (config) void refreshDatabases();
  }, [config, refreshDatabases]);

  const openSession = useCallback(
    async (current: () => boolean = () => true) => {
      if (!client || !dbId) {
        setSession(null);
        return;
      }
      setSessionLoading(true);
      setSessionError(null);
      try {
        const opened = await client.open(dbId);
        if (!current()) return;
        setSession(opened);
        setRevision((r) => r + 1);
      } catch (e) {
        if (!current()) return;
        setSession(null);
        setSessionError(messageOf(e));
      } finally {
        if (current()) setSessionLoading(false);
      }
    },
    [client, dbId],
  );

  useEffect(() => {
    let live = true;
    void openSession(() => live);
    return () => {
      live = false;
    };
  }, [openSession]);

  const value: SieveState = {
    api,
    config,
    configError,
    identity,
    account,
    setAccount,
    client,
    perf,
    databases,
    refreshDatabases,
    dbId,
    selectDatabase: (next) => {
      if (next) localStorage.setItem(DB_KEY, next);
      else localStorage.removeItem(DB_KEY);
      setDbId(next);
    },
    session: session?.dbId === dbId && session.client === client ? session : null,
    sessionError,
    sessionLoading,
    reload: () => openSession(),
    revision,
    touch: () => {
      setRevision((r) => r + 1);
      void refreshDatabases();
    },
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
