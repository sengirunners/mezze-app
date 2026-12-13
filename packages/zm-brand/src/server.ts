// Imported first by the server's entry (bin.ts). T3's analytics go to T3's PostHog by default;
// the desktop app already turns them off (desktop.ts), and this does the same for a server
// started any other way (the `t3` command, a headless install). An explicit value still wins.
process.env.T3CODE_TELEMETRY_ENABLED ??= "false";
