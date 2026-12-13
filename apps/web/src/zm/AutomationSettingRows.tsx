import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScheduledTaskId } from "@t3tools/contracts";
import {
  applySettingEdits,
  changedSettingValues,
  draftedRows,
  editSetting,
  readFileSettings,
  type SettingDraft,
  type SettingDrafts,
  type SettingRow,
  settingsProblem,
} from "@t3tools/zm-client/automationSettings";
import { TAKE_BACK_WARNING } from "@t3tools/zm-client/automationReview";
import type { AutomationSummary } from "@t3tools/zm-client/automations";
import {
  visibleToChoices,
  visibleToOf,
  visibleToSetting,
} from "@t3tools/zm-client/automationVisibility";
import { type ComponentProps, useState } from "react";

import {
  ScheduledTaskEditorDialog,
  type ScheduledTaskSettingsField,
  type ScheduledTaskSummaryField,
} from "~/components/settings/ScheduledTasksSettings";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmAutomationFile, zmAutomationFilePut, zmAutomationFileRead } from "./state";
import { useSetVisibleTo, VisibleToSelect } from "./ZmVisibleTo";

/**
 * The file's `settings` as one control per setting, by type, under the file text. A valid edit
 * rewrites that setting's value in the text at once; an invalid one is held in `drafts` and
 * shown, and `settingsProblem(text, drafts)` tells the caller to hold its save.
 */
export function AutomationSettingRows(props: {
  text: string;
  drafts: SettingDrafts | null;
  onChange: (text: string, drafts: SettingDrafts) => void;
}) {
  const { text, drafts } = props;
  const settings = readFileSettings(text);
  if (settings.kind === "unreadable") {
    return <p className="mt-3 text-muted-foreground text-xs">Settings: {settings.reason}</p>;
  }
  const rows = draftedRows(text, drafts);
  if (rows.length === 0) return null;
  const problem = settingsProblem(text, drafts);
  const edit = (row: SettingRow, draft: SettingDraft) => {
    const next = editSetting(text, drafts, row, draft);
    props.onChange(next.text, next.drafts);
  };
  return (
    <div className="mt-3 space-y-2">
      <div className="min-w-0">
        <Label>Settings</Label>
        <p className="text-muted-foreground text-xs">
          A script job gets these as its last argument, --settings-json.
        </p>
      </div>
      {rows.map(({ row, draft, result }) => (
        <div key={row.key} className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex min-w-32 items-baseline gap-1.5">
              <span className="font-mono text-xs">{row.key}</span>
              <span className="text-muted-foreground text-xs">{row.type}</span>
            </span>
            <div className="min-w-40 flex-1">
              <SettingControl row={row} draft={draft} onChange={(next) => edit(row, next)} />
            </div>
          </div>
          {row.help !== null ? <p className="text-muted-foreground text-xs">{row.help}</p> : null}
          {result.ok ? null : <p className="text-destructive text-xs">{result.error}</p>}
        </div>
      ))}
      {problem !== null && rows.every(({ result }) => result.ok) ? (
        <p className="text-destructive text-xs">{problem}</p>
      ) : null}
    </div>
  );
}

