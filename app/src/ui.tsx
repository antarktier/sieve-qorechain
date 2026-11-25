import { Check, Copy } from "lucide-react";
import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { EmptyState } from "./components";
import { messageOf } from "./state.tsx";

const nf = (digits = 0) => new Intl.NumberFormat(undefined, { maximumFractionDigits: digits });

export const count = (n: number) => nf().format(n);

export function bytesText(n: number): string {
  if (n < 1024) return `${nf().format(n)} B`;
  if (n < 1024 * 1024) return `${nf(1).format(n / 1024)} KiB`;
  return `${nf(2).format(n / 1024 / 1024)} MiB`;
}

export function msText(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  if (ms >= 1000) return `${nf(2).format(ms / 1000)} s`;
  return `${nf(ms < 10 ? 1 : 0).format(ms)} ms`;
}

export function dateText(unixSeconds: number): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    unixSeconds * 1000,
  );
}

/** Shortened hex with the full value available to copy and to assistive tech. */
export function Hash({
  value,
  head = 10,
  tail = 8,
  copy = false,
}: {
  value: string;
  head?: number;
  tail?: number;
  copy?: boolean;
}) {
  const short =
    value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
  return (
    <span className="hash-cell">
      <code className="hash" title={value}>
        <span aria-hidden="true">{short}</span>
        <span className="sr-only">{value}</span>
      </code>
      {copy && <CopyButton text={value} label="Copy full value" />}
    </span>
  );
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={done ? "Copied" : label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
    </button>
  );
}

export function TextField({
  label,
  hint,
  error,
  ...input
}: { label: string; hint?: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <label className="field" htmlFor={id}>
      <span>{label}</span>
      <input
        id={id}
        aria-describedby={hint || error ? `${id}-note` : undefined}
        aria-invalid={error ? true : undefined}
        autoComplete="off"
        spellCheck={false}
        {...input}
      />
      {(error || hint) && (
        <small id={`${id}-note`} className={error ? "field-error" : "field-hint"}>
          {error ?? hint}
        </small>
      )}
    </label>
  );
}

export function TextArea({
  label,
  hint,
  value,
  onChange,
  rows = 5,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
}) {
  const id = useId();
  return (
    <label className="field" htmlFor={id}>
      <span>{label}</span>
      <textarea
        id={id}
        className="textarea-control mono-input"
        rows={rows}
        value={value}
        spellCheck={false}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {hint && (
        <small id={`${id}-hint`} className="field-hint">
          {hint}
        </small>
      )}
    </label>
  );
}

/** Tracks one async action: busy flag, error text and a success message for a live region. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  async function run<T>(
    work: () => Promise<T>,
    success?: (result: T) => string,
  ): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const result = await work();
      if (success) setStatus(success(result));
      return result;
    } catch (e) {
      setError(messageOf(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, status, run, clear: () => (setError(null), setStatus(null)) };
}

export function StatusLine({ status }: { status: string | null }) {
  return (
    <p role="status" className={status ? "status-line" : "sr-only"}>
      {status ?? ""}
    </p>
  );
}

export function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="section-group" aria-labelledby={id}>
      <div className="section-header">
        <h2 id={id}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Gate({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return <EmptyState title={title} description={description} action={action} />;
}

export function download(name: string, text: string, type = "application/json") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
