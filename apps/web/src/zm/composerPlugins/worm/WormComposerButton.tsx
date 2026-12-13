import { Worm } from "lucide-react";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Kbd } from "~/components/ui/kbd";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { resolveSpeechVocabulary } from "@t3tools/shared/speech";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useClientSettings } from "~/hooks/useSettings";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import { bindAudioGrant } from "~/speech/voiceConsent";

import { Elapsed } from "../../walk/WalkButton";
import { pluginBridge } from "../bridge";
import type { ComposerPlugin, ComposerPluginProps } from "../types";
import {
  WORM_PLUGIN_ID,
  type WormMode,
  type WormRun,
  cancelWormRun,
  deliverWormRun,
  startWormRun,
  stopWormRun,
  useWormRun,
} from "./wormRuns";

const WormPrefs = Schema.Struct({
  url: Schema.String,
  transcript: Schema.Boolean,
  screenshots: Schema.Boolean,
  video: Schema.Boolean,
  // Added later: prefs saved before it read as on.
  suggest: Schema.optionalKey(Schema.Boolean),
});
const DEFAULT_PREFS: typeof WormPrefs.Type = {
  url: "",
  transcript: true,
  screenshots: true,
  video: false,
};

let installed: Promise<boolean> | null = null;
const isInstalled = () => {
  installed ??= (pluginBridge?.status(WORM_PLUGIN_ID) ?? Promise.resolve({ ready: false })).then(
    (status) => status.ready,
    () => false,
  );
  return installed;
};

