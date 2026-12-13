// Automation templates (zm-eakh.16.40; community automations, zm-eakh.16.39): a whole scheduled
// job any project can apply. Applying one writes a plain automation file whose prompt starts with
// the template's Settings, the per-project values, so editing a project's copy means editing those
// lines. Nothing here names a host or a person (docs/zm/automations.md § Templates).

interface TemplateSetting {
  readonly name: string;
  /** The suggested default, written into a new file. */
  readonly value: string;
}

/**
 * repo: one codebase. project: a zm project's beads and mail across its repos, so the file names
 * `scope`. workspace: one person's machines, digest or agents, applied on the automations home.
 * Every level runs in a fresh worktree, so no run works in someone's live checkout.
 */
type TemplateLevel = "repo" | "project" | "workspace";

interface AutomationTemplate {
  readonly id: string;
  /** Bumped when the steps change, so `template: <id>@<version>` shows a copy is behind. */
  readonly version: number;
  readonly level: TemplateLevel;
  /** Menu text. */
  readonly label: string;
  readonly description: string;
  /** Frontmatter lines after `description`, before `scope`/`project`, in the server's write order. */
  readonly frontmatter: ReadonlyArray<string>;
  readonly settings: ReadonlyArray<TemplateSetting>;
  /** The prompt after the Settings; it names settings by name. */
  readonly prompt: string;
}

/** Where a run fetches the report from; a project that vendors the script points this at its copy. */
const REPORT_SOURCE =
  "sengirunners/mezze-app/contents/packages/zm-client/src/testPruneReport.ts?ref=main";

const REVIEW =
  "file a child bead of the prune bead titled `Adversarial review: <PR title>` asking another agent to prove each deleted file guarded nothing the doctrine protects, and leave it open";

const FETCH_REPORT = [
  '   `gh api -H "Accept: application/vnd.github.raw" "repos/<Report source>" > "${TMPDIR:-/tmp}/testPruneReport.ts"`',
  "   An Upstream of `<url> <branch>`: first `git fetch --no-tags <url> +<branch>:refs/remotes/upstream/<branch>`, and pass `--upstream upstream/<branch>`.",
].join("\n");

