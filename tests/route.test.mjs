import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, "../scripts/route.mjs");
const fakeGh = resolve(here, "fakes/gh.mjs");
const waitScript = resolve(here, "../scripts/wait.mjs");

const CHANNEL = "1000";
// The spec #39 and its ticket #41, each with a thread.
const SPEC_THREAD = "3900";
const TICKET_THREAD = "4100";

const issues = [
  { number: 39, title: "Spec: exports", state: "OPEN", parent: null, blockedBy: [], closedBy: [], subIssues: 2 },
  { number: 41, title: "Export button", state: "OPEN", parent: 39, blockedBy: [], closedBy: [] },
];

const coder = (over = {}) => ({ name: "coder-2", role: "coder", issue: 41, worktree: "/work/ticket-41", branch: "ticket/41-export-button", ...over });

// A target project with a Discord channel, threads for #39 and #41, and a fake gh.
function project(t, { agents = [coder()], status = {}, gh = {} } = {}) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "cistack-route-")));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  mkdirSync(join(repo, ".cistack"));
  writeFileSync(join(repo, ".cistack/discord.json"), JSON.stringify({ channelId: CHANNEL, webhooks: {} }));
  writeFileSync(join(repo, ".cistack/status.json"), JSON.stringify({ threads: { 39: SPEC_THREAD, 41: TICKET_THREAD }, agents, ...status }));
  const statePath = join(repo, "gh.json");
  writeFileSync(statePath, JSON.stringify({ calls: [], repo: "acme/widgets", issues, ...gh }));

  function run(args) {
    const r = spawnSync(process.execPath, [script, ...args], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, CISTACK_GH: `${process.execPath} ${fakeGh}`, FAKE_GH_STATE: statePath },
    });
    return { code: r.status, stderr: r.stderr, json: r.status === 0 ? JSON.parse(r.stdout) : null };
  }
  const ok = (result) => {
    assert.equal(result.code, 0, result.stderr);
    return result.json;
  };

  let messages = 0;
  const file = join(repo, "message.txt");
  // The coordinator writes the owner's message to a file, which the script is given.
  const send = (chat, text, id = String(++messages)) => {
    writeFileSync(file, text);
    return ok(run(["message", "--chat", chat, "--message", id, "--file", file]));
  };

  return {
    repo,
    run,
    ok,
    send,
    ticket: (text, id) => send(TICKET_THREAD, text, id),
    messageLeft: () => existsSync(file),
    status: () => JSON.parse(readFileSync(join(repo, ".cistack/status.json"), "utf8")),
    ghCalls: () => JSON.parse(readFileSync(statePath, "utf8")).calls,
  };
}

test("a message without a role in a ticket thread goes to the coder working on that ticket, with a 👀", (t) => {
  const p = project(t);
  const json = p.ticket("Use semicolons in the CSV.\nNot commas.");
  assert.equal(json.to, "coder");
  assert.equal(json.issue, 41);
  assert.equal(json.deliver, "send");
  assert.equal(json.agent, "coder-2");
  assert.equal(json.react, "👀");
  assert.match(json.text, /owner wrote/);
  assert.ok(json.text.includes("> Use semicolons in the CSV.\n> Not commas."), json.text);
  assert.equal(p.messageLeft(), false, "the script removes the message's file");
});

for (const [name, chat] of [
  ["the project channel", CHANNEL],
  ["a spec thread", SPEC_THREAD],
  ["a thread the status file doesn't map, such as a grilling thread", "7777"],
]) {
  test(`a message in ${name} is the coordinator's own, even when it starts with a role`, (t) => {
    const p = project(t);
    for (const text of ["Where are we?", "@qa check the totals", "@coordinator what do you think?"]) {
      const json = p.send(chat, text);
      assert.equal(json.to, "coordinator", `${name}: ${text}`);
      assert.equal(json.react, undefined);
      assert.equal(json.deliver, undefined);
    }
    assert.equal(p.status().held, undefined);
  });
}

const qaRun = { name: "qa-1", role: "qa", issue: 41, pr: 60, head: "a".repeat(40), worktree: "/tmp/qa/pr-60", lockfiles: [] };
const reviewerRun = { name: "reviewer-1", role: "reviewer", issue: 41 };

for (const [name, agents, role, agent] of [
  ["QA while it runs", [coder(), qaRun], "qa", "qa-1"],
  ["the reviewer while it reviews", [coder(), reviewerRun], "reviewer", "reviewer-1"],
  ["the coder, not another ticket's agents", [coder(), coder({ name: "coder-3", issue: 42 }), { ...qaRun, issue: 42 }], "coder", "coder-2"],
]) {
  test(`a message without a role goes to the role active on the ticket: ${name}`, (t) => {
    const p = project(t, { agents });
    const json = p.ticket("How far are you?");
    assert.deepEqual([json.to, json.agent, json.deliver], [role, agent, "send"]);
  });
}

