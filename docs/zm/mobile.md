# Mezze on the phone

Pair the phone with the Mezze server on your Mac using the QR code in **Settings → Connections**.
The phone talks to that server, which connects to the local `zm` daemon.

## Without the app: Decisions as a web page

Until the native app is installed, the phone uses `/decisions` on the Mac's Mezze server, the same
Decisions list as the desktop panel. Settings, Connections, Decisions on your phone shows a QR once
Network access and Tailscale HTTPS are on (iOS adds home-screen apps only from HTTPS). The QR is
`https://<mac>.ts.net/decisions#token=…` with a one-time pairing token, so the scan pairs the
browser and lands on Decisions; it lists and revokes with the other pairing links. While that page
shows, it swaps in `decisions.webmanifest` (from `packages/zm-brand`), so Add to Home Screen
installs "Decisions" opening there. Pull-request asks link to zm's approvals page
([approver.md](approver.md)).

## Identity

`applyZ3MobileConfig` (`packages/zm-brand/src/mobile.ts`) rewrites upstream's Expo config with
the build's identity: its product name (with Dev or Preview), its app id as the bundle id and
Android package (with `.dev` or `.preview`), its scheme (with `-dev` or `-preview`), and the Mezze
icon. It drops what needs another App ID, an App Group or a T3-owned service: widgets, the iOS
share extension, associated domains, Sign in with Apple and T3's OTA update channel. Upstream's
Personal Team builds already run without them.

Account values come from the repository `.env`, none of them secret: `Z3_APPLE_TEAM_ID` (device
builds), `Z3_EAS_PROJECT_ID` and `Z3_EXPO_OWNER` (push and EAS builds). Without a project id the
app builds and decides fine but cannot be pushed to, and the Home tab offers no notifications.

The identity settings (`Z3_APP_ID`, `Z3_URL_SCHEME`, `Z3_PRODUCT_NAME`, `Z3_PACKAGE_NAME`;
`packages/zm-brand/src/identity.ts`) come from there too, else the brand table's defaults. A phone
keeps its installed app, with its pairings, only while the builds it gets keep the same app id: when
the defaults change, a machine that builds for a phone already in use sets those settings to the
installed app's values. Without them the new build installs beside the old app, which keeps working
until deleted; the new one starts unpaired. `node packages/zm-brand/src/mobile-id.ts <variant>`
prints the id and scheme a build will get.

Upstream's hard-coded "T3" strings inside the app (the home wordmark, settings copy) stay, as on
the desktop (ZM-SEAMS.md, Branding).

## Home tab

Upstream's one-page tab slot (Usage) shows Home, first in the tab bar and where the app opens
(`Z3_TAB_ORDER` in `apps/mobile/src/zm/zmTabs.ts`); Chats and PRs follow, and Usage stays in
Settings and the command palette. Work is a part of Home rather than a tab of its own: a new tab
touches about fifteen upstream files that special-case Usage. Home has three parts: Needs you (the
merged decisions, where it opens), Work and Chat.

Work reads `zm.issueBoard` (the desktop's Today board) and the work items in `zm.decisions`,
and orders them with `todaySections` (`packages/zm-client/src/today.ts`): needs you (work zm
labels for the reader, open P0s, and a row for waiting decisions), being worked on, stuck, done
today. A tap opens the issue (`zm.issue`): status, description, parts, what it waits on, and
comments, with a box that comments through `zm.workComment` as the Mac's zm identity. zm's own
`local:` items have no bd record, so they list without opening.

Work also carries a row per Mac for its automations (zm-eakh.16.13): "N automations need you"
under Needs you, or "N automations · None need you" after the issues. It opens
`automations/<environmentId>`, the desktop's Automations list built the same way: upstream's
scheduled tasks (`scheduledTasksLive`) joined with `zm.automations`, laid out by
`buildAutomationList` (`packages/zm-client/src/automationList.ts`). Needs you starts open; purpose
groups (or project, or where a job runs) start folded with their roll-up, families fold inside
them, Services sit apart with their health only, and each row shows its last eight runs as static
ticks. A row's menu runs it now or pauses and resumes it, through upstream's scheduled task
commands; a tap opens the last run's thread or link. Editing, editing as a file and new
automations stay on the Mac.

Needs you reads `zm.decisions`, `zm.owner` and `zm.sessions` from every connected server and
merges the lists into one, as the desktop's Decisions does (`mergeDecisions` in
`packages/zm-client/src/merge.ts`). The phone has no Mac of its own, so its base is the connected
Mezze server with the lowest environment id; a Mac that cannot be read (or whose zm is behind) is one row with
Try again, and its last list stays. It shows only open asks that are the reader's (no `owner:` label, or one of the reader's zm names), one
card per decision unless asks are explicitly joined and compatible. Matching wording alone
keeps two separate cards. The phone answers the selected ID through `zm.choose` using the
[desktop owner identity](approver.md). The phone never runs the GitHub sign-in: when
the Mac is not yet an owner it says so in one sentence and sends the person to Mezze on the Mac. A
server that answers zm RPCs with anything but a `ZmError` is upstream T3 Code and is left out.

