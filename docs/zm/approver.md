# Deciding zm asks from Mezze

Mezze decides card asks as the project's **owner** (zm SPEC 16, "Owners decide"): the Decisions
surface sends `POST /v0/asks/{id}/choose` to this machine's zm socket, which forwards it to the
ask's authority. The authority judges the Mac's identity by its own grants there, records the
decision (`method: owner`), signs the receipt, comments on the work item and answers the asking
session. There is no pairing and no key.

- Before showing choice buttons Mezze reads `GET /v0/owner?project=` (zm PR 307): whether this
  identity decides there, and its GitHub login. On a zm without that read the buttons show, and a
  refusal tells.
- Not an owner and not linked to GitHub: Mezze shows one **Sign in with GitHub** button. It runs the
  device flow the authority runs (`POST /v0/login/github/start`, then the long poll), opens GitHub,
  copies the code and finishes on its own. The poll secret stays on the Mezze server; no GitHub token
  ever reaches Mezze. Linked but still not an owner: one sentence asks an owner to add you.
- zm's refusals map to one plain sentence each in `packages/zm-client/src/owner.ts`; zm's own words
  sit behind **Details**.
- Deciding is a client RPC behind `orchestration:operate`; signing in needs `access:write`. Neither
  is an MCP tool. What this does not stop: any process running as the owner on the Mac reaches the
  socket and could answer too (SPEC 16).

A pull request's ask is answered on zm's approvals page on the project's authority, which knows a
paired phone by its own tailnet identity and refuses cross-site requests, so Mezze links there (from
`zm.owner`'s `approvals`) instead of deciding it. The key-approver code (`packages/zm-client/src/approver.ts`,
the `zm.approver*` and `zm.decide` RPCs) is dormant: nothing in the UI reaches it.
