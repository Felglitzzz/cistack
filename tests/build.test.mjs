import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { project, put, scripts } from "./fakes/project.mjs";

// Two specs on the board: #39 with tickets #41, #42 and #43, and #50 with #51 and #52.
const issue = (number, parent, over = {}) => ({ number, title: parent ? `Ticket ${number}` : `Spec ${number}`, state: "OPEN", parent, blockedBy: [], closedBy: [], ...over });
const DAY = [
  [39, null, "Todo"],
  [41, 39, "Todo"],
  [42, 39, "In progress"],
  [43, 39, "Todo"],
  [50, null, "Todo"],
  [51, 50, "Todo"],
  [52, 50, "Done"],
];

function board(t, rows = DAY) {
  const p = project(t);
  seed(p, rows);
  const build = (...args) => p.runScript(join(scripts, "build.mjs"), args);
  const flags = ["--owner", "acme", "--project", "7"];
  return {
    ...p,
    build,
    start: (...scope) => build("start", ...flags, ...scope),
    next: () => build("next", ...flags),
    show: () => build("show"),
    stop: () => build("stop"),
    line: (...args) => build("line", ...args),
  };
}

// Puts the rows on the board and in the repository: [number, parent, status].
function seed(p, rows) {
  p.patchState((s) => {
    s.issues = rows.map(([number, parent, status]) => issue(number, parent, status === "Done" && parent ? { state: "CLOSED" } : {}));
    s.projects[0].items = rows.map(([number, , status]) => ({ id: `PVTI_${number}`, url: `https://github.com/acme/widgets/issues/${number}`, status }));
  });
}

// Replaces the rows on the board only, leaving the issues in the repository as they are.
function seed2(p, rows) {
  p.patchState((s) => (s.projects[0].items = rows.map(([number, , status]) => ({ id: `PVTI_${number}`, url: `https://github.com/acme/widgets/issues/${number}`, status }))));
}

const numbers = (list) => list.map((x) => x.number);

test("after the owner says build everything, the status file records a running build with that scope", (t) => {
  const p = board(t);
  const json = p.ok(p.start("--everything"));
  assert.equal(json.running, true);
  assert.deepEqual(p.status().build.scope, { everything: true });
  assert.ok(p.status().build.startedAt);
  // The rest of the status file is untouched.
  assert.equal(p.status().coderCount, 1);
});

test("build spec and build ticket record the specs and tickets the owner named", (t) => {
  const specs = board(t);
  specs.ok(specs.start("--specs", "50"));
  assert.deepEqual(specs.status().build.scope, { specs: [50] });

  const tickets = board(t);
  tickets.ok(tickets.start("--tickets", "43,41"));
  assert.deepEqual(tickets.status().build.scope, { tickets: [41, 43] });
});

test("show in a later process reports the recorded build, and says there is none before one starts", (t) => {
  const p = board(t);
  assert.deepEqual(p.ok(p.show()), { running: false });
  p.ok(p.start("--specs", "39,50"));
  const shown = p.ok(p.show());
  assert.equal(shown.running, true);
  assert.deepEqual(shown.build.scope, { specs: [39, 50] });
});

test("next lists every Todo ticket in the build's scope in number order, and never a spec", (t) => {
  const p = board(t);
  p.ok(p.start("--everything"));
  const json = p.ok(p.next());
  assert.equal(json.running, true);
  assert.equal(json.complete, false);
  assert.deepEqual(numbers(json.todo), [41, 43, 51]);
  assert.match(json.dispatch, /dispatch\.mjs check/);
});

test("a build lists every ticket in its scope that has no QA choice, to ask the owner for all at once", (t) => {
  const p = board(t);
  p.ok(p.merge("set-qa", "--issues", "43", "--qa", "off"));
  // #52 is Done, and #41, #42 and #51 have no choice.
  assert.deepEqual(numbers(p.ok(p.start("--everything")).noQaChoice), [41, 42, 51]);
  p.ok(p.merge("set-qa", "--issues", "41,42,51", "--qa", "on"));
  assert.deepEqual(p.ok(p.next()).noQaChoice, []);
});

