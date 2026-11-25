import { Plus, X } from "lucide-react";
import type { IndexMode, IndexSpec } from "@sieve/core";
import { Button, Select } from "../components";

export interface DraftIndex extends IndexSpec {
  key: number;
}

let next = 1;
export const draftIndex = (field = "", mode: IndexMode = "exact"): DraftIndex => ({
  key: next++,
  field,
  mode,
});

export const modeOptions: { value: IndexMode; label: string }[] = [
  { value: "exact", label: "Exact match" },
  { value: "keyword", label: "Keywords" },
];

export function IndexEditor({
  value,
  onChange,
}: {
  value: DraftIndex[];
  onChange: (v: DraftIndex[]) => void;
}) {
  const update = (key: number, patch: Partial<IndexSpec>) =>
    onChange(value.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  return (
    <fieldset className="index-editor">
      <legend className="field-legend">Searchable fields</legend>
      <p className="field-hint">
        Only these fields get blind indexes. Exact match compares the whole value; keywords match
        single words, ignoring case.
      </p>
      {value.map((d, i) => (
        <div className="index-row" key={d.key}>
          <label className="field">
            <span>Field {i + 1}</span>
            <input
              value={d.field}
              placeholder="e.g. ward"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => update(d.key, { field: e.target.value.trim() })}
            />
          </label>
          <Select
            label={`Field ${i + 1} match`}
            value={d.mode}
            options={modeOptions}
            onChange={(mode) => update(d.key, { mode })}
          />
          <button
            type="button"
            className="icon-button"
            aria-label={`Remove field ${i + 1}`}
            onClick={() => onChange(value.filter((x) => x.key !== d.key))}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      ))}
      <div>
        <Button
          variant="secondary"
          size="compact"
          onClick={() => onChange([...value, draftIndex()])}
        >
          <Plus size={15} aria-hidden="true" /> Add searchable field
        </Button>
      </div>
    </fieldset>
  );
}

export const specsOf = (drafts: DraftIndex[]): IndexSpec[] =>
  drafts.filter((d) => d.field !== "").map(({ field, mode }) => ({ field, mode }));
