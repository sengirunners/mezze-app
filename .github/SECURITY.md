# Security policy

Report a vulnerability in the Mezze app privately, through this repository's **Security** tab
(**Report a vulnerability**). Do not open a public issue or pull request for it. If that form is not
available to you, email ops@sengi.run and say only that you have a security report; leave out the
details until we reply.

We will acknowledge your report within 7 days. After that we respond on a best-effort basis; there is no
fixed timeline. Please give us a reasonable chance to fix a problem before you disclose it.

Only the latest release is supported. There are no signed builds yet, so "release" means a tagged source
release; build it yourself.

## Where to report

- **Code this app shares unchanged with T3 Code** (it is in T3 Code too): report it to T3 Code under
  [its security policy](https://github.com/pingdotgg/t3code/security/policy). We pick up their fix on
  our next upstream merge. Telling us as well is welcome.
- **Code Mezze adds** (the `zm-*` packages, `provider-zm` and the screens, server code and brand layer that read
  Mezze's data): report it here.
- **The `zm` daemon and CLI**: report it in [Mezze's repository](https://github.com/sengirunners/mezze),
  under its security policy.
- **T3 Tools' hosted services**, which this app switches off: report to T3 Tools.

## In scope

- A secret reaching a log, a file, a crash report, another app or a peer it was not meant for.
- Another website or local program getting the app's pairing, session or server access without the
  person approving it.
- The app showing or answering a decision, or reading or changing mail or work items, outside what the
  person using the app may see.
- Text from an agent, a mail body or a web page being run as a command or treated as the person's
  instruction.
- A build step or the interim updater fetching or running code from a source you did not name.

## Known limits, not bugs

- Anyone who can run commands as your user on a machine can read that machine's app data and its `zm` data.
- The app starts programs on your machine on your behalf (coding-agent CLIs, `zm`, `bd`). What those
  programs can do is limited by their own settings and by your operating system, not by this app.
- Unsigned builds are not verified by your operating system's signing checks, and a browser's passkeys in
  the app's browser panel need a signed build.
- A person you pair with the app or invite to a team sees what that pairing or team lets them see.

If a key of yours may have leaked through this app, revoke it with the service that issued it first.

The project is early. Expect interfaces to change.