test("a ticket outside the build's scope is not listed", (t) => {
  const spec = board(t);
  spec.ok(spec.start("--specs", "50"));
  assert.deepEqual(numbers(spec.ok(spec.next()).todo), [51]);

  const named = board(t);
  named.ok(named.start("--tickets", "43"));
  assert.deepEqual(numbers(named.ok(named.next()).todo), [43]);
});

test("build everything includes a ticket added to Todo after the build started", (t) => {
  const p = board(t);
  p.ok(p.start("--everything"));
  assert.deepEqual(numbers(p.ok(p.next()).todo), [41, 43, 51]);
  seed(p, [...DAY, [60, 50, "Todo"], [61, 39, "Todo"]]);
  assert.deepEqual(numbers(p.ok(p.next()).todo), [41, 43, 51, 60, 61]);
});

test("a named build takes a ticket added later to a named spec, and none outside its scope", (t) => {
  const named = board(t);
  named.ok(named.start("--specs", "39"));
  seed(named, [...DAY, [60, 39, "Todo"], [61, 50, "Todo"]]);
  assert.deepEqual(numbers(named.ok(named.next()).todo), [41, 43, 60]);

  const tickets = board(t);
  tickets.ok(tickets.start("--tickets", "41"));
  seed(tickets, [...DAY, [60, 39, "Todo"]]);
  assert.deepEqual(numbers(tickets.ok(tickets.next()).todo), [41]);
});

test("a spec still being published, or an issue that is no sub-issue, is no ticket: nothing is dispatched on it and it can't be named", (t) => {
  // #70 is a spec whose tickets aren't created yet, #71 a standalone issue.
  const p = board(t, [...DAY, [70, null, "Todo"], [71, null, "Todo"]]);
  p.ok(p.start("--everything"));
  assert.deepEqual(numbers(p.ok(p.next()).todo), [41, 43, 51]);
  assert.ok(!p.ok(p.next()).tickets.some((x) => [70, 71].includes(x.number)));
  p.ok(p.stop());
  for (const n of ["70", "71"]) {
    const r = p.start("--tickets", n);
    assert.equal(r.code, 4);
    assert.match(r.stderr, new RegExp(`#${n} isn't a ticket`));
  }
});

test("a standalone issue left open does not keep a build from completing", (t) => {
  const p = board(t, [[39, null, "Done"], [41, 39, "Todo"], [71, null, "Todo"]]);
  p.ok(p.start("--everything"));
  seed(p, [[39, null, "Done"], [41, 39, "Done"], [71, null, "Todo"]]);
  assert.equal(p.ok(p.next()).complete, true);
});

test("another repository's cards on a shared board are left out: they neither break the build nor lend their status", (t) => {
  const p = board(t);
  // #99 has no issue in this repository; #42 here is In progress, but the other repository's #42 is Done.
  p.patchState((s) => {
    s.projects[0].items.push(
      { id: "PVTI_x99", url: "https://github.com/other/thing/issues/99", status: "Todo", repository: "other/thing" },
      { id: "PVTI_x42", url: "https://github.com/other/thing/issues/42", status: "Done", repository: "other/thing" },
      { id: "PVTI_x41", url: "https://github.com/other/thing/issues/41", status: "In review", repository: "other/thing" },
    );
  });
  p.ok(p.start("--everything"));
  const json = p.ok(p.next());
  assert.deepEqual(numbers(json.todo), [41, 43, 51]);
  assert.deepEqual(json.tickets.filter((x) => x.number === 42).map((x) => x.status), ["In progress"]);
  assert.equal(json.tickets.filter((x) => x.number === 41).length, 1);
});

test("a ticket that has left Todo is not listed again", (t) => {
  const p = board(t);
  p.ok(p.start("--everything"));
  seed(p, DAY.map(([n, parent, status]) => [n, parent, n === 41 ? "In review" : status]));
  assert.deepEqual(numbers(p.ok(p.next()).todo), [43, 51]);
});

