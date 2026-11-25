import type { ReactNode } from "react";
import { Button, EmptyState, ErrorBanner } from "../components";
import type { DatabaseSession } from "../sdk/client.ts";
import { useSieve } from "../state.tsx";

export type Navigate = (path: RouteId) => void;
export type RouteId =
  | "/"
  | "/records"
  | "/query"
  | "/access"
  | "/history"
  | "/commitments"
  | "/performance"
  | "/keys";

/** Renders children only when there is an identity and an open, verified session. */
export function RequireSession({
  navigate,
  children,
}: {
  navigate: Navigate;
  children: (s: DatabaseSession) => ReactNode;
}) {
  const { identity, dbId, session, sessionError, sessionLoading, reload } = useSieve();
  if (!identity) {
    return (
      <EmptyState
        title="Create your keys first"
        description="Sieve encrypts and signs in this browser. Create a post-quantum identity to open a database."
        action={<Button onClick={() => navigate("/keys")}>Go to keys</Button>}
      />
    );
  }
  if (!dbId) {
    return (
      <EmptyState
        title="No database selected"
        description="Create a database or open one you are a member of."
        action={<Button onClick={() => navigate("/")}>Go to databases</Button>}
      />
    );
  }
  if (sessionError) {
    return (
      <ErrorBanner
        errors={[{ message: `Could not open ${dbId}: ${sessionError}` }]}
        action={
          <Button variant="secondary" size="compact" onClick={() => void reload()}>
            Try again
          </Button>
        }
      />
    );
  }
  if (!session || sessionLoading) {
    return (
      <p className="muted" role="status">
        Verifying {dbId} against its committed state…
      </p>
    );
  }
  if (!session.me || session.keys.size === 0) {
    return (
      <EmptyState
        title="You are not a member of this database"
        description="Share your recipient card from the Keys page with an owner. They can grant you access."
        action={<Button onClick={() => navigate("/keys")}>Show my recipient card</Button>}
      />
    );
  }
  return <>{children(session)}</>;
}