test("a message without a role on a ticket nobody is working on is the coordinator's", (t) => {
  const p = project(t, { agents: [coder({ issue: 42 })] });
  assert.equal(p.ticket("Is this still planned?").to, "coordinator");
});

for (const [text, role, agent] of [
  ["@coder-2 use semicolons", "coder", "coder-2"],
  ["@coder use semicolons", "coder", "coder-2"],
  ["@Coder-2, use semicolons", "coder", "coder-2"],
  ["@qa: check an empty report too", "qa", "qa-1"],
  ["  @reviewer\nlook at the escaping", "reviewer", "reviewer-1"],
]) {
  test(`${JSON.stringify(text)} reaches the ${role} on the ticket`, (t) => {
    const p = project(t, { agents: [coder(), reviewerRun, qaRun] });
    const json = p.ticket(text);
    assert.deepEqual([json.to, json.agent, json.deliver, json.react], [role, agent, "send", "👀"]);
    assert.ok(json.text.includes(`> ${text.trim().split("\n")[0]}`), json.text);
  });
}

test("@coordinator in a ticket thread is the coordinator's", (t) => {
  const p = project(t, { agents: [coder()] });
  assert.equal(p.ticket("@coordinator stop that coder").to, "coordinator");
});

test("only a role at the start of a message addresses it", (t) => {
  const p = project(t, { agents: [coder()] });
  for (const text of ["ask @qa about it", "@qa-team please look", "@someone hello"]) assert.equal(p.ticket(text).to, "coder", text);
});

for (const [text, role] of [
  ["@reviewer look at the escaping", "reviewer"],
  ["@qa check an empty report", "qa"],
]) {
  test(`${JSON.stringify(text)} is held while no ${role} is running`, (t) => {
    const p = project(t);
    const json = p.ticket(text, "8001");
    assert.deepEqual([json.to, json.issue, json.deliver, json.react], [role, 41, "hold", "👀"]);
    assert.equal(json.agent, undefined);
    assert.equal(json.text, undefined, "nothing is sent to anyone");
    assert.match(json.say, new RegExp(`next ${role}`, "i"));
    assert.deepEqual(p.status().held, [{ issue: 41, role, message: "8001", words: text }]);
    assert.deepEqual(p.status().agents, [coder()], "the rest of the status is kept");
    assert.deepEqual(p.status().threads, { 39: SPEC_THREAD, 41: TICKET_THREAD });
  });
}

test("a message for a coder is held when the ticket has none", (t) => {
  const p = project(t, { agents: [] });
  const json = p.ticket("@coder-2 use semicolons");
  assert.deepEqual([json.to, json.deliver], ["coder", "hold"]);
  assert.equal(p.status().held.length, 1);
});

test("routing the same message again holds it once", (t) => {
  const p = project(t);
  p.ticket("@qa check an empty report", "8001");
  p.ticket("@qa check an empty report", "8001");
  p.ticket("@qa and a full one", "8002");
  assert.deepEqual(p.status().held.map((h) => h.message), ["8001", "8002"]);
});

