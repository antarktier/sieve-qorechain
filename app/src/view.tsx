import { useId, type ReactNode } from "react";
import { Button } from "./components/index.ts";

export function Panel({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const id = useId();
  return (
    <section className="surface-card card-pad sieve-panel" aria-labelledby={id}>
      <div className="section-header">
        <h2 id={id}>{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function Action({
  children,
  busy,
  secondary = false,
  onClick,
}: {
  children: ReactNode;
  busy?: boolean;
  secondary?: boolean;
  onClick?: () => void;
}) {
  return (
    <Button
      disabled={busy}
      shape="control"
      variant={secondary ? "secondary" : "primary"}
      type={onClick ? "button" : "submit"}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

export const number = (value: number) =>
  new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(value);
export const bytes = (value: number) =>
  value >= 1024 ? `${number(value / 1024)} KiB` : `${number(value)} B`;
export const date = (time: number) =>
  new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(time);

export function download(name: string, text: string, type = "application/json") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function message(error: unknown) {
  if (error instanceof Error)
    return "shortMessage" in error && typeof error.shortMessage === "string"
      ? error.shortMessage
      : (error.message.split("\n")[0] ?? "The operation failed.");
  return "The operation failed. Try again.";
}
