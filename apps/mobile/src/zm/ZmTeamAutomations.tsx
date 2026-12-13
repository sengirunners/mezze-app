import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { plainDateTime } from "@t3tools/zm-client/automationList";
import { projectClaimLines } from "@t3tools/zm-client/automationClaims";
import {
  buildTeamList,
  TEAM_DESK_ROWS,
  type TeamDesk,
  TEAM_EMPTY_TEXT,
  teamDeskOpen,
  teamDeskProjects,
  teamDeskRollup,
  teamNotes,
  teamRunLine,
} from "@t3tools/zm-client/teamAutomations";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { AppText as Text } from "../components/ui/AppText";
import { cn } from "../lib/cn";
import { useEnvironmentQuery } from "../state/query";
import { zmAutomationRecords, zmAutomationTeam, zmAutomations } from "./state";

/**
 * Every job in zm across the team's machines, by desk (the desktop's Team section). Mounted only
 * while its section is open: it reads every project zm lists.
 */
export function ZmTeamAutomations(props: { readonly environmentId: EnvironmentId }) {
  const target = { environmentId: props.environmentId, input: {} };
  const team = useEnvironmentQuery(zmAutomationTeam(target));
  const local = useEnvironmentQuery(zmAutomations(target));
  const records = useEnvironmentQuery(zmAutomationRecords(target));
  // Desks a person tapped: each flips from its default, folded when large.
  const [tappedDesks, setTappedDesks] = useState<ReadonlySet<string>>(new Set());
  if (team.data === null) {
    return (
      <View className="px-4 py-3">
        {team.error ? (
          <Text textRole="footnote" className="text-foreground-muted">
            Couldn't read the team's jobs from zm.
          </Text>
        ) : (
          <AppActivityIndicator />
        )}
      </View>
    );
  }
  const desks = new Map(local.data?.automations.map((entry) => [entry.taskId, entry.desk]));
  const groups = buildTeamList(team.data, (taskId) => desks.get(taskId));
  const notes = teamNotes(team.data);
  const claims = records.data ? projectClaimLines(records.data) : [];
  if (groups.length === 0 && notes.length === 0 && claims.length === 0) {
    return (
      <View className="px-4 py-3">
        <Text textRole="footnote" className="text-foreground-muted">
          {TEAM_EMPTY_TEXT}
        </Text>
      </View>
    );
  }
  const toggle = (key: string) =>
    setTappedDesks((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <>
      {claims.map((claim) => (
        <Text
          key={claim.project}
          textRole="footnote"
          className={cn(
            "px-4 py-2",
            claim.tone === "warning" ? "text-warning-foreground" : "text-foreground-muted",
          )}
        >
          {`${claim.project}: ${claim.text}`}
        </Text>
      ))}
      {groups.map((desk, index) => (
        <DeskRows
          key={desk.key}
          desk={desk}
          environmentId={props.environmentId}
          first={index === 0}
          open={teamDeskOpen(desk, tappedDesks)}
          onToggle={() => toggle(desk.key)}
        />
      ))}
      {notes.map((note) => (
        <Text key={note} textRole="footnote" className="px-4 py-2 text-foreground-muted">
          {note}
        </Text>
      ))}
    </>
  );
}

function DeskRows(props: {
  readonly desk: TeamDesk;
  readonly environmentId: EnvironmentId;
  readonly first: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  const { desk } = props;
  const navigation = useNavigation();
  const projects = teamDeskProjects(desk);
  const hidden = desk.rows.length - TEAM_DESK_ROWS;
  return (
    <View className={cn(!props.first && "border-t border-border-subtle")}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: props.open }}
        onPress={props.onToggle}
        className="gap-0.5 px-4 py-3 active:opacity-70"
      >
        <Text textRole="body" className="font-medium text-foreground">
          {desk.title}
        </Text>
        <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
          {teamDeskRollup(desk)}
        </Text>
      </Pressable>
      {props.open
        ? projects.map((project) => (
            <Pressable
              key={project}
              accessibilityRole="link"
              onPress={() =>
                navigation.navigate("ZmDesk", {
                  environmentId: props.environmentId,
                  project,
                  slug: desk.key,
                })
              }
              className="px-4 py-2 active:opacity-70"
            >
              <Text textRole="footnote" className="text-foreground underline">
                {projects.length === 1 ? "Open desk page" : `Open desk page in ${project}`}
              </Text>
            </Pressable>
          ))
        : null}
      {props.open
        ? desk.rows.slice(0, TEAM_DESK_ROWS).map((row) => {
            const job = row.automation;
            const run = teamRunLine(job);
            const at = run.at === null ? null : plainDateTime(run.at);
            const next = run.next === null ? null : plainDateTime(run.next);
            return (
              <View key={job.id} className="gap-0.5 px-4 py-2">
                <Text textRole="body" numberOfLines={1} className="text-foreground">
                  {job.name}
                </Text>
                <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
                  {`${row.onThisHome ? `${job.home} (this machine)` : job.home}${
                    job.owner === null ? "" : ` · ${job.owner}`
                  } · ${job.project}`}
                </Text>
                <Text
                  textRole="footnote"
                  numberOfLines={2}
                  className={
                    run.tone === "warning" ? "text-warning-foreground" : "text-foreground-muted"
                  }
                >
                  {`${run.text}${at === null ? "" : ` ${at}`}${next === null ? "" : ` · next ${next}`}${
                    row.alsoOn.length === 0 ? "" : ` · Also on ${row.alsoOn.join(", ")}`
                  }`}
                </Text>
              </View>
            );
          })
        : null}
      {props.open && hidden > 0 ? (
        <Text textRole="footnote" className="px-4 pb-3 text-foreground-muted">
          {`and ${hidden} more`}
        </Text>
      ) : null}
    </View>
  );
}