test("a role named in the thread of a ticket that is closed is the coordinator's: no agent of its will start", (t) => {
  const p = project(t, { agents: [], gh: { issues: [issues[0], { ...issues[1], state: "CLOSED" }] } });
  const json = p.ticket("@qa check the export again");
  assert.equal(json.to, "coordinator");
  assert.match(json.why, /#41 is closed/);
  assert.equal(p.status().held, undefined);
});

test("a coder's name that isn't the ticket's coder still reaches the ticket's coder, and says so", (t) => {
  const p = project(t, { agents: [coder({ name: "coder-5" }), coder({ name: "coder-2", issue: 42 })] });
  const json = p.ticket("@coder-2 use semicolons");
  assert.deepEqual([json.agent, json.deliver], ["coder-5", "send"]);
  assert.match(json.say, /coder-5 is #41's coder, not coder-2/);
  assert.equal(p.ticket("@coder-5 thanks").say, undefined);
});

const startReviewer = (p) => p.run(["start", "--issue", "41", "--role", "reviewer"]);
const stopReviewer = (p) => p.ok(p.run(["stop", "--issue", "41", "--role", "reviewer"]));

test("a held message reaches the next reviewer started, which then receives the thread's messages", (t) => {
  const p = project(t);
  p.ticket("@reviewer look at the escaping\nof quotes");
  p.ticket("@qa check an empty report");

  const first = p.ok(startReviewer(p));
  assert.equal(first.name, "reviewer-1");
  assert.match(first.add, /## From the owner/);
  assert.ok(first.add.includes("> @reviewer look at the escaping\n> of quotes"), first.add);
  assert.doesNotMatch(first.add, /empty report/);
  assert.deepEqual(p.status().agents.map(({ name, role, issue }) => [name, role, issue]), [["coder-2", "coder", 41], ["reviewer-1", "reviewer", 41]]);
  assert.deepEqual(p.status().held.map((h) => h.role), ["qa"]);

  const json = p.ticket("@reviewer and the commas");
  assert.deepEqual([json.deliver, json.agent], ["send", "reviewer-1"]);
  assert.equal(p.ticket("how is it going?").agent, "reviewer-1");
});

test("between rounds there is no reviewer, and each new one has a name of its own", (t) => {
  const p = project(t);
  p.ok(startReviewer(p));
  stopReviewer(p);
  assert.deepEqual(p.status().agents, [coder()]);
  assert.equal(p.ticket("how is it going?").agent, "coder-2");
  assert.equal(p.ticket("@reviewer look again").deliver, "hold");
  const second = p.ok(startReviewer(p));
  assert.equal(second.name, "reviewer-2");
  assert.match(second.add, /look again/);
});

test("starting a reviewer takes the place of one still recorded, and adds nothing when nothing is held", (t) => {
  const p = project(t);
  p.ok(startReviewer(p));
  const json = p.ok(startReviewer(p));
  assert.equal(json.add, undefined);
  assert.deepEqual(p.status().agents.map((a) => a.name), ["coder-2", "reviewer-2"]);
  stopReviewer(p);
  stopReviewer(p);
  assert.deepEqual(p.status().agents, [coder()]);
});

test("start and stop are only for the reviewer: the other roles' scripts record them", (t) => {
  const p = project(t);
  for (const args of [["start", "--issue", "41", "--role", "qa"], ["start", "--issue", "x", "--role", "reviewer"], ["stop", "--role", "reviewer"], ["start", "--role", "teacher"], ["stop", "--role", "qa"]]) {
    const { code, stderr } = p.run(args);
    assert.equal(code, 1, args.join(" "));
    assert.match(stderr, /usage/);
  }
  assert.deepEqual(p.status().agents, [coder()]);
});

test("a missing or empty message file is a usage error, and routes nothing", (t) => {
  const p = project(t);
  const args = (file) => ["message", "--chat", TICKET_THREAD, "--message", "8001", "--file", file];
  const missing = p.run(args(join(p.repo, "nothing.txt")));
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /^Can't read /);
  writeFileSync(join(p.repo, "empty.txt"), " \n");
  const empty = p.run(args(join(p.repo, "empty.txt")));
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /empty/);
});

test("when GitHub can't say whether the ticket is open, nothing is held and the message file stays", (t) => {
  const p = project(t, { gh: { error: "scope" } });
  writeFileSync(join(p.repo, "message.txt"), "@qa check an empty report");
  const { code } = p.run(["message", "--chat", TICKET_THREAD, "--message", "8001", "--file", join(p.repo, "message.txt")]);
  assert.notEqual(code, 0);
  assert.equal(p.messageLeft(), true);
  assert.equal(p.status().held, undefined);
});

test("messages given to a reviewer that ends without a verdict are held for the next one", (t) => {
  const p = project(t);
  p.ticket("@reviewer look at the escaping", "8001");
  p.ok(startReviewer(p));
  stopReviewer(p);
  p.ticket("@reviewer and the commas", "8002");
  assert.deepEqual(p.status().held.map((h) => h.message), ["8001", "8002"]);
  assert.match(p.ok(startReviewer(p)).add, /> @reviewer look at the escaping\n\n> @reviewer and the commas$/);
  // The same when a new reviewer takes the place of one still recorded.
  assert.match(p.ok(startReviewer(p)).add, /escaping/);
});

// The advisor is the session's, not a ticket's: the owner can name it in any thread or the
// project channel, and one stays running once started.
const advisorRun = { name: "advisor", role: "advisor" };
const ask = "@advisor is CSV the right format?";

for (const [name, chat, where, thread] of [
  ["a ticket's thread", TICKET_THREAD, /#41/, TICKET_THREAD],
  ["a spec's thread", SPEC_THREAD, /#39/, SPEC_THREAD],
  ["a grilling thread", "7777", /thread/, "7777"],
  ["the project channel", CHANNEL, /project channel/, null],
]) {
  test(`${JSON.stringify(ask)} in ${name} starts the advisor when none is running, and says where to answer`, (t) => {
    const p = project(t);
    const json = p.send(chat, ask, "8001");
    assert.deepEqual([json.to, json.deliver, json.agent, json.react, json.model], ["advisor", "start", "advisor", "👀", "fable"]);
    assert.ok(json.text.includes(`> ${ask}`), json.text);
    assert.match(json.text, where);
    assert.match(json.text, /discord\.mjs" say --as advisor --name advisor/);
    if (thread) assert.ok(json.text.includes(`--thread ${thread}`), json.text);
    else assert.doesNotMatch(json.text, /--thread/);
    assert.deepEqual(p.status().agents, [coder(), advisorRun]);
    assert.equal(p.status().held, undefined, "nothing is held: the advisor starts now");
  });
}

test("a message for the advisor goes to the one already running, which is not started twice", (t) => {
  const p = project(t);
  p.ticket(ask, "8001");
  const json = p.send(SPEC_THREAD, "@advisor and the headers?", "8002");
  assert.deepEqual([json.deliver, json.agent, json.react, json.model], ["send", "advisor", "👀", undefined]);
  assert.match(json.text, /#39/, "it says which thread to answer in");
  assert.deepEqual(p.status().agents, [coder(), advisorRun]);
});

test("the advisor starts on the model the owner chose for it", (t) => {
  const p = project(t);
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ models: { advisor: "opus" } }));
  assert.equal(p.ticket(ask).model, "opus");
});

test("the advisor starts on its Codex model when Codex is the running engine", (t) => {
  const p = project(t);
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ models: { advisor: "opus" }, codexModels: { advisor: "gpt-5.6-terra" } }));
  writeFileSync(join(p.repo, ".cistack/engine.json"), JSON.stringify({ engine: "codex" }));
  assert.equal(p.ticket(ask).model, "gpt-5.6-terra");
});

