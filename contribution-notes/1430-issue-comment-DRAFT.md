<!-- DRAFT: not posted. Post on https://github.com/dreamshiftdev/dreamshift/issues/1430 only after Nathaniel approves. -->

Following up on my comment above with a concrete plan for `post_to_chat`, so you can say yes or no to the shape before I write code.

Most of it already exists: `tell_chat` (#4180, #5217) has the fencing, attribution, rate limit and "never wake an idle agent" delivery. It only accepts chats that Dreamshift named as overlapping work. My proposal is to let it also reach **project siblings**, the same set `read_chat` already accepts (`siblings() ∪ peersOf()`), instead of adding a second tool:

- **Who:** only chats of the sender's owner in the same project (`projectSiblings`, plus `can(…, 'reply')`). Never incognito, messenger, archived or hidden chats, and never the sender's own main or side chat. Not tied to `TASKDESK_OVERLAP`.
- **What:** an optional `kind: note | question`, 1–800 chars, fenced as reference material and never treated as the person's instruction. Answers are async: the receiver replies with `tell_chat`.
- **Delivery:** unchanged `tell()`. A busy agent gets it at its next tool call, an idle one with its next turn, and the target chat shows an activity row linking the sender. The sender always gets `Sent` / `Already sent` / `Not sent: <reason>`.
- **Loops and duplicates:** the existing 3/h per pair, a new 10/h per sender, and the same text to the same chat within 10 min is deduplicated (so a retry is safe).
- **Tests** in `projectcontext.test.ts` / `overlap.test.ts`: authorisation, cross-project and cross-owner refusals, privacy boundaries, fence escape, dedupe, limits, concurrent senders, plus the existing overlap tests unchanged. Rule notes updated.

Open questions: (1) Is widening `tell_chat` OK, or would you rather have a separate `post_to_chat` tool? (2) Are the limits above OK? (3) Notes waiting for a busy agent are held in memory and lost if the service restarts. Should I fix that as a follow-up? Shared project memory stays out of scope.

If this shape works for you, I'll open one focused PR.
