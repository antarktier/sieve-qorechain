import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { httpApi, type DatabaseSummary, type ServiceConfig, type SieveApi } from "./sdk/api.ts";
import { SieveClient, type DatabaseSession } from "./sdk/client.ts";
import { localIdentityStore, type Identity, type IdentityStore } from "./sdk/identity.ts";
import { localPerfLog, type PerfLog } from "./sdk/perf.ts";
import { commitmentSourceFor } from "./sdk/registry.ts";

export const API_BASE: string =
  import.meta.env.VITE_SIEVE_API ?? "https://sieve-api.antarktier.com";

export interface SieveState {
  api: SieveApi;
  config: ServiceConfig | null;
  configError: string | null;
  identity: Identity | null;
  setIdentity: (identity: Identity | null) => void;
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

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const DB_KEY = "sieve-db";

export function SieveProvider({
  children,
  api: injectedApi,
  identityStore,
  perfLog,
}: {
  children: ReactNode;
  api?: SieveApi;
  identityStore?: IdentityStore;
  perfLog?: PerfLog;
}) {
  const api = useMemo(() => injectedApi ?? httpApi(API_BASE), [injectedApi]);
  const store = useMemo(() => identityStore ?? localIdentityStore(), [identityStore]);
  const perf = useMemo(() => perfLog ?? localPerfLog(), [perfLog]);
  const [config, setConfig] = useState<ServiceConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [identity, setIdentityState] = useState<Identity | null>(() => store.load());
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
    () =>
      config && identity
        ? new SieveClient(api, identity, commitmentSourceFor(config, api), perf)
        : null,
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

  const openSession = useCallback(async () => {
    if (!client || !dbId) {
      setSession(null);
      return;
    }
    setSessionLoading(true);
    setSessionError(null);
    try {
      setSession(await client.open(dbId));
      setRevision((r) => r + 1);
    } catch (e) {
      setSession(null);
      setSessionError(messageOf(e));
    } finally {
      setSessionLoading(false);
    }
  }, [client, dbId]);

  useEffect(() => {
    void openSession();
  }, [openSession]);

  const value: SieveState = {
    api,
    config,
    configError,
    identity,
    setIdentity: (next) => {
      if (next) store.save(next);
      else store.clear();
      setIdentityState(next);
    },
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
    session,
    sessionError,
    sessionLoading,
    reload: openSession,
    revision,
    touch: () => {
      setRevision((r) => r + 1);
      void refreshDatabases();
    },
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
