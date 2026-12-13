import { describe, expect, it } from "@effect/vitest";

import { doorPlan, type ZmDoorWant } from "./door.ts";

const ORIGIN = "http://127.0.0.1:3783";
const hook = (task: string, token = "tok") => `/api/hooks/${task}/${token}`;
const want = (taskId: string, overrides: Partial<ZmDoorWant> = {}): ZmDoorWant => ({
  taskId,
  title: `Task ${taskId}`,
  webhookPath: hook(taskId),
  ...overrides,
});
const entry = (task: string, target = `${ORIGIN}${hook(task)}`, label = `Task ${task}`) => ({
  task,
  target,
  label,
});

describe("doorPlan", () => {
  it.each([
    {
      name: "puts a new webhook task",
      tasks: [want("a")],
      door: [],
      puts: [{ task: "a", target: `${ORIGIN}${hook("a")}`, label: "Task a" }],
      rotates: [],
      removes: [],
    },
    {
      name: "leaves a task the door already reaches",
      tasks: [want("a")],
      door: [entry("a")],
      puts: [],
      rotates: [],
      removes: [],
    },
    {
      name: "names a Mezze task id the way zm accepts, and leaves its entry once made",
      tasks: [want("scheduled-task:a")],
      door: [
        entry("scheduled-task.a", `${ORIGIN}${hook("scheduled-task:a")}`, "Task scheduled-task:a"),
      ],
      puts: [],
      rotates: [],
      removes: [],
    },
    {
      name: "puts again and rotates the public URL after Mezze rotates the task's token",
      tasks: [want("a", { webhookPath: hook("a", "new") })],
      door: [entry("a")],
      puts: [{ task: "a", target: `${ORIGIN}${hook("a", "new")}`, label: "Task a" }],
      rotates: ["a"],
      removes: [],
    },
    {
      name: "puts again without rotating when only the server's port moved",
      tasks: [want("a")],
      door: [entry("a", `http://127.0.0.1:3773${hook("a")}`)],
      puts: [{ task: "a", target: `${ORIGIN}${hook("a")}`, label: "Task a" }],
      rotates: [],
      removes: [],
    },
    {
      name: "puts again after a rename",
      tasks: [want("a", { title: "Renamed" })],
      door: [entry("a")],
      puts: [{ task: "a", target: `${ORIGIN}${hook("a")}`, label: "Renamed" }],
      rotates: [],
      removes: [],
    },
    {
      name: "removes a deleted task",
      tasks: [],
      door: [entry("a")],
      puts: [],
      rotates: [],
      removes: ["a"],
    },
    {
      name: "removes a task that is no longer a webhook",
      tasks: [want("a", { webhookPath: null })],
      door: [entry("a")],
      puts: [],
      rotates: [],
      removes: ["a"],
    },
    {
      name: "the installed app removes a stale entry left on an old port",
      tasks: [],
      door: [entry("a", `http://127.0.0.1:3773${hook("a")}`)],
      puts: [],
      rotates: [],
      removes: ["a"],
    },
    {
      name: "never removes an entry that is not a loopback hook",
      tasks: [],
      door: [entry("a", `https://example.com${hook("a")}`)],
      puts: [],
      rotates: [],
      removes: [],
    },
    {
      name: "an opted-in dev server never removes an entry aimed at another Mezze server",
      owns: "origin" as const,
      tasks: [],
      door: [entry("a", `http://127.0.0.1:41234${hook("a")}`)],
      puts: [],
      rotates: [],
      removes: [],
    },
  ])("$name", ({ owns = "loopback" as const, tasks, door, puts, rotates, removes }) => {
    expect(doorPlan(tasks, door, ORIGIN, owns)).toEqual({ puts, rotates, removes });
  });
});
