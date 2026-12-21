<!-- DRAFT: not posted. Post on https://github.com/dreamshiftdev/dreamshift/issues/3455 only after Nathaniel approves. -->

I tried to narrow this down without a Mac, by putting faults into the real channel. I ran `macagent.ts` ↔ `macchannel.ts` over unix sockets as in `macplace.test.ts`, on master `ae58dd2`, with a proxy in between that stands in for the network node's serve. A session on the computer end echoes each stdin line. That's the same path a Dreamshift tool answer takes for a Mac-placed Claude Code task: the tools are an in-process SDK MCP server, so the request goes out on the session's stdout and the answer comes back on its **stdin** over the channel. Each case writes a line during the fault and records what the server end sees:

| Case | Fault | Result |
| --- | --- | --- |
| S0 | none | answered (0.1 s) |
| S1 | drop without close frame, then reconnect (`_dropChannel`) | session ended: "The computer went offline while it ran." (0.1 s) |
| S2 | dead path both ways, no FIN | ended, same error (100 s) |
| S3 | server→computer lost, computer→server still flows | ended, same error (150 s) |
| S4 | computer→server lost, server→computer still flows | ended, same error (100 s) |
| S6 | 5 s stall with bytes buffered (like real TCP), then it heals | answered (5.0 s) |
| S5 | 5 s where the middle box **drops** bytes but keeps the connection | **never answered or ended** (gave up after 200 s; session still running on the computer) |

What this shows:

- With realistic TCP faults (S1–S4, S6), a call always gets its answer or the session ends with a clear error within about 2.5 min (the computer's 30 s ping, the server's `SILENT_MS` of 75 s). That agrees with @Blackrose-blackhat's test. A drop of the channel alone doesn't explain a session that keeps doing shell steps for 25 min.
- S3 is the reported symptom, but bounded. For up to about 60 s the session on the computer keeps streaming steps the server accepts while its stdin goes nowhere. My inference, not tested with a real Claude Code: shell steps would still go on, because PostToolUse hooks are also answered over stdin but should hit the hook timeout, while Dreamshift tool calls would wait.
- Only S5, a middle box that silently loses a frame on a connection that stays open, hangs for good. The channel's liveness checks notice silence, not loss, and a tool answer on stdin has no acknowledgement or deadline of its own. Plain TCP can't lose bytes like this, so S5 is an artificial fault. But it's the one shape that matches 25+ min of "working" with no answer.
- Code paths I checked and ruled out: the server's `MacProc` stdin (`ws.send` always calls back, so a stuck write would also hold back the pings behind it); the computer's gate on `status.state` (only `pending` during pairing changes it); the desktop app's proxy (`httputil.ReverseProxy` copies the upgraded socket byte for byte, so it can't answer the computer's pings by itself); the Agent SDK closing stdin early (0.3.347 waits for the end of the run); and a Computer guard grant (capped at 90 s, then it throws).

So I don't have a reproduction of an indefinite hang under realistic conditions, and I'm **not proposing a fix** without one. What would settle it, if the reporter or anyone with a multiplayer + Mac setup hits it again:

1. Server log lines around the stall with `[mac]` (connect / disconnect / "replaced"), and any `[<task>@my-mac]` stderr.
2. Whether the computer's `~/.taskdesk/service.log` shows `[mac channel]` reconnects in that window.
3. Whether a shell step during the stall took around 60 s (a hook waiting for its answer over stdin points at the stdin direction).

If it helps, I can open a small PR that only adds logging: a per-session record of the last stdin frame sent and the last stdout frame received, logged when a Dreamshift tool call on a computer-placed task has been open for more than N minutes. That would turn the next report into a clear answer. Happy to drop it if you'd rather wait for logs.
