import { describe, expect, it } from "vite-plus/test";

import { makeEvidence, pageMessage, redactBody } from "./evidence.ts";

const at = (t: number) => () => t;

describe("walk evidence", () => {
  it("drops console messages Runtime replays from before the walk", () => {
    const evidence = makeEvidence(1_000, at(5_000));
    const log = (timestamp: number, type = "error") =>
      evidence.handle("Runtime.consoleAPICalled", {
        type,
        timestamp,
        args: [
          { type: "string", value: "boom" },
          { type: "number", value: 3 },
        ],
      });
    expect(log(500)).toEqual([]);
    expect(log(2_000, "log")).toEqual([]);
    expect(log(2_000)).toEqual([{ t: 5_000, ev: "console", level: "error", text: "boom 3" }]);
    expect(log(2_000, "warning")[0]).toMatchObject({ level: "warning" });
  });

  it("logs failed reads and every write, with redacted bodies only on failure", () => {
    const evidence = makeEvidence(0, at(10));
    const send = (id: string, method: string, url: string, postData?: string) =>
      evidence.handle("Network.requestWillBeSent", {
        requestId: id,
        request: { method, url, ...(postData ? { postData } : {}) },
      });
    const respond = (id: string, status: number) =>
      evidence.handle("Network.responseReceived", {
        requestId: id,
        response: { status, mimeType: "application/json" },
      });

    send("ok", "GET", "https://app.test/rest/v1/calls");
    respond("ok", 200);
    expect(evidence.finished("ok")).toBeNull();

    send("save", "POST", "https://app.test/rest/v1/rpc/start_call", '{"password":"x","n":1}');
    respond("save", 201);
    const saved = evidence.finished("save")!;
    expect(saved.wantsBody).toBe(false);
    expect(evidence.finishedEvent(saved)).toMatchObject({ ev: "write", status: 201 });
    expect(evidence.finishedEvent(saved)).not.toHaveProperty("reqBody");

    send("bad", "PATCH", "https://app.test/rest/v1/shifts", '{"token":"t","email":"a@b.co"}');
    respond("bad", 409);
    const bad = evidence.finished("bad")!;
    expect(bad.wantsBody).toBe(true);
    expect(
      evidence.finishedEvent(bad, '{"message":"conflict for a@b.co","code":"23505","key":"k"}'),
    ).toMatchObject({
      ev: "write",
      status: 409,
      reqBody: '{"token":"[redacted]","email":"[email]"}',
      resBody: '{"message":"conflict for [email]","code":"23505","key":"[redacted]"}',
    });

    send("down", "GET", "https://app.test/api/me");
    expect(evidence.failed("down", "net::ERR_CONNECTION_REFUSED")).toMatchObject({
      ev: "http",
      status: 0,
      failure: "net::ERR_CONNECTION_REFUSED",
    });
    send("gone", "GET", "https://app.test/api/me");
    expect(evidence.failed("gone", "net::ERR_ABORTED")).toBeNull();
    send("img", "GET", "data:image/png;base64,AA");
    expect(evidence.failed("img", "x")).toBeNull();
  });

  it("follows the main frame, including in-page navigation", () => {
    const evidence = makeEvidence(0, at(1));
    expect(
      evidence.handle("Page.frameNavigated", {
        frame: { id: "sub", parentId: "m", url: "https://x/" },
      }),
    ).toEqual([]);
    expect(
      evidence.handle("Page.frameNavigated", { frame: { id: "m", url: "https://app.test/a" } }),
    ).toEqual([{ t: 1, ev: "nav", url: "https://app.test/a" }]);
    expect(
      evidence.handle("Page.navigatedWithinDocument", { frameId: "sub", url: "https://x/b" }),
    ).toEqual([]);
    expect(
      evidence.handle("Page.navigatedWithinDocument", { frameId: "m", url: "https://app.test/b" }),
    ).toEqual([{ t: 1, ev: "nav", url: "https://app.test/b" }]);
  });

  it("accepts only known page events and commands, stamped by the main process", () => {
    expect(pageMessage('{"ev":"click","t":1,"el":{"text":"Save"}}', 42)).toEqual({
      event: { ev: "click", t: 42, el: { text: "Save" } },
    });
    expect(pageMessage('{"ev":"note","text":"spoof"}', 42)).toBeNull();
    expect(pageMessage("not json", 42)).toBeNull();
    expect(pageMessage('{"cmd":"pin","box":{"x":-5,"y":10.4,"w":3,"h":4},"vw":0}', 1)).toEqual({
      command: { cmd: "pin", el: {}, box: { x: 0, y: 10, w: 3, h: 4 }, vw: 1, url: "" },
    });
  });

  it("redacts non-JSON bodies by key and email", () => {
    expect(redactBody("user=a@b.co&password=hunter2", /pass/i)).toBe(
      "user=[email]&password=[redacted]",
    );
  });
});