const TEST_PRUNE: AutomationTemplate = {
  id: "test-prune",
  version: 1,
  level: "repo",
  label: "Weekly test prune",
  description:
    "Weekly test prune: judges this repo's unjudged test files against its test doctrine and opens one deletions-only draft PR for an adversarial review. It never merges.",
  frontmatter: [
    "labels: [tests]",
    "family: test-prune",
    "on: weekly on monday at 13:00 UTC",
    "engine: {id: claudeAgent, model: claude-opus-5-5}",
    "done: [This week's prune was skipped or closed with nothing to prune or has one deletions-only draft PR with its adversarial review requested]",
    "timeout-minutes: 120",
    "safe-outputs: {bead-write: 20, zm-ask: 1, pr-merge: 0, pr-close: 0}",
  ],
  settings: [
    { name: "Doctrine", value: "AGENTS.md, its rules on which tests to write and keep" },
    { name: "Test files", value: "the report's default pattern" },
    { name: "Kept list", value: "test-prune-kept.json" },
    { name: "Upstream", value: "none" },
    { name: "Grace days", value: "28" },
    {
      name: "Checks",
      value: "the repo's own fast checks for changed files (format, lint, typecheck)",
    },
    { name: "Review", value: REVIEW },
    { name: "Caps", value: "150 deleted files, 5 CI beads" },
    { name: "Report source", value: REPORT_SOURCE },
  ],
  prompt: [
    "You are this week's test prune, a fresh session the weekly schedule started. Keep only the tests the doctrine says are worth having and keep CI fast; delete the rest in one deletions-only draft pull request. Never merge it.",
    "",
    "## Steps",
    "",
    '1. One prune at a time: `bd list --status open --label test-prune`. An open one: end with one line, "skipped: <bead> is still open". Else `bd create --type task --labels test-prune --title "Test prune <today>"`, claim it, and work on a branch `chore/<bead>-test-prune` from the default branch.',
    "2. Read the Doctrine. If it is missing, or says nothing about which tests to keep, comment on the bead that this repo needs a test doctrine first, and end `DONE: no (no test doctrine)`.",
    "3. The report (read-only; run it from this full clone, it reads each file's age from git):",
    FETCH_REPORT,
    "   `node \"${TMPDIR:-/tmp}/testPruneReport.ts\" --kept '<Kept list>' --grace <Grace days> --ci` plus `--tests '<regex>'` when Test files is a regex, and `--upstream <ref>` when Upstream is set.",
    '   Each test file is `kept` (the Kept list names it), `upstream` (it exists upstream, so a fork leaves it alone), `grace` (added under Grace days ago) or `unjudged`. Comment its counts on the bead. Nothing unjudged and no kept entries whose file is gone: close the bead with "nothing to prune".',
    "4. Judge only the unjudged files. Read each one's header, test names and a few assertions. KEEP it only if it tests what the Doctrine says deserves a test; a file that mixes such a case with others is kept whole; unsure, keep it and say why. Everything else goes, first what the Doctrine names as not worth a test. A test the report's CI section shows flaking (reruns or red runs on the default branch) is a delete unless it guards something the Doctrine protects; then it gets a bead to make it deterministic instead.",
    '5. Write each KEEP into the Kept list\'s `files` object as `"<path>": "<why, under 15 words>"`, sorted (create the file as `{"files": {}}` if it is missing). `git rm` each DELETE. Remove kept entries whose file is gone.',
    "6. Clean up: delete a helper or fixture only deleted tests used. A deleted file a workflow, script or package manifest names by path (`git grep -F <basename> -- .github scripts '*.json'`): restore it and KEEP it. A doc that cites a deleted test by path: append ` (deleted by the test prune)` after the path.",
    "7. Run the Checks. A surviving file that imported a deleted one turns them red: restore the deleted file and KEEP it. Never run the whole test suite here; CI is the proof.",
    "8. Commit, push, and open ONE draft PR titled `test: prune <n> test files (<bead>)`. Body: counts (deleted, kept, entries removed) and a table of each deleted file with one reason.",
    "9. Review: <Review>. Never merge, approve or mark ready your own PR.",
    "10. CI: a workflow in the report's top five by minutes that never went red in the window and is not a deploy, release, backup or required check gets one bead under the prune bead, naming its minutes. Do not edit workflows here.",
    '11. Comment on the bead: the PR link, the counts, the beads you filed, and "adversarial review owed: PR #<n>". Leave it open; whoever merges the PR closes it.',
    "",
    "## Hard limits",
    "",
    "- Deletions only, plus the Kept list and step 6. Never edit a test's body, add a test, or change code, workflows or migrations.",
    "- Never delete a file the Kept list names or one that exists upstream. Leave a file another open PR changes (`gh pr list --state open --json files`) for next week.",
    "- At a Cap, stop and list the rest in the PR body. Never touch production.",
  ].join("\n"),
};

