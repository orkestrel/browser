# CDP Client Lifecycle

How does `CDPClient` transition across `disconnected`, `connecting`, and `connected` across connection start, startup completion, startup failure, outbound request send, close, and transport loss events?

## Reading

- Each row matches the client's observable phase (`from`) and the incoming operation or transport `event`.
- A pipe-separated `|` condition cell matches any listed scalar value.
- `holds` rows describe implemented behavior verified against `'ruled'` and `'today'`.

## Axes

| column  | part      | from                                                                                                                                                                          |
| ------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| from    | condition | Client lifecycle phase before the event (`disconnected`, `connecting`, `connected`)                                                                                           |
| event   | condition | Client operation or transport signal (`connectStart`, `startOk`, `startFail`, `send`, `close`, `transportClose`, `transportError`)                                            |
| to      | outcome   | Client lifecycle phase after the event (`disconnected`, `connecting`, `connected`)                                                                                            |
| outcome | outcome   | Operation result (`started`, `joined`, `connected`, `resolved`, `closed`, `closedWhileConnecting`, `dropped`, `errored`, `rejectedTransport`, `rejectedDisconnected`, `noOp`) |

## Transitions

| id            | from         | event                   | to           | outcome               | why                                                                                            | state | today |
| ------------- | ------------ | ----------------------- | ------------ | --------------------- | ---------------------------------------------------------------------------------------------- | ----- | ----- |
| cdp-client-1  | disconnected | connectStart            | connecting   | started               | Starting a connection from disconnected opens transport startup and moves to connecting.       | holds |       |
| cdp-client-2  | disconnected | startOk \| startFail    | disconnected | noOp                  | Without an active startup attempt, startOk and startFail leave the client disconnected.        | holds |       |
| cdp-client-3  | disconnected | send                    | disconnected | rejectedDisconnected  | Sending a CDP request while disconnected rejects with DISCONNECTED.                            | holds |       |
| cdp-client-4  | disconnected | close \| transportClose | disconnected | noOp                  | Closing or seeing transportClose while disconnected is an idempotent no-op.                    | holds |       |
| cdp-client-5  | disconnected | transportError          | disconnected | errored               | A wired transportError while disconnected keeps the client disconnected and forwards error.    | holds |       |
| cdp-client-6  | connecting   | connectStart            | connecting   | joined                | A concurrent connectStart while connecting joins the active startup attempt.                   | holds |       |
| cdp-client-7  | connecting   | startOk                 | connected    | connected             | Completing transport startup while connecting settles the client in connected.                 | holds |       |
| cdp-client-8  | connecting   | startFail               | disconnected | rejectedTransport     | A startup failure while connecting rejects the pending connect and returns to disconnected.    | holds |       |
| cdp-client-9  | connecting   | send                    | connecting   | rejectedDisconnected  | Sending a request while still connecting rejects with DISCONNECTED before handshake completes. | holds |       |
| cdp-client-10 | connecting   | close                   | disconnected | closedWhileConnecting | Calling close while connecting cancels startup, closes the transport, and rejects connect.     | holds |       |
| cdp-client-11 | connecting   | transportClose          | disconnected | rejectedTransport     | Transport closure during startup aborts connection establishment and returns to disconnected.  | holds |       |
| cdp-client-12 | connecting   | transportError          | disconnected | errored               | A transportError during startup emits error and returns the client to disconnected.            | holds |       |
| cdp-client-13 | connected    | connectStart            | connected    | noOp                  | Calling connectStart while already connected returns immediately without reopening transport.  | holds |       |
| cdp-client-14 | connected    | startOk \| startFail    | connected    | noOp                  | Startup completion signals while already connected are idempotent no-ops.                      | holds |       |
| cdp-client-15 | connected    | send                    | connected    | resolved              | Sending a CDP request while connected dispatches JSON-RPC and resolves its result.             | holds |       |
| cdp-client-16 | connected    | close                   | disconnected | closed                | Calling close while connected rejects pending requests, closes transport, and emits close.     | holds |       |
| cdp-client-17 | connected    | transportClose          | disconnected | dropped               | Unexpected transportClose while connected clears connected, rejects pending, and emits drop.   | holds |       |
| cdp-client-18 | connected    | transportError          | disconnected | errored               | TransportError while connected clears connected, rejects pending, and emits error.             | holds |       |