test("after a restart, next lists the build's tickets in progress, review or QA that no agent is working on, with their pull request", (t) => {
  const p = board(t, [
    [39, null, "Todo"],
    [41, 39, "In progress"],
    [42, 39, "In review"],
    [43, 39, "In QA"],
    [44, 39, "Blocked"],
    [45, 39, "Todo"],
    [46, 39, "In progress"],
    [50, null, "Todo"],
    [51, 50, "In review"],
  ]);
  p.patchState((s) => {
    s.issues.find((i) => i.number === 42).closedBy = [{ number: 80, state: "OPEN", url: "https://github.com/acme/widgets/pull/80" }];
    s.issues.find((i) => i.number === 43).closedBy = [{ number: 81, state: "OPEN", url: "https://github.com/acme/widgets/pull/81" }];
  });
  // Coder-1 is still on #41, so it is not unattended.
  p.ok(p.start("--specs", "39"));
  const json = p.ok(p.next());
  assert.deepEqual(json.resume.map((x) => [x.number, x.status, x.pr]), [[42, "In review", 80], [43, "In QA", 81], [46, "In progress", null]]);
  assert.deepEqual(numbers(json.todo), [45]);
  assert.match(json.resumeHow, /review\.mjs next/);
});

const later = () => new Date(Date.now() + 60_000).toISOString();
const mergedPr = (number, mergedAt) => [{ number, state: "MERGED", url: `https://github.com/acme/widgets/pull/${number}`, mergedAt }];