function useInstalled() {
  const [ready, setReady] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the desktop host once whether Worm is installed on this computer
  useEffect(() => {
    let live = true;
    void isInstalled().then((value) => live && setReady(value));
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

function WormControl(props: ComposerPluginProps) {
  const { targetKey, deliver } = props;
  const run = useWormRun(targetKey);
  const ready = useInstalled();
  const [open, setOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a run that finished while its thread was away lands when that thread's composer is showing
  useEffect(() => {
    if (run?.phase === "ready") void deliverWormRun(targetKey, run, deliver);
  }, [run, targetKey, deliver]);

  if (!ready && run === null) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant={run?.phase === "recording" ? "secondary" : "ghost"}
            size={run === null ? "icon-sm" : "compact"}
            aria-label={run === null ? "Record with Worm" : "Worm recording"}
            title={run === null ? "Record a worm or a diatribe into this message" : undefined}
            onPointerDown={(event) => event.preventDefault()}
          />
        }
      >
        <TriggerContent run={run} />
      </PopoverTrigger>
      <PopoverPopup width="md" align="start" side="top">
        {run === null ? (
          <StartPanel {...props} onStarted={() => setOpen(false)} />
        ) : (
          <RunPanel run={run} targetKey={targetKey} onDone={() => setOpen(false)} />
        )}
      </PopoverPopup>
    </Popover>
  );
}

function TriggerContent(props: { run: WormRun | null }) {
  const { run } = props;
  if (run === null) return <Worm />;
  if (run.phase === "recording") {
    return (
      <>
        <span className="size-1.5 rounded-full bg-destructive" />
        <Elapsed since={run.startedAt} />
      </>
    );
  }
  return (
    <>
      <Spinner />
      {run.phase === "starting" ? "Starting" : "Saving"}
    </>
  );
}

function StartPanel(props: ComposerPluginProps & { onStarted: () => void }) {
  const [prefs, setPrefs] = useLocalStorage("z3:worm-composer", DEFAULT_PREFS, WormPrefs);
  const voice = useVoiceTranscriptionDestination();
  const settings = useClientSettings();
  const suggest = prefs.suggest !== false;
  const start = (mode: WormMode) => {
    props.onStarted();
    const url = prefs.url.trim();
    const live =
      suggest && props.threadRef && voice.prepared && voice.grantId
        ? {
            threadRef: props.threadRef,
            prepared: voice.prepared,
            canSend: bindAudioGrant(voice.grantId),
            options: {
              speechLanguage: settings.speechLanguage,
              speechTranslateToEnglish: false,
              speechCustomWords: resolveSpeechVocabulary({
                personal: settings.speechCustomWords,
                project: [],
              }).speechCustomWords,
              speechRemoveFillerWords: settings.speechRemoveFillerWords,
              speechSilenceFiltering: settings.speechSilenceFiltering,
            },
          }
        : null;
    void startWormRun(
      props.targetKey,
      {
        mode,
        topic: mode === "worm" ? props.topic.trim() || "Mezze session" : "Diatribe",
        url: mode === "worm" && url ? url : null,
        include: {
          transcript: prefs.transcript,
          screenshots: prefs.screenshots,
          video: prefs.video,
        },
        maxBytes: props.maxFileBytes,
      },
      live,
    );
  };
  const toggle = (key: "transcript" | "screenshots" | "video", label: string) => (
    <label className="flex items-center gap-1.5 text-xs">
      <Checkbox
        checked={prefs[key]}
        onCheckedChange={(checked) => setPrefs((current) => ({ ...current, [key]: checked }))}
      />
      {label}
    </label>
  );
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-col gap-2">
        <p className="text-muted-foreground">
          <span className="font-medium text-foreground">Worm</span>: your voice with Worm's Chrome
          window, its clicks, console and failed requests.
        </p>
        <Input
          value={prefs.url}
          placeholder="Start page (Worm's default when empty)"
          onChange={(event) => {
            const url = event.target.value;
            setPrefs((current) => ({ ...current, url }));
          }}
        />
        <Button size="sm" onClick={() => start("worm")}>
          Start a worm
        </Button>
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-muted-foreground">
          <span className="font-medium text-foreground">Diatribe</span>: only your voice. No window
          or console.
        </p>
        <Button size="sm" variant="outline" onClick={() => start("diatribe")}>
          Start a diatribe
        </Button>
      </div>
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-muted-foreground">
          When it stops, these are added to this message; nothing sends until you do.
        </p>
        <div className="flex flex-wrap gap-3">
          {toggle("transcript", "Transcript")}
          {toggle("screenshots", "Screenshots")}
          {toggle("video", "Video")}
        </div>
      </div>
      {props.threadRef === null ? null : voice.prepared ? (
        <label className="flex items-center gap-1.5 text-xs">
          <Checkbox
            checked={suggest}
            onCheckedChange={(checked) => setPrefs((current) => ({ ...current, suggest: checked }))}
          />
          Suggest work to start as I talk
        </label>
      ) : (
        <p className="text-xs text-muted-foreground">
          Turn on voice input in Settings → Voice to get work suggestions as you talk.
        </p>
      )}
    </div>
  );
}

function RunPanel(props: { run: WormRun; targetKey: string; onDone: () => void }) {
  const { run, targetKey } = props;
  const what = run.mode === "worm" ? "Worm" : "Diatribe";
  return (
    <div className="flex flex-col gap-3 text-sm">
      {run.phase === "recording" ? (
        <>
          <p className="text-muted-foreground">
            {run.mode === "worm"
              ? "Recording Worm's Chrome window and your voice."
              : "Recording your voice."}
          </p>
          {run.mode === "worm" ? (
            <p className="text-xs text-muted-foreground">
              New chapter <Kbd>⌥⇧N</Kbd> · marker <Kbd>⌥⇧M</Kbd>, from any app.
            </p>
          ) : null}
        </>
      ) : (
        <p className="text-muted-foreground">
          {run.phase === "processing" ? run.step : run.phase === "ready" ? "Adding" : "Starting"}…
        </p>
      )}
      <div className="flex gap-2">
        {run.phase === "recording" ? (
          <Button
            size="sm"
            onClick={() => {
              props.onDone();
              void stopWormRun(targetKey);
            }}
          >
            Stop and add
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost-destructive"
          onClick={() => {
            props.onDone();
            cancelWormRun(targetKey);
          }}
        >
          Cancel {what.toLowerCase()}
        </Button>
      </div>
    </div>
  );
}

export const wormComposerPlugin: ComposerPlugin = {
  id: WORM_PLUGIN_ID,
  Control: WormControl,
};
