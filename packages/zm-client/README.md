# @t3tools/zm-client

Fork-only brick (see [ZM-SEAMS.md](../../ZM-SEAMS.md)). The T3 server reaches this machine's
zm daemon through the `zm` CLI with `--json`, never ssh, and serves the result to clients over
T3's WebSocket RPC, so every client and connection mode (local, remote, T3 Connect) gets zm data
the same way.

- `./schema`: decoders for zm's JSON output. Browser-safe.
- `./rpc`: the `zm.*` RPC definitions merged into T3's `WsRpcGroup`, and their auth scopes.
- `./server`: the RPC handlers, which run `zm` as a child process. Server only.

`ZM_BIN` overrides the `zm` executable the server runs.