test("a message without a role never goes to the advisor, even while it runs", (t) => {
  const p = project(t, { agents: [coder(), advisorRun] });
  assert.equal(p.ticket("How far are you?").agent, "coder-2");
  const bare = project(t, { agents: [advisorRun] });
  assert.equal(bare.ticket("How far are you?").to, "coordinator");
});

test("the advisor is reached in the thread of a closed ticket too", (t) => {
  const p = project(t, { agents: [], gh: { issues: [issues[0], { ...issues[1], state: "CLOSED" }] } });
  assert.equal(p.ticket(ask).deliver, "start");
});

test("the advisor's reply goes where the owner asked: its brief carries only that thread", (t) => {
  const p = project(t);
  const first = p.ticket(ask, "8001");
  assert.ok(first.text.includes(`--thread ${TICKET_THREAD}`));
  const second = p.send(CHANNEL, "@advisor what about the export?", "8002");
  assert.doesNotMatch(second.text, new RegExp(TICKET_THREAD));
});

// "Ask the advisor", said in the terminal, and the coordinator's own consult once the owner
// has said yes. Neither has a message to react to.
const advise = (p, args, text) => {
  writeFileSync(join(p.repo, "ask.txt"), text);
  return p.run(["advisor", "--file", join(p.repo, "ask.txt"), ...args]);
};

test("the owner's ask in the terminal starts the advisor, and it answers the coordinator, not a thread", (t) => {
  const p = project(t);
  const json = p.ok(advise(p, ["--from", "owner"], "Should we split this spec?"));
  assert.deepEqual([json.to, json.deliver, json.agent, json.model, json.react], ["advisor", "start", "advisor", "fable", undefined]);
  assert.ok(json.text.includes("> Should we split this spec?"), json.text);
  assert.match(json.text, /terminal/);
  assert.doesNotMatch(json.text, /discord\.mjs/);
  assert.deepEqual(p.status().agents, [coder(), advisorRun]);
});

test("the coordinator's consult, after the owner said yes, says so and names the thread to answer in", (t) => {
  const p = project(t, { agents: [coder(), advisorRun] });
  const json = p.ok(advise(p, ["--from", "coordinator", "--chat", TICKET_THREAD], "Round 3 of PR 60: the coder and reviewer disagree about quoting."));
  assert.deepEqual([json.deliver, json.agent], ["send", "advisor"]);
  assert.match(json.text, /coordinator asks/i);
  assert.match(json.text, /owner said yes/i);
  assert.ok(json.text.includes(`--thread ${TICKET_THREAD}`), json.text);
  assert.ok(json.text.includes("> Round 3 of PR 60"), json.text);
});

test("every advisor message says the advisor advises whoever asked and directs nobody", (t) => {
  const p = project(t);
  assert.match(p.ticket(ask).text, /never tell another role what to do/i);
});

test("the advisor ask removes its message file, and refuses a missing file or a bad sender", (t) => {
  const p = project(t);
  advise(p, ["--from", "owner"], "hello");
  assert.equal(existsSync(join(p.repo, "ask.txt")), false);
  assert.equal(advise(p, ["--from", "someone"], "hello").code, 1);
  assert.equal(p.run(["advisor", "--from", "owner", "--file", join(p.repo, "nothing.txt")]).code, 1);
});

test("an advisor that can't be reached is dropped with stop, so the next message starts a new one", (t) => {
  const p = project(t);
  p.ticket(ask, "8001");
  p.ok(p.run(["stop", "--role", "advisor"]));
  assert.deepEqual(p.status().agents, [coder()]);
  assert.equal(p.ticket(ask, "8002").deliver, "start");
});

// The teacher is the session's too: named in any thread or the project channel, it starts on
// the first message and stays running, so each explanation builds on the last.
const teacherRun = { name: "teacher", role: "teacher" };
const explain = "@teacher explain PR #60";