test("when every ticket in the scope is Done the build is over: a summary is given and the status file no longer shows it", (t) => {
  const p = board(t);
  p.ok(p.start("--specs", "50"));
  p.patchState((s) => {
    const done = s.issues.find((i) => i.number === 51);
    done.state = "CLOSED";
    done.closedBy = mergedPr(70, later());
    s.issues.find((i) => i.number === 52).closedBy = mergedPr(71, later());
    s.projects[0].items.find((i) => i.id === "PVTI_51").status = "Done";
  });
  const json = p.ok(p.next());
  assert.equal(json.complete, true);
  assert.equal(json.running, false);
  assert.deepEqual(numbers(json.merged), [51, 52]);
  assert.match(json.summary, /#51 Ticket 51 \(pull request #70\)/);
  assert.match(json.summary, /#52 Ticket 52 \(pull request #71\)/);
  assert.equal(p.status().build, undefined);
  assert.deepEqual(p.ok(p.show()), { running: false });
});

test("the summary counts only what merged during the build, not the Done tickets the board already had", (t) => {
  // #39's tickets: #80 and #81 merged before the build, #82 was closed as not planned (Done, no pull
  // request), and #41 and #43 merge while it runs.
  const rows = [[39, null, "Todo"], [80, 39, "Done"], [81, 39, "Done"], [82, 39, "Done"], [41, 39, "Todo"], [43, 39, "Todo"]];
  const p = board(t, rows);
  p.patchState((s) => {
    s.issues.find((i) => i.number === 80).closedBy = mergedPr(90, "2020-01-01T00:00:00.000Z");
    s.issues.find((i) => i.number === 81).closedBy = mergedPr(91, "2020-02-01T00:00:00.000Z");
    s.issues.find((i) => i.number === 82).state = "CLOSED";
  });
  p.ok(p.start("--everything"));
  assert.deepEqual(numbers(p.ok(p.next()).todo), [41, 43]);
  p.patchState((s) => {
    for (const [number, pr] of [[41, 92], [43, 93]]) {
      const issue = s.issues.find((i) => i.number === number);
      issue.state = "CLOSED";
      issue.closedBy = mergedPr(pr, later());
    }
    for (const id of ["PVTI_41", "PVTI_43"]) s.projects[0].items.find((i) => i.id === id).status = "Done";
  });
  const json = p.ok(p.next());
  assert.equal(json.complete, true);
  assert.deepEqual(numbers(json.merged), [41, 43]);
  assert.match(json.summary, /^Build done: 2 tickets merged\./);
  assert.equal(json.summary.split("\n").length, 3);
  assert.doesNotMatch(json.summary, /#80|#81|#82/);
});

test("a build with a ticket still in progress is not over", (t) => {
  const p = board(t);
  p.ok(p.start("--specs", "39"));
  seed(p, DAY.map(([n, parent, status]) => [n, parent, parent === 39 && n !== 42 ? "Done" : status]));
  const json = p.ok(p.next());
  assert.equal(json.complete, false);
  assert.deepEqual(json.todo, []);
  assert.ok(p.status().build);
});

test("a board longer than one page of items is read whole, so no ticket is missed", (t) => {
  const rows = [[39, null, "Done"], [41, 39, "Done"]];
  for (let n = 100; n < 640; n++) rows.push([n, 39, "Done"]);
  rows.push([700, 39, "Todo"]);
  const everything = board(t, rows);
  everything.ok(everything.start("--everything"));
  assert.deepEqual(numbers(everything.ok(everything.next()).todo), [700]);

  const named = board(t, rows);
  named.ok(named.start("--tickets", "700"));
  assert.deepEqual(numbers(named.ok(named.next()).todo), [700]);
});

test("a build whose tickets can't be found on the board is not declared complete", (t) => {
  const p = board(t);
  p.ok(p.start("--tickets", "41"));
  seed2(p, []);
  const json = p.ok(p.next());
  assert.equal(json.complete, false);
  assert.ok(p.status().build);
});

test("after the owner stops the build nothing is listed for it and the status file no longer shows it", (t) => {
  const p = board(t);
  p.ok(p.start("--everything"));
  const stopped = p.ok(p.stop());
  assert.equal(stopped.stopped, true);
  assert.equal(p.status().build, undefined);
  const json = p.ok(p.next());
  assert.equal(json.running, false);
  assert.deepEqual(json.todo, []);
  assert.deepEqual(p.ok(p.show()), { running: false });
  assert.equal(p.ok(p.stop()).stopped, false);
});

test("start refuses a second build while one runs, and keeps the first", (t) => {
  const p = board(t);
  p.ok(p.start("--tickets", "41"));
  const again = p.start("--everything");
  assert.equal(again.code, 4);
  assert.match(again.stderr, /already running/);
  assert.deepEqual(p.status().build.scope, { tickets: [41] });
});

test("start refuses what can't be built, and records nothing", (t) => {
  const p = board(t);
  for (const [args, reason] of [
    [["--tickets", "39"], /#39 is a spec/],
    [["--tickets", "99"], /#99 isn't a ticket on the board/],
    [["--specs", "41"], /#41 isn't a spec/],
    [["--specs", "99"], /#99 isn't a spec on the board/],
    [["--everything", "--specs", "39"], /one of/],
    [[], /one of/],
    [["--specs", "x"], /usage/],
  ]) {
    const r = p.start(...args);
    assert.notEqual(r.code, 0, args.join(" "));
    assert.match(r.stderr, reason);
    assert.equal(p.status().build, undefined);
  }
});

test("start refuses a build with nothing left to do", (t) => {
  const p = board(t, [[39, null, "Done"], [41, 39, "Done"]]);
  const r = p.start("--everything");
  assert.equal(r.code, 4);
  assert.match(r.stderr, /nothing to build/);
  assert.equal(p.status().build, undefined);
});

test("line gives one line for a move of a ticket in the build, and none for a ticket outside it or with no build", (t) => {
  const p = board(t);
  assert.deepEqual(p.ok(p.line("--issue", "41", "--move", "dispatched", "--by", "coder-3")), { post: null });

  p.ok(p.start("--specs", "39"));
  assert.equal(p.ok(p.line("--issue", "41", "--move", "dispatched", "--by", "coder-3")).post, "#41 Ticket 41: dispatched to coder-3.");
  assert.equal(p.ok(p.line("--issue", "41", "--move", "blocked", "--reason", "waits on the owner's answer")).post, "#41 Ticket 41: blocked, waits on the owner's answer.");
  assert.deepEqual(p.ok(p.line("--issue", "51", "--move", "dispatched", "--by", "coder-3")), { post: null });
});

test("line follows the scope: everything covers any ticket, named tickets only theirs", (t) => {
  const all = board(t);
  all.ok(all.start("--everything"));
  assert.match(all.ok(all.line("--issue", "51", "--move", "dispatched", "--by", "coder-2")).post, /#51/);

  const named = board(t);
  named.ok(named.start("--tickets", "43"));
  assert.match(named.ok(named.line("--issue", "43", "--move", "dispatched", "--by", "coder-2")).post, /#43/);
  assert.deepEqual(named.ok(named.line("--issue", "41", "--move", "dispatched", "--by", "coder-2")), { post: null });
});

test("line has no move for what already posts: the pull request opening, review and QA passing, the merge", (t) => {
  const p = board(t);
  p.ok(p.start("--everything"));
  for (const move of ["opened", "review-passed", "qa-passed", "merged"]) assert.equal(p.line("--issue", "41", "--move", move, "--pr", "60").code, 1, move);
});

test("line refuses an unknown move and a bare @name in a reason", (t) => {
  const p = board(t);
  p.ok(p.start("--everything"));
  assert.equal(p.line("--issue", "41", "--move", "flew").code, 1);
  const r = p.line("--issue", "41", "--move", "blocked", "--reason", "ask @owner");
  assert.equal(r.code, 4);
  assert.match(r.stderr, /@name/);
});

const until = (p, ...args) => p.build("until", ...args);
// The same, running beside the test, for what happens while it waits.
function waitingCheck(t, p, ...args) {
  const child = spawn(process.execPath, [join(scripts, "build.mjs"), "until", ...args], { cwd: p.repo, env: { ...process.env, ...p.ghEnv } });
  t.after(() => child.kill());
  let stdout = "";
  child.stdout.on("data", (d) => (stdout += d));
  return new Promise((resolve) => child.on("close", () => resolve(JSON.parse(stdout))));
}
const schedule = (p) => JSON.parse(readFileSync(join(p.repo, ".cistack", "build-check.json"), "utf8"));
const scheduled = async (p, not) => {
  for (let i = 0; i < 400; i++) {
    const at = existsSync(join(p.repo, ".cistack", "build-check.json")) && schedule(p);
    if (at && at.id && at.id !== not) return at;
    await sleep(25);
  }
  assert.fail("no check was scheduled");
};

test("with no build running no check is scheduled", (t) => {
  const p = board(t);
  assert.deepEqual(p.ok(until(p)), { running: false, due: false });
  assert.equal(existsSync(join(p.repo, ".cistack", "build-check.json")), false);
});

test("while a build runs the check is scheduled 5 minutes ahead, and stopping the build ends it", async (t) => {
  const p = board(t);
  p.ok(p.start("--everything"));
  const before = Date.now();
  const check = waitingCheck(t, p);
  const { dueAt } = await scheduled(p);
  const ahead = Date.parse(dueAt) - before;
  assert.ok(ahead > 299_000 && ahead < 310_000, String(ahead));
  p.ok(p.stop());
  assert.deepEqual(await check, { running: false, due: false });
});

test("the scheduled check comes due, and says what to do", (t) => {
  const p = board(t);
  p.ok(p.start("--everything"));
  const before = Date.now();
  const json = p.ok(until(p, "--seconds", "1"));
  assert.ok(Date.now() - before >= 1000);
  assert.equal(json.due, true);
  assert.equal(json.running, true);
  assert.match(json.check, /Hand-merge check/);
});

test("scheduling again takes over the pending check without putting it off, so only one runs", async (t) => {
  const p = board(t);
  p.ok(p.start("--everything"));
  const first = waitingCheck(t, p);
  const earlier = await scheduled(p);
  const second = waitingCheck(t, p);
  const later = await scheduled(p, earlier.id);
  assert.equal(later.dueAt, earlier.dueAt);
  assert.deepEqual(await first, { running: true, due: false, superseded: true });
  p.ok(p.stop());
  await second;
});

test("after a restart a check that is overdue is scheduled afresh: wake-up has just looked", (t) => {
  const p = board(t);
  p.ok(p.start("--everything"));
  writeFileSync(join(p.repo, ".cistack", "build-check.json"), JSON.stringify({ id: "gone", dueAt: "2020-01-01T00:00:00.000Z" }));
  const before = Date.now();
  assert.equal(p.ok(until(p, "--seconds", "1")).due, true);
  assert.ok(Date.now() - before >= 1000);
});

test("a running build says how its check is scheduled, on either engine", (t) => {
  const p = board(t);
  assert.match(p.ok(p.start("--everything")).schedule, /build\.mjs until.*in the background/);
  put(p.repo, ".cistack/engine.json", JSON.stringify({ engine: "codex" }));
  assert.match(p.ok(p.next()).schedule, /supervisor/);
});
