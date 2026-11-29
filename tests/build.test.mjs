import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { project, scripts } from "./fakes/project.mjs";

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

test("a ticket that has left Todo is not listed again", (t) => {
  const p = board(t);
  p.ok(p.start("--everything"));
  seed(p, DAY.map(([n, parent, status]) => [n, parent, n === 41 ? "In review" : status]));
  assert.deepEqual(numbers(p.ok(p.next()).todo), [43, 51]);
});

test("when every ticket in the scope is Done the build is over: a summary is given and the status file no longer shows it", (t) => {
  const p = board(t);
  p.ok(p.start("--specs", "50"));
  p.patchState((s) => {
    const done = s.issues.find((i) => i.number === 51);
    done.state = "CLOSED";
    done.closedBy = [{ number: 70, state: "MERGED", url: "https://github.com/acme/widgets/pull/70" }];
    s.issues.find((i) => i.number === 52).closedBy = [{ number: 71, state: "MERGED", url: "https://github.com/acme/widgets/pull/71" }];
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

test("a build with a ticket still in progress is not over", (t) => {
  const p = board(t);
  p.ok(p.start("--specs", "39"));
  seed(p, DAY.map(([n, parent, status]) => [n, parent, parent === 39 && n !== 42 ? "Done" : status]));
  const json = p.ok(p.next());
  assert.equal(json.complete, false);
  assert.deepEqual(json.todo, []);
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
