import {
  FILTER_CONDITIONS,
  type FilterRow,
  readFileFilters,
  writeFileFilters,
} from "@t3tools/zm-client/automationFilters";
import { MAX_WEBHOOK_FILTERS } from "@t3tools/contracts";
import { LockIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "~/components/ui/autocomplete";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

/** `on.webhook.filters` as rows under the file text; every edit rewrites the text. */
export function AutomationFilterRows(props: { text: string; onChange: (text: string) => void }) {
  const filters = readFileFilters(props.text);
  if (filters.kind === "none") return null;
  if (filters.kind === "unreadable") {
    return <p className="mt-3 text-muted-foreground text-xs">Filters: {filters.reason}</p>;
  }
  const { rows, locked, preset, fields } = filters;
  const set = (next: ReadonlyArray<FilterRow>) =>
    props.onChange(writeFileFilters(props.text, next));
  const update = (index: number, patch: Partial<FilterRow>) =>
    set(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  return (
    <div className="mt-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <Label>Filters</Label>
          <p className="text-muted-foreground text-xs">
            Run only when every filter matches; other requests are logged as filtered.
          </p>
        </div>
        <Button
          className="shrink-0"
          variant="outline"
          size="sm"
          disabled={locked.length + rows.length >= MAX_WEBHOOK_FILTERS}
          onClick={() => set([...rows, { path: "", op: "equals", values: [] }])}
        >
          <PlusIcon />
          Add filter
        </Button>
      </div>
      {locked.map((row, index) => (
        <FilterRowControls
          // oxlint-disable-next-line react/no-array-index-key -- a preset's rows never reorder
          key={`locked-${index}`}
          row={row}
          label={`Preset filter ${index + 1}`}
          fields={fields}
          lockedBy={preset?.label ?? "preset"}
        />
      ))}
      {rows.map((row, index) => (
        <FilterRowControls
          // oxlint-disable-next-line react/no-array-index-key -- rows are derived from the text; position is their identity
          key={index}
          row={row}
          label={`Filter ${index + 1}`}
          fields={fields}
          onChange={(patch) => update(index, patch)}
          onRemove={() => set(rows.filter((_, at) => at !== index))}
        />
      ))}
    </div>
  );
}

function FilterRowControls(props: {
  row: FilterRow;
  label: string;
  fields: ReadonlyArray<string>;
  /** Set for a preset's row: shown, not editable. */
  lockedBy?: string;
  onChange?: (patch: Partial<FilterRow>) => void;
  onRemove?: () => void;
}) {
  const { row, label, onChange } = props;
  const disabled = onChange === undefined;
  return (
    <div className="flex flex-wrap items-start gap-2">
      <div className="grid min-w-40 flex-1 grid-cols-1">
        <Autocomplete
          items={props.fields}
          value={row.path}
          onValueChange={(path) => onChange?.({ path })}
          openOnInputClick
        >
          <AutocompleteInput
            size="sm"
            aria-label={`${label} field`}
            placeholder="body.from"
            spellCheck={false}
            disabled={disabled}
          />
          {props.fields.length > 0 ? (
            <AutocompletePopup>
              <AutocompleteList>
                {(field: string) => (
                  <AutocompleteItem key={field} value={field}>
                    {field}
                  </AutocompleteItem>
                )}
              </AutocompleteList>
            </AutocompletePopup>
          ) : null}
        </Autocomplete>
      </div>
      <Select
        value={row.op}
        disabled={disabled}
        onValueChange={(op) => {
          const known = FILTER_CONDITIONS.find((condition) => condition.op === op);
          if (known)
            onChange?.({
              op: known.op,
              values: row.values
                .filter((value) => value !== "")
                .slice(0, known.op === "in" ? undefined : 1),
            });
        }}
      >
        <div className="grid w-32 shrink-0 grid-cols-1">
          <SelectTrigger size="sm" aria-label={`${label} condition`}>
            <SelectValue>
              {FILTER_CONDITIONS.find((condition) => condition.op === row.op)?.label}
            </SelectValue>
          </SelectTrigger>
        </div>
        <SelectPopup>
          {FILTER_CONDITIONS.map((condition) => (
            <SelectItem key={condition.op} value={condition.op}>
              {condition.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {row.op === "exists" ? (
        <div className="min-w-40 flex-1" />
      ) : row.op === "in" ? (
        <ValueChips
          // Typed-but-uncommitted text belongs to these values, not to whichever row takes this slot.
          key={row.values.join("\n")}
          label={label}
          values={row.values}
          disabled={disabled}
          onChange={(values) => onChange?.({ values })}
        />
      ) : (
        <div className="grid min-w-40 flex-1 grid-cols-1">
          <Input
            size="sm"
            aria-label={`${label} value`}
            placeholder="main"
            spellCheck={false}
            disabled={disabled}
            value={row.values[0] ?? ""}
            onChange={(event) => onChange?.({ values: [event.target.value] })}
          />
        </div>
      )}
      {props.lockedBy !== undefined ? (
        <Button
          variant="ghost"
          size="icon-sm"
          disabled
          aria-label={`Set by the ${props.lockedBy} preset`}
          title={`Set by the ${props.lockedBy} preset`}
        >
          <LockIcon />
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove ${label.toLowerCase()}`}
          onClick={props.onRemove}
        >
          <Trash2Icon />
        </Button>
      )}
    </div>
  );
}

/** "Is one of" values as chips; Enter, a comma or leaving the field adds what was typed. */
function ValueChips(props: {
  label: string;
  values: ReadonlyArray<string>;
  disabled: boolean;
  onChange: (values: ReadonlyArray<string>) => void;
}) {
  const [pending, setPending] = useState("");
  const commit = () => {
    const added = pending
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value !== "" && !props.values.includes(value));
    if (added.length > 0) props.onChange([...props.values, ...added]);
    setPending("");
  };
  return (
    <div className="flex min-w-40 flex-1 flex-wrap items-center gap-1">
      {props.values.map((value) => (
        <Badge key={value} variant="outline" size="control">
          {value}
          {props.disabled ? null : (
            <button
              type="button"
              aria-label={`Remove ${value}`}
              onClick={() => props.onChange(props.values.filter((item) => item !== value))}
            >
              <XIcon />
            </button>
          )}
        </Badge>
      ))}
      {props.disabled ? null : (
        <div className="grid min-w-24 flex-1 grid-cols-1">
          <Input
            size="sm"
            aria-label={`${props.label} values`}
            placeholder={props.values.length === 0 ? "a@example.com, b@example.com" : "Add…"}
            spellCheck={false}
            value={pending}
            onChange={(event) => setPending(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === ",") {
                event.preventDefault();
                commit();
              } else if (event.key === "Backspace" && pending === "" && props.values.length > 0) {
                props.onChange(props.values.slice(0, -1));
              }
            }}
          />
        </div>
      )}
    </div>
  );
}
