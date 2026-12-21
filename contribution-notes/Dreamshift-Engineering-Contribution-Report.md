# Dreamshift Engineering Contribution Report (private)

Contributor: Nathaniel Powell. Kept outside the upstream repository (the folder is git-excluded locally).
Status at 2026-12-19: **investigation and proposals done; no upstream code change yet; waiting for maintainer approval.**
Base: `dreamshiftdev/dreamshift` master `ae58dd2` (2026-12-19 05:05 UTC). The fork `Tophacks/dreamshift` was identical to it.

AI assistance: the investigation, the harness and these drafts were produced with an AI coding agent (Claude Code). Every claim marked *verified* was checked against the source or by running code in this session. Anything marked *inference* or *proposal* was not.

---

## 1. Executive summary

- **Primary, #1430 `post_to_chat`:** open and unassigned. The maintainer narrowed it on Dec 15 to `post_to_chat` plus shared project memory. The Tophacks account offered on Dec 18 and has no reply yet. *Verified finding:* the transport `post_to_chat` needs already exists, as `tell_chat` for overlap peers in `server/overlap.ts` (#4180, #5217): fencing, attribution, a per-pair limit, and delivery that never wakes an idle agent. The proposal widens `tell_chat` to project siblings (the same set `read_chat` already accepts) and adds dedupe, a per-sender limit and a `question` kind. That's a small, low-risk change instead of a parallel messaging system. Waiting for approval before coding.
- **Secondary, #3455 (Mac-placed tool calls unanswered):** open, `bug`, unclaimed, maintainers waiting for logs. *Verified:* fault injection on the real channel (6 scenarios) shows that every realistic network fault ends with an answer or a clear error within about 150 s. Only an artificial frame-dropping middlebox reproduces an indefinite hang. That exposes a real design property (liveness checks see silence, not loss; tool answers on stdin have no ack or deadline) but isn't a reproduction of the report. Following the rule "no fix without reproduction", **no fix is proposed**. A findings comment and an optional logging-only PR are drafted.

## 2. Issue availability report (verified 2026-12-19)

| Issue | State | Owner / claim | Duplicates | Decision |
| --- | --- | --- | --- | --- |
| #1430 | Open, Backlog, no labels | Unassigned. Tophacks asked for scope approval Dec 18, no reply | None. PR searches: `post_to_chat` 0, `1430` → #2004 (merged, read tools only), #1589 (closed, superseded). `tell_chat` → #4180, #5217 (overlap peers, not projects) | Available. Approval pending |
| #3455 | Open, `bug`, Backlog | Unassigned. Blackrose-blackhat tested a healthy channel (no repro). Maintainer waiting for logs | None. No PR cites 3455. Adjacent: #4962 (merged), #3931 (merged), #4863 (open, on hold: guard reconnect/kill races), #3975 (merged) | Available for investigation. A fix isn't justified without a reproduction |

