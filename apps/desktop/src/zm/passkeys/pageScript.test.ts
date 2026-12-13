import { describe, expect, it } from "vite-plus/test";

import { PASSKEY_MARKER, PASSKEY_PAGE_SCRIPT } from "./pageScript.ts";

const runInPage = (pageConsole?: unknown) => {
  const calls: unknown[] = [];
  const logged: unknown[] = [];
  const credentials = {
    get: (options: unknown) => (calls.push(["get", options]), Promise.resolve(null)),
    create: (options: unknown) => (calls.push(["create", options]), Promise.resolve(null)),
  };
  const run = new Function("navigator", "console", PASSKEY_PAGE_SCRIPT);
  run({ credentials }, pageConsole ?? { info: (message: unknown) => logged.push(message) });
  // A second load of the same document must not wrap twice.
  run({ credentials }, { info: (message: unknown) => logged.push(message) });
  return { credentials, calls, logged };
};

describe("PASSKEY_PAGE_SCRIPT", () => {
  it("marks a direct passkey request once and still makes it", async () => {
    const page = runInPage();
    const options = { publicKey: { challenge: new Uint8Array(1) } };
    await page.credentials.get(options);
    await page.credentials.create(options);
    expect(page.logged).toEqual([PASSKEY_MARKER, PASSKEY_MARKER]);
    expect(page.calls).toEqual([
      ["get", options],
      ["create", options],
    ]);
  });

  it("ignores autofill and non-passkey requests", async () => {
    const page = runInPage();
    await page.credentials.get({ publicKey: {}, mediation: "conditional" });
    await page.credentials.get({ password: true });
    expect(page.logged).toEqual([]);
    expect(page.calls).toHaveLength(2);
  });

  it("still makes the request when the page broke its console", async () => {
    const page = runInPage({});
    await page.credentials.get({ publicKey: {} });
    expect(page.calls).toHaveLength(1);
  });
});