const CI_TRIM: AutomationTemplate = {
  id: "ci-trim",
  version: 1,
  level: "repo",
  label: "Nightly CI trim",
  description:
    "Nightly CI trim, the test prune's optional partner: moves pull-request jobs that cost minutes and never caught anything off the PR path, in one draft PR for an adversarial review. It never merges.",
  frontmatter: [
    "labels: [tests]",
    "family: test-prune",
    "on: daily at 14:00 UTC",
    "engine: {id: claudeAgent, model: claude-opus-5-5}",
    "done: [Tonight's trim found no candidate or was skipped or has one draft PR with its adversarial review requested]",
    "timeout-minutes: 90",
    "safe-outputs: {bead-write: 10, zm-ask: 1, pr-merge: 0, pr-close: 0}",
  ],
  settings: [
    { name: "Protected jobs", value: "none beyond deploys, releases, backups and required checks" },
    { name: "Follower jobs", value: "none" },
    { name: "Demote above", value: "5 runner-minutes per PR" },
    {
      name: "Nightly workflow",
      value: "a workflow on a nightly schedule; create one if none exists",
    },
    {
      name: "Review",
      value: REVIEW.replace(
        "each deleted file guarded nothing the doctrine protects",
        "no merge-gating check lost its verdict and each demoted job still runs nightly",
      ),
    },
    { name: "Caps", value: "3 jobs a night" },
    { name: "Report source", value: REPORT_SOURCE },
  ],
  prompt: [
    "You are tonight's CI trim, a fresh session the nightly schedule started. Bias towards speed: a pull-request job that costs minutes and never caught anything moves off the PR path. The numbers in the PR body are the case; no one is asked first.",
    "",
    "## Steps",
    "",
    "1. The report (read-only, Actions API):",
    FETCH_REPORT.split("\n")[0],
    "   `node \"${TMPDIR:-/tmp}/testPruneReport.ts\" --ci-jobs --days 14 --demote-min <Demote above, the number>` plus one `--protect '<regex>'` per Protected job (regexes match `<workflow file>:<job name>`) and `--follower '<regex>'` for Follower jobs.",
    '2. No row says `demote`: end with one line, "nothing to trim". `bd list --status open --label ci-trim` finds an open trim bead: end with "skipped: <bead> is still open". Else `bd create --type task --labels ci-trim --title "CI trim <today>"`, claim it, and work on a branch `chore/<bead>-ci-trim` from the default branch.',
    "3. For each candidate, cost first, up to the Cap: read the job today. Skip it if it no longer runs on `pull_request` or is gone. Take the cheapest rung that removes its PR cost: (a) move it to the Nightly workflow with its inputs, (b) report-only (`continue-on-error`, out of any `needs` that gates a merge), (c) delete. Before removing a job from a gate's `needs`, read how the gate folds its results, and keep every other job's verdict reaching it.",
    "4. Check every `needs:` and `needs.<job>.outputs.*` still resolves (`actionlint` if installed). Commit, push, and open ONE draft PR titled `ci: trim <jobs> off the PR path (<bead>)`, body a table per demoted job (runner, queue and per-PR minutes, p50/p95, only-red catches, main reds, the rung) and the skipped candidates with why.",
    '5. Review: <Review>. Never merge, approve or mark ready your own PR. Comment on the bead (PR link, the table, "adversarial review owed: PR #<n>") and leave it open.',
    "",
    "## Hard limits",
    "",
    "- Never demote or weaken a Protected job, a required check, a deploy, release or backup, or a secret scan that must run on every push.",
    "- Only `.github/workflows/` and docs that name a demoted job. A job another open PR edits waits a night. Never touch production.",
  ].join("\n"),
};

export const AUTOMATION_TEMPLATES: ReadonlyArray<AutomationTemplate> = [TEST_PRUNE, CI_TRIM];

/**
 * A new automation file from the template, with `values` replacing settings' defaults by name. A
 * project-level template with no `scope` writes a placeholder the server refuses until it is filled.
 */
export const templateFile = (
  template: AutomationTemplate,
  target: { readonly projectId: string; readonly scope?: string | undefined },
  values: Readonly<Record<string, string>> = {},
): string => {
  const unknown = Object.keys(values).filter(
    (name) => !template.settings.some((setting) => setting.name === name),
  );
  if (unknown.length > 0) throw new Error(`${template.id} has no setting ${unknown.join(", ")}`);
  return [
    "---",
    `name: ${template.id}`,
    `description: ${JSON.stringify(template.description)}`,
    ...template.frontmatter,
    ...(template.level === "project" ? [`scope: ${target.scope ?? "<zm project slug>"}`] : []),
    `project: ${target.projectId}`,
    "workspace: {type: worktree, baseRef: main, startFromOrigin: true}",
    "runtime-mode: full-access",
    `template: ${template.id}@${template.version}`,
    "---",
    "",
    "## Settings",
    "",
    ...template.settings.map(
      (setting) => `- ${setting.name}: ${values[setting.name] ?? setting.value}`,
    ),
    "",
    template.prompt,
    "",
  ].join("\n");
};