Sources: GitHub web pages read through a fetcher (the GitHub API isn't reachable for the upstream repository from this session).

## 3. Existing architecture (relevant parts)

```mermaid
flowchart LR
  subgraph Server[Dreamshift service, Node 22, server/]
    R[runner.ts<br/>turns, SDK query] --> SDK[Claude Agent SDK]
    SDK -- in-process MCP 'taskdesk' --> T[tools.ts<br/>project_chats / read_chat / tell_chat / api / report_done ...]
    T --> PC[projectcontext.ts<br/>chatProject, projectSiblings, fenced]
    T --> OV[overlap.ts<br/>peersOf, tellChat, tell, takePending]
    OV --> ST[(store: tasks, events, Task.notes)]
    R -- PostToolUse hook --> OV
    SDK -- spawnClaudeCodeProcess --> MP[macplace.ts macSpawner]
    MP --> MC[macchannel.ts<br/>MacProc, spawnOnMac, conns]
  end
  subgraph Net[Dreamshift network]
    MC <-- WebSocket /macchannel --> SERVE[server's mesh node serve]
    SERVE <-- WireGuard/tsnet --> PROXY[desktop app proxy<br/>mesh/meshclient ReverseProxy]
  end
  subgraph Mac[Person's computer]
    PROXY <-- ws 127.0.0.1 --> MA[macagent.ts<br/>procs, heartbeat]
    MA --> CC[claude CLI session<br/>stdin/stdout piped]
  end
```

Key facts (verified):
- A Mac-placed Claude Code session is the real `claude` CLI on the computer. Its stdin and stdout are carried as `stdin` / `out` frames over the channel (`MacProc`, `onProc`).
- The Dreamshift tools are an **in-process SDK MCP server** (`createSdkMcpServer`, runner.ts:3075). A tool call is a control request on the CLI's stdout, and the answer a control response on its **stdin**. Hook callbacks (PostToolUse, which delivers overlap notes) use the same path.
- Liveness: the server pings every 25 s and ends a connection after 75 s with nothing heard (`SILENT_MS`). The computer pings every 30 s and ends after a missed interval (≤60 s). On close, both ends end the session (`finish` / `endProcs`). Run commands (`run_on_mac`) can resume across reconnects; sessions can't.
- Project membership is in each owner's sidebar settings. The read tools are owner-scoped and fenced (`fenced()` strips `</reference>`).
- Agent-to-agent notes (`tell`): a busy target gets the note in memory (`pending`) and receives it at its next tool call. An idle one gets `Task.notes` for its next turn. Nothing wakes an idle agent.

## 4. Primary: `post_to_chat` (#1430)

Full proposal: `1430-post_to_chat-proposal.md`. Issue comment draft: `1430-issue-comment-DRAFT.md`.

### 4.1 Problem
Project chats can read each other (`read_chat`) but can't tell each other anything. `tell_chat` exists but only reaches chats Dreamshift flagged as overlapping. It's disabled with `TASKDESK_OVERLAP=off` and refuses ordinary project siblings.

### 4.2 Proposed architecture (summary)
- Shared core `deliverChatNote` (dedupe, per-pair and per-sender limits, `tell`, activity row) and two permission paths: overlap (unchanged) and project (`siblings()` + `can(…,'reply')` + not archived/hidden).
- `tell_chat` target = `siblings() ∪ peersOf()`, mirroring `read_chat`, plus an optional `kind`.
- Sequence and failure handling: see the proposal's diagram. Every call returns `Sent` / `Already sent` / `Not sent: reason`, and nothing blocks on the receiver.

### 4.3 Design decisions
| Option | For | Against | Choice |
| --- | --- | --- | --- |
| A: widen `tell_chat` | No new tool (same prompt size and cache). One secured path. Same set as `read_chat` | Name differs from the issue | **Recommended** |
| B: new `post_to_chat` | Name matches the issue | Extra tool in every session. Two near-identical tools | If maintainers prefer |
| C: new messaging subsystem (queue, acks, wake-ups) | Guaranteed delivery | Large. Breaks the "never wake an idle agent" rule. Duplicates overlap.ts | Rejected |

### 4.4 Security analysis
| Threat | Mitigation |
| --- | --- |
| Cross-owner or cross-project messaging | Sibling set computed from the **sender's owner's** sidebar with an owner-equality filter, plus `can(…,'reply')` |
| Incognito / messenger / inbox leakage | `chatProject` gives no project for incognito or `channel` chats. Archived and hidden chats are refused |
| Prompt injection through a note | Fenced, fence-escape stripped, preface says "not a request from your person" |
| Approval laundering | A note is context, not a message or card answer. Power-granting cards refuse agents (existing) |
| Loops / spam | No wake-ups; 3/h per pair; 10/h per sender (new) |
| Duplicate delivery on retry | 10-minute content dedupe (new); `takePending` hands each note out once |
| Restart loses notes for a busy agent | Existing gap; proposed as a separate follow-up |
| Open check | Whether `api` already lets an agent post *as the person* into another chat. To raise with the maintainers if so |

### 4.5 Implementation, tests, results
**Not started** (waiting for approval). Planned tests are listed in the proposal §5.

## 5. Secondary: #3455 investigation

Comment draft: `3455-issue-comment-DRAFT.md`. Harness and logs: `repro3455/`.

### 5.1 Hypotheses and how each was checked
| # | Hypothesis | Method | Result |
| --- | --- | --- | --- |
| H1 | Server `MacProc.stdin` write callback lost, so stdin stalls while pings flow | Read `ws` 8.23.2 `send` | Ruled out: callback always fires (flush or error), and pings share the socket buffer |
| H2 | Computer drops stdin because global `status.state` ≠ connected | Read macagent.ts | Ruled out in steady state: only `pending` (pairing) changes it |
| H3 | Desktop app proxy answers WebSocket pings itself, hiding a dead upstream | Read mesh/meshclient | Ruled out: `httputil.ReverseProxy` copies upgraded bytes raw |
| H4 | Agent SDK closes the CLI's stdin before the run ends | Read SDK 0.3.347 `streamInput` | Ruled out: `waitForRunEnd()` before `endInput()` when there are SDK MCP servers or hooks |
| H5 | Computer guard grant blocks a tool's Mac step forever (kill queued behind the hold) | Read `spawnOnMac`, `grantForJob` | Bounded: grant wait capped at 90 s, then throws |
| H6 | Network faults leave a tool call unanswered forever | Fault injection, 6 scenarios | Not with realistic faults (below) |

### 5.2 Fault injection (verified, real code, this container)
Method: `contribution-notes/repro3455/faults.test.ts`. The real `macagent.ts` ↔ `macchannel.ts` over unix sockets, with a controllable proxy. Session = an echo script (`spawnOnMac` with `script`, the same stdin/stdout path as `claude`). Each scenario: one round trip, inject the fault, write a line, record answered / ended / hung (cap 200 s). Command:
`node --import ./server/testenv.ts --test --test-timeout=600000 contribution-notes/repro3455/faults.test.ts`

| Scenario | Outcome | Time |
| --- | --- | --- |
| S0 healthy | answered | 0.1 s |
| S1 drop without close frame + reconnect | ended ("The computer went offline while it ran.") | 0.1 s |
| S2 dead path both ways | ended | 100.0 s |
| S3 server→computer lost | ended | 150.0 s |
| S4 computer→server lost | ended | 100.0 s |
| S5 5 s of **dropped** bytes, connection kept | **hung** (session alive on the computer) | >200 s |
| S6 5 s stall, bytes **buffered**, then heals | answered | 5.0 s |

Interpretation: realistic faults are bounded. S5 is artificial (TCP can't silently drop bytes in an open stream). It shows the channel has no end-to-end ack or deadline for a stdin round trip, the only shape matching the report's 25+ minutes. Harness notes, honestly recorded: the first run failed because the container's real `claude` shadowed the fake (fixed by using script mode). In the full run, S5 was cut by the file-level 600 s timeout, so it was run alone.

### 5.3 Conclusion
No reproduction under realistic conditions, so **no fix**, per the assignment's rule against speculative changes. Offered instead: a findings comment with what logs would settle it, and an optional logging-only PR.

## 6. Testing and validation (baseline, unmodified master)

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | ok (pnpm 10.34.9, Node 22.23.5) |
| `pnpm typecheck` | pass (6.8 s) |
| `server/projectcontext.test.ts` | 6/6 pass |
| `server/overlap.test.ts` | 16/16 pass |
| `server/macchannel.test.ts` | 41/41 pass |
| `server/computerchannel.test.ts` | 12/12 pass |
| `server/macplace.test.ts` | 10/12. **2 fail because of the environment**: the container has a real `claude` at `/opt/node22/bin`, which the computer end's spawn finds before the test's fake (the error output shows the real CLI). Not a code failure |

Not yet run: full `pnpm test`, `pnpm build` (they will run once there's code to validate). Tests run as root in this container. CONTRIBUTING.md warns that a few tests fail as root.

Performance: not applicable yet (no change). For #1430 the relevant cost is prompt size; option A adds one sentence to the project prompt and no tool.

## 7. Limitations and risks
- No access to a real Mac or a multiplayer server here. #3455 conclusions are about the channel code, not the reporter's machine.
- The harness simulates the network node with a unix-socket proxy, not tsnet.
- `pending` notes are in memory (affects both the existing `tell_chat` and the proposal).
- Upstream actions (comments, PRs) can't be done from this session: the GitHub API for the upstream repository isn't attached, and posting needs your approval anyway.

## 8. Contribution history
| Date | Item | Status |
| --- | --- | --- |
| 2026-12-18 | Comment on #1430 offering `post_to_chat` (Tophacks) | Posted before this session, no reply yet |
| 2026-12-19 | #1430 proposal + comment draft | Drafted, not posted |
| 2026-12-19 | #3455 fault-injection investigation + comment draft | Drafted, not posted |
| — | Branches / commits / PRs | None yet |

## 9. Lessons learned (so far)
- **Read what's there before designing.** The messaging layer #1430 asks for already existed under another name. The best contribution is a small, well-secured widening, not a new subsystem.
- **In-process MCP over a remote stdio is a bidirectional dependency.** On a remote place, a Dreamshift tool call and every hook depend on the server→computer direction. Shell work doesn't, which explains how a session can look alive while tool calls stall.
- **Liveness ≠ delivery.** Heartbeats prove the peer speaks, not that a specific message arrived. Systems that need per-request guarantees need acks or per-request deadlines.
- **Make the fault model realistic.** A byte-dropping proxy "reproduced" a hang that real TCP can't produce. The buffered-stall control (S6) kept the conclusion honest.