Chat is the desktop's Team chat list (`zm.mail`) laid out like Messages, from the same model
(`conversations`, `roomItems`, `composeTarget` in `packages/zm-client/src/teamChat.ts`): Updates
and every project pinned at the top, chats with teammates below, a Requests row last for
teammates you never wrote to (answering one makes it a normal chat), and a compose button. A chat
with several people is its member set (zm writes each person a private copy carrying `members`),
so Add people opens the bigger set's chat; earlier messages stay where they were. Updates
holds agents' reports (zm SPEC 9 "Reports") to everyone on a project or to you, each with its
replies; a reply goes to the agent that posted (`zm reply`), and one that reads like a decision
can ask that agent to file it. People's #agents posts show there too, and replies under them work
the same way; the phone has no channels, so posting to #agents is desktop and web only. Updates never notify and Requests never count. Each conversation
opens as its own screen at the newest message, in iMessage bubbles. The phone keeps no local read
marks, so it shows no unread dots or "new" divider. Holding a bubble replies. As on the desktop, a
chat with teammates tells zm you read their notes (Got it, `readableIds`) while it is on screen
with the app active, and your newest message there shows Sent, or Read once they opened it
(`receipt`; in a group, Read by and who). Older zm without `acked_by` shows Sent only.

## Push

T3's own push goes through T3 Connect's relay with T3's APNs keys, which cannot reach another
bundle id. Mezze uses Expo's push service instead, so no Apple credential lives on the Mac: Expo
holds the APNs key for the EAS project.

- The phone sends its Expo push token with `zm.pushRegister` (operate scope) once notifications
  are allowed. The server keeps tokens in `<Mezze home>/zm/push.json` (0600).
- While any phone is registered, one watcher per Mezze home looks at the reader's asks every 30
  seconds and sends one notification per new card, or one summary for more than three at once.
  Partial reads keep previously seen IDs so a recovered connection does not replay notifications.
  The same look reads Team chat mail to the person and to everyone (`zm mail --to`) and notifies
  each new message a teammate sends them (titled with the sender's name, or "bea to you and
  vida" in a group, unless they already read it), each that @-mentions them (a comment's @-mention arrives as mail to them on the item, or a
  body names any of their zm names) and each agent's `nudge` to them or everyone.
  Their own messages never notify. An agent's unread for-you item to them (zm SPEC 9 news)
  notifies like a card, except when it is about the work of a card that notifies in the same look;
  08:00 digest items notify together, once released.
  The first look only records what is open, so registering does not replay the inbox. A card
  re-asked under a new id does not notify again; each message notifies once. Tokens Expo reports as `DeviceNotRegistered`
  are dropped. Turning notifications off is iOS's own switch.
- A phone paired with several Macs has only one of them send card notifications: Decisions' base
  Mac (it registers with the others with `asks: false`), since every Mac
  sees the same cards. Each card notification also carries the ask id as Expo's `collapseId` and
  `tag`, so a second sender (an older phone, or a switch of sender) replaces it instead of adding one.
- The notification carries the card's title or the message's start, which pass through Expo and
  Apple.
- A tap opens `/decisions/<environmentId>/<askId>` (the one card in a sheet, answerable there),
  `/issues/<environmentId>/<id>` for a mention on an issue, `/decisions` for news,
  `/chat/<environmentId>/<sender address>` for a teammate's message (a Mac the phone isn't paired
  with or a project it lacks offers All chats instead; it stays quiet while that chat is open), or `/chat`.

The watcher starts when the first client connects to the server (the desktop window counts).
