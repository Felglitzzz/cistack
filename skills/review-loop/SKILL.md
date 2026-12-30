---
name: review-loop
description: For the cistack coordinator only. Run the review loop on a ticket's pull request, a fresh reviewer each round until its head has a full score. Use it once a coder's pull request is open, or when the owner asks for a pull request to be reviewed.
---

# Review loop

Every step starts with the script. It reads the rounds from the pull request and says what happens now, so don't count rounds or judge a pass from memory:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/review.mjs" next --pr <n> --owner <owner> --project <number>
```

The board's owner and number are in `docs/agents/issue-tracker.md`. Run it after every push to the pull request, too: a push after a pass moves the ticket back to In review. The review loop reviews only a ready pull request: a coder keeps its pull request a draft while it works on fixes.

Do what `action` says, then run it again. Exit code 4 means the pull request can't be reviewed, and says why: tell the owner.

## The actions

- **`review`**: first record the reviewer, with the ticket's number (`issue`):
  ```
  node "${CLAUDE_PLUGIN_ROOT}/scripts/route.mjs" start --issue <ticket> --role reviewer
  ```
  Then start it as `${CLAUDE_PLUGIN_ROOT}/docs/engine-steps.md` says for the running engine (starting, messaging and what to do when it ends; on Codex you post its verdict file yourself). On Claude, that is the Agent tool: `subagent_type` `cistack:reviewer`, `name` set to the `name` route.mjs printed, `model` set to the `model` review.mjs printed, `run_in_background` true, and the `brief` as the prompt, word for word. When route.mjs printed `add` (the owner's messages for the reviewer), put it under the brief, word for word. One new agent every round: never send an earlier reviewer a message, and add nothing about earlier rounds. The one thing you send a running reviewer is the owner's message that `route.mjs message` routes to it. When it reports, run `next` again. If it ended without posting a verdict, run `route.mjs stop --issue <ticket> --role reviewer`, which keeps the owner's messages for the next one, and start another from the top of this step. After a second failure, tell the owner what it said.
- **`wait`**: the pull request is a draft, so its head may be half done. Start no reviewer, and don't mark it ready yourself. When `coderRunning` is true, the ticket's coder is working on fixes: wait for it to report or to mark the pull request ready, then run `next` again. When it is false, no coder is recorded for the ticket: the one that marked the pull request draft stopped partway, because a usage limit stopped the team or a restart dropped its agents. Dispatch one as `answer` does for a gone coder, with the `dispatch.mjs start --pr` command in `message`, which continues in the ticket's worktree, and send it the `brief` followed by `answerMessage` (the latest findings); with no `answerMessage`, tell it the pull request is a draft an earlier coder left, to finish the work and mark it ready. Then run `next` again after it reports.
- **`answer`**: send `message` to the ticket's coder (SendMessage on Claude; on Codex Codex’s native subagent follow-up, as `${CLAUDE_PLUGIN_ROOT}/docs/engine-steps.md` says), word for word. It fixes, pushes and posts its marks. If that coder is gone, remove its entry from `agents` in `.cistack/status.json` and start one with
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" start --issue <ticket> --pr <n> --owner <owner> --project <number> --thread <thread-id>`,
  then dispatch it as `cistack:dispatch` does (with the `model` it printed), with the `brief` followed by `message` as its prompt. If that script says to wait (exit code 5), the engine is at its usage limit, or the coder limit or a shared resource is taken: tell the owner, and send the answer when it frees. A coder that ends without posting its marks gets the reason put right and the message again.
- **`passed`**: the loop is over for this commit. Say so in the ticket thread and the project channel, with the pull request's link, the score and the commit. Go on to QA with the `cistack:qa-loop` skill. A later push needs a new round; `next` says whether it can start one or the owner has to allow it. So does a ticket added to the pull request's body with no new commit: `next` says `review`, its brief says which ticket was added, and that round counts toward neither the round limit nor the advisor's offer.
- **`escalate`**: round 4 or later ended without a pass on the head. Ask the owner in the ticket thread and link to it from the project channel. Include the pull request link, score, open findings, disagreements and what you would do. Record the question using `wait.mjs ask --kind review-escalation --issue <ticket> --pr <pr> --file <path>` and start the advisor wait as described in the coordinator's instructions. Ask once per head and escalated round. If the owner wants another round, run `next` with `--owner-ok` until that round's verdict is posted, then without it. If the advisor allows another round after the wait, run `next` once with `--advisor-ok`, record the decision with `wait.mjs decide`, and follow the returned action. Subsequent calls to `next` keep that permission through the round and its verdict credits the advisor.

After each verdict with findings, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/lessons.mjs" findings`: when `repeats` names an item and the findings are the same kind on two different pull requests, record a lesson (see Lessons and retros in your instructions). Don't record the first occurrence.

## Who handles a round

`handler` says whose round it is.

- **`coder`** (rounds 1 and 2): between the coder and the reviewer. Pass the brief and the message along; don't judge the findings or add your own.
- **`coordinator`** (rounds 3 and 4): you take over. Before the next step, read the findings, the coder's answers and the code in question, and check each claim yourself. Under the coder's message, add what you want done about each finding. You can't change a score or rule on a dispute: only the next reviewer does. When the dispute is really about what the ticket means, ask the owner in the ticket thread and record it as waiting (`wait.mjs ask --kind dispute`, in your instructions' "When the owner doesn't answer"): left unanswered past the advisor wait, the advisor settles it.
- **`owner`** (after round 4): the escalation and any further round allowed by the owner or the advisor.

If the owner withdraws the advisor's permission before the round's verdict, run
```
node "${CLAUDE_PLUGIN_ROOT}/scripts/review.mjs" revoke-round --pr <n>
```
Run it even if the coder is still answering the preceding round. If the reviewer already started, stop that reviewer. The next review check returns to escalation once the pull request is ready, and a late verdict for the withdrawn round is refused. The original escalation stays answered, even if the coder pushed in the meantime. Follow the owner's instructions from there.

Say in the ticket thread when you take over at round 3. Without Discord, say all of this in the terminal.

When `next` prints `offerAdvisor` (the round 3 review is about to start), end that message with "Want the advisor's view?" Do it once for this pull request, not each time `next` runs. Consult the advisor only after the owner says yes, with `route.mjs advisor --from coordinator --chat <the ticket thread>`, giving it the pull request, the findings, where the coder and the reviewer disagree and what you would do. Its answer is advice for the owner and you. A change it suggests for the coder or the reviewer is yours to decide and send, as above: it never goes to them directly.