function SettingControl(props: {
  row: SettingRow;
  draft: SettingDraft;
  onChange: (draft: SettingDraft) => void;
}) {
  const { row, draft, onChange } = props;
  const label = `Setting ${row.key}`;
  switch (row.control) {
    case "boolean":
      return <Switch aria-label={label} checked={draft === true} onCheckedChange={onChange} />;
    case "enum":
      return (
        <Select value={String(draft)} onValueChange={(value) => onChange(String(value))}>
          <SelectTrigger size="sm" aria-label={label}>
            <SelectValue>{String(draft)}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {row.options.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      );
    case "list":
    case "json":
      return (
        <Textarea
          size="sm"
          aria-label={label}
          spellCheck={false}
          placeholder={row.control === "list" ? "One value a line" : undefined}
          value={String(draft)}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "string":
      return String(draft).includes("\n") ? (
        <Textarea
          size="sm"
          aria-label={label}
          value={String(draft)}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          size="sm"
          aria-label={label}
          value={String(draft)}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "number":
      return (
        <Input
          size="sm"
          aria-label={label}
          inputMode="decimal"
          spellCheck={false}
          value={String(draft)}
          onChange={(event) => onChange(event.target.value)}
        />
      );
  }
}

/**
 * The task form with the job's settings under it. Settings save through the file, as the file
 * editor saves them: after the task, onto the file as it then stands, changing only the values
 * edited here.
 */
export function ScheduledTaskSettingsEditorDialog(
  props: Omit<ComponentProps<typeof ScheduledTaskEditorDialog>, "summary"> & {
    readonly summary: ScheduledTaskSummaryField;
    /** Who can see the job, with the zm projects it can be made visible to. */
    readonly visibleTo?: {
      readonly current: Pick<AutomationSummary, "team" | "share">;
      readonly listed: ReadonlyArray<string>;
    };
  },
) {
  const { visibleTo, ...dialog } = props;
  const { initialEnvironmentId: environmentId, task } = dialog;
  const setVisible = useSetVisibleTo();
  const [picked, setPicked] = useState<string | null>(null);
  const loaded = useEnvironmentQuery(
    task === null ? null : zmAutomationFile({ environmentId, input: { taskId: task.id } }),
  );
  const read = useAtomCommand(zmAutomationFileRead, {
    label: "automation file read",
    reportFailure: false,
  });
  const put = useAtomCommand(zmAutomationFilePut, {
    label: "automation settings save",
    reportFailure: false,
  });
  // `from` is the file the edits were made against, kept so a reload can't count as an edit.
  const [edited, setEdited] = useState<{ from: string; text: string } | null>(null);
  const [drafts, setDrafts] = useState<SettingDrafts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const text = edited?.text ?? loaded.data?.text ?? null;
  const settings = text === null ? null : readFileSettings(text);
  const save = async (at: EnvironmentId, taskId: ScheduledTaskId) => {
    const choice =
      visibleTo === undefined || picked === null
        ? undefined
        : visibleToChoices(visibleTo.listed, visibleTo.current).find(
            (entry) => entry.key === picked,
          );
    // Before the settings, which read the file fresh, so they build on the team just saved.
    if (
      visibleTo !== undefined &&
      choice !== undefined &&
      !(await setVisible(
        at,
        [taskId],
        visibleToSetting(choice.level, choice.project),
        visibleTo.current,
      ))
    ) {
      return false;
    }
    const changed = edited === null ? {} : changedSettingValues(edited.from, edited.text);
    if (Object.keys(changed).length === 0) return true;
    const fail = (result: AtomCommandResult<unknown, unknown>) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setError(
          `The task saved; its settings did not: ${String(squashAtomCommandFailure(result))}`,
        );
      }
      return false;
    };
    const fresh = await read({ environmentId: at, input: { taskId } });
    if (fresh._tag === "Failure") return fail(fresh);
    const applied = applySettingEdits(fresh.value.text, edited?.from ?? "", changed);
    if (!applied.ok) {
      setError(`The task saved; its settings did not: ${applied.error}`);
      return false;
    }
    const result = await put({ environmentId: at, input: { taskId, text: applied.text } });
    if (result._tag === "Failure") return fail(result);
    return true;
  };
  const hasSettings =
    text !== null &&
    settings !== null &&
    !(settings.kind === "settings" && settings.rows.length === 0);
  const visibleField =
    visibleTo === undefined || task === null ? null : (
      <div className="mt-3 space-y-1">
        <Label>Visible to</Label>
        <VisibleToSelect
          current={visibleTo.current}
          picked={picked}
          listed={visibleTo.listed}
          onPick={setPicked}
        />
        <p className="text-muted-foreground text-xs">{visibleNote(visibleTo, picked)}</p>
      </div>
    );
  const settingsField: ScheduledTaskSettingsField | undefined =
    !hasSettings && visibleField === null
      ? undefined
      : {
          valid: !hasSettings || settingsProblem(text, drafts) === null,
          save,
          content: (
            <>
              {visibleField}
              {hasSettings ? (
                <AutomationSettingRows
                  text={text}
                  drafts={drafts}
                  onChange={(next, nextDrafts) => {
                    setEdited((current) => ({ from: current?.from ?? text, text: next }));
                    setDrafts(nextDrafts);
                    setError(null);
                  }}
                />
              ) : null}
              {error !== null ? <p className="mt-2 text-destructive text-sm">{error}</p> : null}
            </>
          ),
        };
  const summary =
    settingsField === undefined ? props.summary : { ...props.summary, settings: settingsField };
  return <ScheduledTaskEditorDialog {...dialog} summary={summary} />;
}

/** The line under the editor's Visible to: what the picked choice means for who reads the job. */
function visibleNote(
  visibleTo: {
    readonly current: Pick<AutomationSummary, "team" | "share">;
    readonly listed: ReadonlyArray<string>;
  },
  picked: string | null,
): string {
  const now = visibleToOf(visibleTo.current);
  const choice =
    picked === null
      ? undefined
      : visibleToChoices(visibleTo.listed, visibleTo.current).find((entry) => entry.key === picked);
  const team = choice === undefined ? now.team : choice.project;
  if ((choice?.level ?? now.level) === "machine" || team === null) {
    return now.team === null ? "Stays on this machine." : TAKE_BACK_WARNING;
  }
  return `People in zm project ${team} can read what you pick here.`;
}
