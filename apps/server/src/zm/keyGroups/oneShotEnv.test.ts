import { assert, describe, it } from "@effect/vitest";

import {
  minimalChildEnvironment,
  oneShotEnvironment,
  oneShotPoolArgs,
  subscriptionEnvironment,
} from "./oneShotEnv.ts";

const base = {
  PATH: "/usr/bin",
  CLAUDE_CONFIG_DIR: "/home/a/.claude-b",
  ANTHROPIC_AUTH_TOKEN: "token",
  CLAUDE_CODE_OAUTH_TOKEN: "oauth",
  CLAUDE_CODE_USE_BEDROCK: "1",
  ANTHROPIC_API_KEY: "inherited",
};
const route = { group: "anthropic", clientKey: "z3k-test", port: 3783 };

describe("one-shot environment", () => {
  it("points claude at the pool and drops the credentials that outrank its key", () => {
    const env = oneShotEnvironment(base, route);
    assert.strictEqual(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:3783/api/zm/key-groups/anthropic");
    assert.strictEqual(env.ANTHROPIC_API_KEY, "z3k-test");
    for (const name of [
      "ANTHROPIC_AUTH_TOKEN",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CODE_USE_BEDROCK",
    ]) {
      assert.notProperty(env, name);
    }
    assert.strictEqual(env.CLAUDE_CONFIG_DIR, "/home/a/.claude-b");
    assert.strictEqual(base.ANTHROPIC_AUTH_TOKEN, "token");
    assert.deepStrictEqual(oneShotPoolArgs(route), ["--setting-sources", "project,local"]);
  });

  it("keeps only the subscription login for subscription calls", () => {
    const env = subscriptionEnvironment({ ...base, ANTHROPIC_BASE_URL: "http://127.0.0.1:3783/x" });
    for (const name of [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL",
      "CLAUDE_CODE_USE_BEDROCK",
    ]) {
      assert.notProperty(env, name);
    }
    assert.strictEqual(env.CLAUDE_CODE_OAUTH_TOKEN, "oauth");
    assert.strictEqual(env.CLAUDE_CONFIG_DIR, "/home/a/.claude-b");
  });

  it("leaves the environment and arguments unchanged without a route", () => {
    assert.strictEqual(oneShotEnvironment(base, undefined), base);
    assert.deepStrictEqual(oneShotPoolArgs(undefined), []);
  });
});

describe("minimal child environment", () => {
  it("keeps what claude needs to start and sign in, and drops other tools' secrets", () => {
    const env = minimalChildEnvironment({
      PATH: "/usr/bin",
      HOME: "/home/a",
      LC_ALL: "C",
      HTTPS_proxy: "http://proxy",
      CLAUDE_CONFIG_DIR: "/home/a/.claude-b",
      ANTHROPIC_API_KEY: "key",
      AWS_PROFILE: "bedrock",
      GITHUB_TOKEN: "ghp",
      OPENAI_API_KEY: "sk",
      DATABASE_URL: "postgres://",
    });
    assert.deepStrictEqual(Object.keys(env).sort(), [
      "ANTHROPIC_API_KEY",
      "AWS_PROFILE",
      "CLAUDE_CONFIG_DIR",
      "HOME",
      "HTTPS_proxy",
      "LC_ALL",
      "PATH",
    ]);
  });
});
