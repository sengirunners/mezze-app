import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { type ActionBar, ZmDecisionCard } from "./ZmDecisionCard";
import { ZmSecretForm } from "./ZmSecretForm";

const choices = [
  { key: "a", label: "Restart it" },
  { key: "b", label: "Leave it" },
];
const action = { kind: "run", on: "a", machine: "box-one" };

const card = (bar: ActionBar, onRun = vi.fn(), onChoose = vi.fn()) => (
  <ZmDecisionCard
    choices={choices}
    action={action}
    actionText="If you choose A, zm runs `restart runner` on box-one."
    actionBar={bar}
    onRun={onRun}
    onChoose={onChoose}
  />
);

it("runs the action with one click, and its choice has no second button", async () => {
  const onRun = vi.fn();
  const onChoose = vi.fn();
  await using _screen = await render(
    card(
      { kind: "run", on: "a", label: "Restart it", machine: "box-one", confirm: undefined },
      onRun,
      onChoose,
    ),
    { router: false }, // A plain card; no route reads it.
  );
  await expect.element(page.getByText("Runs on box-one")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Decide 1: Restart it" }))
    .not.toBeInTheDocument();
  await userEvent.click(page.getByRole("button", { name: "Approve: Restart it" }));
  expect(onRun).toHaveBeenCalledWith("a", undefined);
  await userEvent.click(page.getByRole("button", { name: "Decide 2: Leave it" }));
  expect(onChoose).toHaveBeenCalledWith("b");
});

it("waits for the exact word on a risk card", async () => {
  const onRun = vi.fn();
  await using _screen = await render(
    card(
      {
        kind: "run",
        on: "a",
        label: "Restart it",
        machine: "box-one",
        confirm: { word: "box-one", risk: "irreversible" },
      },
      onRun,
    ),
    { router: false }, // A plain card; no route reads it.
  );
  const run = page.getByRole("button", { name: "Approve: Restart it" });
  await expect.element(run).toBeDisabled();
  await userEvent.type(page.getByRole("textbox", { name: "Type box-one to approve" }), "box-on");
  await expect.element(run).toBeDisabled();
  await userEvent.type(page.getByRole("textbox", { name: "Type box-one to approve" }), "e");
  await userEvent.click(run);
  expect(onRun).toHaveBeenCalledWith("a", "box-one");
});

it("leaves a card on another person's machine to them, with no run button", async () => {
  await using _screen = await render(
    <ZmDecisionCard
      choices={choices}
      action={action}
      actionText="If you choose A, zm runs `restart runner` on box-one."
      actionBar={{ kind: "theirs", person: "Robin", machine: "box-one" }}
    />,
    { router: false }, // A plain card; no route reads it.
  );
  await expect.element(page.getByText(/needs Robin's answer/)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Approve: Restart it" }))
    .not.toBeInTheDocument();
});

// zm accepts up to 600 words on a card and 2,000 bytes per text field; this one is at that size.
const run = (name: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${name}${index + 1}`).join(" ");
const fullChoices = ["a", "b", "c", "d"].map((key) => ({
  key,
  label: `Option ${key}`,
  effect: `${run(`ef${key}x`, 20)}.`,
  pros: run(`pr${key}x`, 10),
  cons: run(`cn${key}x`, 10),
}));
const maxCard = (bar?: ActionBar) => (
  <ZmDecisionCard
    question={run("qsx", 25)}
    context={run("cxx", 150)}
    background={run("bgx", 100)}
    searched={run("srx", 60)}
    choices={fullChoices}
    recommend="a"
    recommendWhy={run("wyx", 40)}
    afterPress={run("afx", 30)}
    action={action}
    actionText={`If you choose A, zm runs \`${run("cmx", 40)}\` on box-one.`}
    verify={{ command: run("ckx", 12) }}
    actionBar={bar}
    onRun={vi.fn()}
    onChoose={vi.fn()}
  />
);
const riskBar: ActionBar = {
  kind: "run",
  on: "a",
  label: "Restart it",
  machine: "box-one",
  confirm: { word: "box-one", risk: "irreversible" },
};
const text = (token: string) => page.getByText(token, { exact: false });

it("shows a card at zm's maximum size whole once More is opened", async () => {
  await using _screen = await render(maxCard(), { router: false }); // A plain card; no route reads it.
  await expect.element(text("cxx150")).not.toBeVisible();
  await userEvent.click(page.getByText("More", { exact: true }));
  for (const last of [
    "qsx25",
    "cxx150",
    "bgx100",
    "srx60",
    "wyx40",
    "afx30",
    "efdx20",
    "prdx10",
    "cndx10",
  ]) {
    await expect.element(text(last)).toBeVisible();
  }
});

// More holds a copy of every cut part, so the first match is the one on the card face.
const face = (token: string) => text(token).first();

it("expands each cut part where it is on Show all, and collapses it on a second click", async () => {
  await using _screen = await render(maxCard(), { router: false }); // A plain card; no route reads it.
  const toggles = page.getByRole("button", { name: /^Show (all|less)/ });
  // question, context, option A..D, why, after-you-press: each cut part has its own toggle.
  await expect.element(toggles).toHaveLength(8);
  for (const [index, last] of ["qsx25", "cxx150"].entries()) {
    const toggle = toggles.nth(index);
    await expect.element(face(last)).not.toBeVisible();
    await userEvent.click(toggle);
    await expect.element(face(last)).toBeVisible();
    expect(toggle.element().getAttribute("aria-expanded")).toBe("true");
    // In place: More stays folded, so its copy of the part is not what shows it.
    await expect.element(text("bgx100")).not.toBeVisible();
    await userEvent.click(toggle);
    await expect.element(face(last)).not.toBeVisible();
    expect(toggle.element().getAttribute("aria-expanded")).toBe("false");
  }
});

it("expands a cut option line in place without nesting a button in the option's button", async () => {
  await using _screen = await render(maxCard(), { router: false }); // A plain card; no route reads it.
  const row = page.getByRole("button", { name: "Decide 1: Option a" });
  expect(row.element().textContent).not.toContain("efax20");
  const toggle = page.getByRole("button", { name: "Show all", exact: true }).nth(2);
  await userEvent.click(toggle);
  await vi.waitFor(() => expect(row.element().textContent).toContain("efax20"));
  expect(toggle.element().closest("button[aria-label^='Decide']")).toBeNull();
});

it("keeps an irreversible card whole and its confirm waiting while any of it is folded", async () => {
  await using _screen = await render(maxCard(riskBar), { router: false }); // A plain card; no route reads it.
  await expect.element(text("cxx150")).toBeVisible();
  await expect.element(text("cmx40")).toBeVisible();
  await expect.element(text("ckx12")).toBeVisible();
  const approve = page.getByRole("button", { name: "Approve: Restart it" });
  await userEvent.type(page.getByRole("textbox", { name: "Type box-one to approve" }), "box-one");
  await expect.element(approve).toBeEnabled();
  await userEvent.click(page.getByText("Details", { exact: true }));
  await expect.element(approve).toBeDisabled();
  await userEvent.click(page.getByText("Details", { exact: true }));
  await userEvent.click(page.getByText("More", { exact: true }));
  await expect.element(approve).toBeDisabled();
  await userEvent.click(page.getByText("More", { exact: true }));
  await expect.element(approve).toBeEnabled();
});

it("opens everything when the action's confirm arrives after the card", async () => {
  await using screen = await render(maxCard(), { router: false }); // A plain card; no route reads it.
  await expect.element(text("cmx40")).not.toBeVisible();
  await screen.rerender(maxCard(riskBar));
  await expect.element(text("cmx40")).toBeVisible();
  await expect.element(text("cxx150")).toBeVisible();
});

const CANARY = "hunter2-canary-7f3a";
const FP = "M4XQ7RTB2KZJ9WCFD6PNHL3VYE";
const secretTarget = { on: "a", machine: "dev-01", label: "sudo", job: "the disk move" };
const secretBar: ActionBar = {
  kind: "run",
  on: "a",
  label: "Send it",
  machine: "dev-01",
  confirm: undefined,
};
const secretCard = (form: React.ReactNode, onRun = vi.fn()) => (
  <ZmDecisionCard
    choices={[
      { key: "a", label: "Send it" },
      { key: "b", label: "Not now" },
    ]}
    action={{ kind: "secret", on: "a", machine: "dev-01", label: "sudo" }}
    actionBar={secretBar}
    onRun={onRun}
    onChoose={vi.fn()}
    secretForm={form}
  />
);
const keyOf = (pin: string) => ({
  keys: [{ project: "sengi", machine: "dev-01", fingerprint: FP, state: "active", pin }],
});

it("sends a secret card's value from its form, and keeps it nowhere after the press", async () => {
  const onSend = vi.fn(
    async (_value: string, _key: { fingerprint: string; trustFirst: boolean }) => true,
  );
  const onRun = vi.fn();
  await using _screen = await render(
    secretCard(
      <ZmSecretForm
        target={secretTarget}
        sealer="ivos-mac"
        plainRoute={false}
        keys={keyOf("new")}
        keysError={undefined}
        onCheckAgain={vi.fn()}
        onSend={onSend}
        sending={false}
      />,
      onRun,
    ),
    { router: false }, // A plain card; no route reads it.
  );
  await expect
    .element(page.getByText(/^Goes to dev-01, kept there as sudo \(asked for the disk move/))
    .toBeVisible();
  await expect.element(page.getByText(FP)).toBeVisible();
  await expect.element(page.getByText("Runs on dev-01")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: /^Approve/ })).not.toBeInTheDocument();
  const field = page.getByLabelText(/The secret/);
  await userEvent.fill(field, CANARY);
  const sendButton = page.getByRole("button", { name: "Send to dev-01" });
  await expect.element(sendButton).toBeDisabled();
  await userEvent.click(page.getByRole("checkbox", { name: /First secret to dev-01: I compared/ }));
  await userEvent.click(sendButton);
  expect(onSend).toHaveBeenCalledWith(CANARY, { fingerprint: FP, trustFirst: true });
  expect(onRun).not.toHaveBeenCalled();
  await expect.element(field).toHaveValue("");
  expect(document.documentElement.outerHTML).not.toContain(CANARY);
  const stored = [localStorage, sessionStorage].flatMap((store) =>
    Object.keys(store).map((key) => store.getItem(key) ?? ""),
  );
  expect(stored.join("\n")).not.toContain(CANARY);
});

it("says each refusal in plain words with its next step, and offers no field to paste into", async () => {
  const cases = [
    { keys: { keys: [] }, line: /dev-01 has no key for secrets/, next: /zm secret keys publish/ },
    {
      keys: keyOf("changed"),
      line: /dev-01's key changed/,
      next: new RegExp(`zm secret trust ${FP}`),
    },
    {
      keys: { keys: [], refusal: { reason: "unavailable" as const } },
      line: /authority isn't answering/,
      next: /Try again in a few minutes/,
    },
  ];
  for (const entry of cases) {
    const onCheckAgain = vi.fn();
    await using _screen = await render(
      secretCard(
        <ZmSecretForm
          target={secretTarget}
          sealer="ivos-mac"
          plainRoute={false}
          keys={entry.keys}
          keysError={undefined}
          onCheckAgain={onCheckAgain}
          onSend={vi.fn(async () => true)}
          sending={false}
        />,
      ),
      { router: false }, // A plain card; no route reads it.
    );
    const alert = page.getByRole("alert");
    await expect.element(alert.getByText(entry.line)).toBeVisible();
    await expect.element(alert.getByText(entry.next)).toBeVisible();
    await expect.element(page.getByLabelText(/The secret/)).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Check again" }));
    expect(onCheckAgain).toHaveBeenCalledOnce();
  }
  await using _screen = await render(
    secretCard(
      <ZmSecretForm
        target={secretTarget}
        sealer="dev-02"
        plainRoute
        keys={keyOf("pinned")}
        keysError={undefined}
        onCheckAgain={vi.fn()}
        onSend={vi.fn(async () => true)}
        sending={false}
      />,
    ),
    { router: false }, // A plain card; no route reads it.
  );
  const alert = page.getByRole("alert");
  await expect
    .element(alert.getByText(/reaches dev-02 over an unencrypted connection/))
    .toBeVisible();
  await expect.element(alert.getByText(/connect to dev-02 over https/)).toBeVisible();
  await expect.element(page.getByLabelText(/The secret/)).not.toBeInTheDocument();
});