for (const [name, chat, where, thread] of [
  ["a ticket's thread", TICKET_THREAD, /#41/, TICKET_THREAD],
  ["a spec's thread", SPEC_THREAD, /#39/, SPEC_THREAD],
  ["a grilling thread", "7777", /thread/, "7777"],
  ["the project channel", CHANNEL, /project channel/, null],
]) {
  test(`${JSON.stringify(explain)} in ${name} starts the teacher when none is running, and says where to post the page's link`, (t) => {
    const p = project(t);
    const json = p.send(chat, explain, "8001");
    assert.deepEqual([json.to, json.deliver, json.agent, json.react, json.model], ["teacher", "start", "teacher", "👀", "opus"]);
    assert.ok(json.text.includes(`> ${explain}`), json.text);
    assert.match(json.text, where);
    assert.match(json.text, /discord\.mjs" say --as teacher --name teacher/);
    if (thread) assert.ok(json.text.includes(`--thread ${thread}`), json.text);
    else assert.doesNotMatch(json.text, /--thread/);
    assert.deepEqual(p.status().agents, [coder(), teacherRun]);
    assert.equal(p.status().held, undefined, "nothing is held: the teacher starts now");
  });
}

test("every teacher message asks for steps with a diagram on an Artifact page, with its link posted", (t) => {
  const p = project(t);
  const { text } = p.ticket(explain);
  assert.match(text, /step by step/i);
  assert.match(text, /diagram/i);
  assert.match(text, /Artifact/);
  assert.match(text, /link/i);
});

test("a message for the teacher goes to the one already running, and tells it to build on what it explained", (t) => {
  const p = project(t);
  const first = p.ticket(explain, "8001");
  assert.doesNotMatch(first.text, /already explained/i, "a new teacher has explained nothing yet");
  const json = p.send(SPEC_THREAD, "@teacher now PR #61", "8002");
  assert.deepEqual([json.deliver, json.agent, json.react, json.model], ["send", "teacher", "👀", undefined]);
  assert.match(json.text, /already explained/i);
  assert.match(json.text, /#39/, "it says which thread to post in");
  assert.deepEqual(p.status().agents, [coder(), teacherRun]);
});

test("the teacher starts on the model the owner chose for it", (t) => {
  const p = project(t);
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ models: { teacher: "sonnet" } }));
  assert.equal(p.ticket(explain).model, "sonnet");
});

test("a message without a role never goes to the teacher, even while it runs", (t) => {
  const p = project(t, { agents: [coder(), teacherRun] });
  assert.equal(p.ticket("How far are you?").agent, "coder-2");
  const bare = project(t, { agents: [teacherRun] });
  assert.equal(bare.ticket("How far are you?").to, "coordinator");
});

test("the teacher and the advisor run side by side, each reached by its own name", (t) => {
  const p = project(t);
  p.ticket(ask, "8001");
  p.ticket(explain, "8002");
  assert.deepEqual(p.status().agents, [coder(), advisorRun, teacherRun]);
  assert.equal(p.ticket("@advisor and then?", "8003").agent, "advisor");
  assert.equal(p.ticket("@teacher and then?", "8004").agent, "teacher");
});

test("the teacher is reached in the thread of a closed ticket too: a merged pull request is what it explains", (t) => {
  const p = project(t, { agents: [], gh: { issues: [issues[0], { ...issues[1], state: "CLOSED" }] } });
  assert.equal(p.ticket(explain).deliver, "start");
});

// The coordinator's offer after a merge, once the owner said yes, and "ask the teacher" in
// the terminal. Neither has a message to react to.
const teach = (p, args, text) => {
  writeFileSync(join(p.repo, "ask.txt"), text);
  return p.run(["teacher", "--file", join(p.repo, "ask.txt"), ...args]);
};

test("the coordinator's walkthrough, after the owner said yes to the offer, says so and names the thread to post in", (t) => {
  const p = project(t);
  const json = p.ok(teach(p, ["--from", "coordinator", "--chat", TICKET_THREAD], "Explain pull request #60, merged for ticket #41."));
  assert.deepEqual([json.to, json.deliver, json.agent, json.model, json.react], ["teacher", "start", "teacher", "opus", undefined]);
  assert.match(json.text, /coordinator asks/i);
  assert.match(json.text, /owner said yes/i);
  assert.ok(json.text.includes(`--thread ${TICKET_THREAD}`), json.text);
  assert.ok(json.text.includes("> Explain pull request #60"), json.text);
  assert.deepEqual(p.status().agents, [coder(), teacherRun]);
});

test("the owner's ask in the terminal posts the link in the project channel, since there is no thread", (t) => {
  const p = project(t, { agents: [coder(), teacherRun] });
  const json = p.ok(teach(p, ["--from", "owner"], "Explain how the review loop works."));
  assert.deepEqual([json.deliver, json.agent], ["send", "teacher"]);
  assert.match(json.text, /terminal/);
  assert.match(json.text, /discord\.mjs" say --as teacher --name teacher/);
  assert.doesNotMatch(json.text, /--thread/);
});

test("the teacher ask removes its message file, and refuses a missing file or a bad sender", (t) => {
  const p = project(t);
  teach(p, ["--from", "owner"], "hello");
  assert.equal(existsSync(join(p.repo, "ask.txt")), false);
  assert.equal(teach(p, ["--from", "someone"], "hello").code, 1);
  assert.equal(p.run(["teacher", "--from", "owner", "--file", join(p.repo, "nothing.txt")]).code, 1);
});

test("a teacher that can't be reached is dropped with stop, so the next message starts a new one", (t) => {
  const p = project(t, { agents: [coder(), advisorRun, teacherRun] });
  p.ok(p.run(["stop", "--role", "teacher"]));
  assert.deepEqual(p.status().agents, [coder(), advisorRun]);
  assert.equal(p.ticket(explain, "8002").deliver, "start");
});

// A question the owner was asked, and the advisor's part when the owner doesn't answer in time.
const MINUTE = 60_000;
const asked = (minutesAgo, over = {}) => ({
  issue: 41,
  kind: "blocked",
  thread: TICKET_THREAD,
  askedAt: new Date(Date.now() - minutesAgo * MINUTE).toISOString(),
  question: "Should the CSV use semicolons or commas?",
  ...over,
});
const decision = { issue: 41, kind: "blocked", thread: TICKET_THREAD, chose: "Use commas", why: "Every spreadsheet reads them.", decidedAt: new Date().toISOString() };

for (const [name, text] of [
  ["an answer", "Semicolons."],
  ["a question back", "What did the reviewer say about it?"],
  ["a message to the advisor", "@advisor which would you pick?"],
  ["a message to another role", "@qa hold on, the coder is blocked."],
]) {
  test(`${name} from the owner in the ticket thread stops the wait, so the advisor is not consulted`, (t) => {
    const p = project(t, { status: { waiting: [asked(3), asked(3, { issue: 42 })] } });
    const json = p.ticket(text);
    assert.deepEqual(json.waitStopped.map((w) => w.issue), [41], name);
    assert.deepEqual(p.status().waiting.map((w) => w.issue), [42]);
  });
}

test("the owner's review escalation reply reaches the coordinator even while the coder is tracked", (t) => {
  const p = project(t, { status: { waiting: [asked(3, { kind: "review-escalation", pr: 60, head: "abc", round: 4 })] } });
  const reply = p.ticket("Allow another round.");
  assert.equal(reply.to, "coordinator");
  assert.equal(reply.waitStopped[0].kind, "review-escalation");
  assert.deepEqual(p.status().waiting, []);
});

test("the owner's reply about an unverified QA run reaches the coordinator even while the coder is tracked", (t) => {
  const p = project(t, { status: { waiting: [asked(3, { kind: "qa-unverified", pr: 60, head: "abc", report: 1 })] } });
  const reply = p.ticket("I accept C2.");
  assert.equal(reply.to, "coordinator");
  assert.equal(reply.waitStopped[0].kind, "qa-unverified");
  assert.deepEqual(p.status().waiting, []);
});

const unverifiedRunAsked = () => asked(3, { kind: "qa-unverified", pr: 60, head: "abc", report: 1 });

// What `wait.mjs next` lists as still waiting.
const stillWaiting = (p) => JSON.parse(execFileSync(process.execPath, [waitScript, "next"], { cwd: p.repo, encoding: "utf8" })).waiting;

for (const role of ["advisor", "teacher"]) {
  test(`during an unverified QA run, a message naming the ${role} reaches it, starting it, and still stops the wait`, (t) => {
    const p = project(t, { status: { waiting: [unverifiedRunAsked()] } });
    const json = p.ticket(`@${role} what is unverified about C2?`);
    assert.equal(json.to, role);
    assert.equal(json.deliver, "start");
    assert.equal(json.agent, role);
    assert.equal(json.react, "👀");
    assert.match(json.text, /> @(advisor|teacher) what is unverified about C2\?/);
    assert.deepEqual(
      json.waitStopped.map((w) => [w.issue, w.kind, w.pr, w.report]),
      [[41, "qa-unverified", 60, 1]],
    );
    assert.deepEqual(stillWaiting(p), []);
  });

  test(`during an unverified QA run, a message naming a running ${role} is sent to it`, (t) => {
    const p = project(t, { agents: [coder(), { name: role, role }], status: { waiting: [unverifiedRunAsked()] } });
    const json = p.ticket(`@${role} and C3?`);
    assert.equal(json.to, role);
    assert.equal(json.deliver, "send");
  });

  test(`a reply to a review escalation that names the ${role} still goes to the coordinator`, (t) => {
    const p = project(t, { status: { waiting: [asked(3, { kind: "review-escalation", pr: 60, head: "abc", round: 4 })] } });
    const reply = p.ticket(`@${role} what do you make of it?`);
    assert.equal(reply.to, "coordinator");
    assert.equal(reply.deliver, undefined);
    assert.equal(reply.waitStopped[0].kind, "review-escalation");
  });
}

for (const text of ["I accept C2.", "@coder redo C2.", "@coder-2 redo C2.", "@reviewer look again.", "@qa run it again.", "@coordinator I accept C2."]) {
  test(`during an unverified QA run, "${text}" still goes to the coordinator`, (t) => {
    const p = project(t, { agents: [coder(), reviewerRun, qaRun], status: { waiting: [unverifiedRunAsked()] } });
    const reply = p.ticket(text);
    assert.equal(reply.to, "coordinator");
    assert.equal(reply.deliver, undefined);
    assert.equal(reply.waitStopped[0].kind, "qa-unverified");
  });
}

test("a message in another thread leaves a waiting question waiting", (t) => {
  const p = project(t, { status: { waiting: [asked(3)] } });
  const json = p.send(SPEC_THREAD, "How is the build going?");
  assert.equal(json.waitStopped, undefined);
  assert.equal(p.status().waiting.length, 1);
});

test("a message in a ticket thread with nothing waiting says nothing of a wait", (t) => {
  const p = project(t);
  assert.equal(p.ticket("Semicolons.").waitStopped, undefined);
});

test("the coordinator consults the advisor on a question left past the wait, and the advisor answers the coordinator", (t) => {
  const p = project(t, { status: { waiting: [asked(16)] } });
  const json = p.ok(advise(p, ["--from", "wait", "--issue", "41"], "Should the CSV use semicolons or commas?\nTicket: export button. The coder recommends commas."));
  assert.deepEqual([json.to, json.deliver, json.agent, json.model], ["advisor", "start", "advisor", "fable"]);
  assert.match(json.text, /did not answer/i);
  assert.match(json.text, /15 minutes/);
  assert.ok(json.text.includes("> Should the CSV use semicolons or commas?"), json.text);
  assert.match(json.text, /what you chose and why/i);
  assert.match(json.text, /never tell another role what to do/i);
  assert.doesNotMatch(json.text, /discord\.mjs/, "the coordinator posts the decision, not the advisor");
  assert.deepEqual(p.status().agents, [coder(), advisorRun]);
});

test("a question is put to the advisor once: a second consult for it is refused, unless the first never reached it", (t) => {
  const p = project(t, { status: { waiting: [asked(16)] } });
  const args = ["--from", "wait", "--issue", "41"];
  p.ok(advise(p, args, "Should the CSV use semicolons or commas?"));
  assert.ok(p.status().waiting[0].consultedAt);
  const again = advise(p, args, "Should the CSV use semicolons or commas?");
  assert.equal(again.code, 4);
  assert.match(again.stderr, /already/);
  assert.equal(p.ok(advise(p, [...args, "--again", "yes"], "Should the CSV use semicolons or commas?")).deliver, "send");
});

test("the advisor is not consulted while the owner can still answer", (t) => {
  const p = project(t, { status: { waiting: [asked(5)] } });
  const r = advise(p, ["--from", "wait", "--issue", "41"], "Should the CSV use semicolons?");
  assert.equal(r.code, 5);
  assert.match(r.stderr, /still has/);
  assert.deepEqual(p.status().agents, [coder()]);
});

test("the advisor is not consulted on a question the owner already answered, or never asked", (t) => {
  const p = project(t);
  const r = advise(p, ["--from", "wait", "--issue", "41"], "Should the CSV use semicolons?");
  assert.equal(r.code, 4);
  assert.deepEqual(p.status().agents, [coder()]);
  assert.equal(advise(p, ["--from", "wait"], "x").code, 1, "a consult for a wait names its ticket");
});

test("the owner's reply after an advisor decision reaches the coder as the owner's answer, reversing the decision", (t) => {
  const p = project(t, { status: { decisions: [decision] } });
  const json = p.ticket("No, use semicolons.");
  assert.deepEqual([json.to, json.deliver, json.agent], ["coder", "send", "coder-2"]);
  assert.match(json.text, /the advisor's decision/i);
  assert.match(json.text, /Use commas/);
  assert.match(json.text, /the owner's answer/i);
  assert.ok(json.text.includes("> No, use semicolons."), json.text);
  assert.equal(p.status().decisions, undefined, "a reversal is told once");
});

test("a message to the coder after an advisor decision reaches it as the owner's answer even while a reviewer runs", (t) => {
  const p = project(t, { agents: [coder(), reviewerRun], status: { decisions: [decision] } });
  const json = p.ticket("@coder-2 No, use semicolons.");
  assert.deepEqual([json.to, json.agent], ["coder", "coder-2"]);
  assert.match(json.text, /the owner's answer/i);
  assert.equal(p.status().decisions, undefined);
});

test("an unaddressed message meant for the reviewer or QA running on the ticket still reaches it, and keeps the decision", (t) => {
  for (const [run, role, agent] of [[reviewerRun, "reviewer", "reviewer-1"], [qaRun, "qa", "qa-1"]]) {
    const p = project(t, { agents: [coder(), run], status: { decisions: [decision] } });
    const json = p.ticket("Which round is this?");
    assert.deepEqual([json.to, json.agent], [role, agent]);
    assert.doesNotMatch(json.text, /advisor/i);
    assert.equal(p.status().decisions.length, 1);
  }
});

test("a reply after an advisor decision tells the coder to carry on when it agrees, and to redo the work when it differs", (t) => {
  const p = project(t, { status: { decisions: [decision] } });
  const { text } = p.ticket("Fine, go with that.");
  assert.match(text, /agrees/i);
  assert.match(text, /redo the work/i);
});

test("a reply after an advisor decision with no coder running is held for the next coder, as the owner's answer", (t) => {
  const p = project(t, { agents: [], status: { decisions: [decision] } });
  const json = p.ticket("No, use semicolons.");
  assert.deepEqual([json.to, json.deliver], ["coder", "hold"]);
  assert.match(p.status().held[0].words, /the advisor's decision/i);
  assert.match(p.status().held[0].words, /No, use semicolons\./);
});

test("a message to another role after an advisor decision is no reversal and keeps the decision", (t) => {
  const p = project(t, { agents: [coder(), qaRun], status: { decisions: [decision] } });
  const json = p.ticket("@qa how is it going?");
  assert.equal(json.to, "qa");
  assert.doesNotMatch(json.text, /advisor's decision/);
  assert.equal(p.status().decisions.length, 1);
});

test("the owner's answer to a new question is an answer, not a reversal of an earlier advisor decision on the ticket", (t) => {
  const p = project(t, { status: { decisions: [decision], waiting: [asked(3, { question: "And the header row?" })] } });
  const json = p.ticket("Yes, include the header row.");
  assert.deepEqual([json.to, json.deliver, json.agent], ["coder", "send", "coder-2"]);
  assert.deepEqual(json.waitStopped.map((w) => w.issue), [41]);
  assert.doesNotMatch(json.text, /advisor's decision|Use commas/);
  assert.ok(json.text.includes("> Yes, include the header row."), json.text);
  assert.equal(p.status().decisions, undefined, "the owner is engaged again: the old decision is not left to be reversed later");
});

test("a message in another ticket's thread leaves the decision alone", (t) => {
  const p = project(t, { status: { decisions: [{ ...decision, issue: 42 }] } });
  assert.doesNotMatch(p.ticket("Looks fine.").text, /advisor's decision/);
  assert.equal(p.status().decisions.length, 1);
});

// The teacher on Codex (#93): no Artifact pages there, so it posts its walkthrough as a GitHub comment.
const onCodex = (p) => {
  writeFileSync(join(p.repo, ".cistack/settings.json"), JSON.stringify({ codexModels: { teacher: "gpt-5.6-terra", advisor: "gpt-5.6-sol" } }));
  writeFileSync(join(p.repo, ".cistack/engine.json"), JSON.stringify({ engine: "codex" }));
};

test("on Codex the teacher starts on its Codex model, and is told to post a GitHub comment with Mermaid diagrams, not an Artifact page", (t) => {
  const p = project(t);
  onCodex(p);
  const json = p.send(TICKET_THREAD, explain, "8001");
  assert.deepEqual([json.to, json.deliver, json.agent, json.model], ["teacher", "start", "teacher", "gpt-5.6-terra"]);
  assert.match(json.text, /GitHub comment/);
  assert.match(json.text, /Mermaid/);
  assert.doesNotMatch(json.text, /Artifact/);
  assert.match(json.text, /walkthrough\.mjs" post --file <your file> \(--pr <n> \| --issue <n> \| --walkthroughs\)/);
  assert.match(json.text, /`cistack:teach` skill/);
  assert.ok(json.text.includes(`> ${explain}`), json.text);
});

test("on Codex the teacher is told where the walkthrough goes: the pull request or ticket named, else the Walkthroughs issue", (t) => {
  const p = project(t);
  onCodex(p);
  const { text } = p.send(TICKET_THREAD, explain, "8001");
  assert.match(text, /pull request or ticket the message names/);
  assert.match(text, /names none[^.]*Walkthroughs issue/);
});

test("on Codex the teacher still posts the comment's link in the thread under its own name, and builds on what it explained", (t) => {
  const p = project(t, { agents: [coder(), teacherRun] });
  onCodex(p);
  const json = p.send(TICKET_THREAD, "@teacher and PR #61 too", "8002");
  assert.deepEqual([json.deliver, json.agent], ["send", "teacher"]);
  assert.match(json.text, /discord\.mjs" say --as teacher --name teacher --thread 4100/);
  assert.match(json.text, /comment's link/);
  assert.match(json.text, /already explained/);
});

test("on Codex the terminal's ask has no thread, so the comment's link goes in the project channel", (t) => {
  const p = project(t);
  onCodex(p);
  const json = p.ok(teach(p, ["--from", "owner"], "How does the review loop work?"));
  assert.match(json.text, /project channel/);
  assert.doesNotMatch(json.text, /--thread/);
});

test("on Codex the advisor's message is the same as on Claude", (t) => {
  const claude = project(t);
  const codex = project(t);
  onCodex(codex);
  const asked = "@advisor should we split this ticket?";
  assert.equal(codex.send(TICKET_THREAD, asked, "9001").text, claude.send(TICKET_THREAD, asked, "9001").text);
});
