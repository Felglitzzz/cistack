---
name: tdd
description: For cistack coders only. The red-green loop, what a good test is, where tests go, and the mistakes to avoid.
user-invocable: false
---

# Test-driven development

TDD is the red → green loop. This skill is the reference that makes that loop produce tests worth keeping: what a good test is, where tests go, the anti-patterns, and the rules of the loop. Consult it before and during the loop, not after.

Name tests and interfaces in the project's glossary words, and respect the ADRs for the area you're touching.

## What a good test is

Tests verify behavior through public interfaces, not implementation details. Code can change entirely; tests shouldn't. A good test reads like a specification: "user can checkout with valid cart" tells you exactly what capability exists, and it survives refactors because it doesn't care about internal structure.

See [tests.md](tests.md) for examples and [mocking.md](mocking.md) for mocking guidelines.

## Seams: where tests go

A **seam** is the public boundary you test at: the interface where you observe behavior without reaching inside. Tests live at seams, never against internals.

**Test only at agreed seams.** The spec's Testing Decisions name them, agreed with the owner. Before writing a test, write down which of them this ticket uses. If the behavior can't be observed at any of them, that is a decision for the owner: ask through the coordinator.

## A step that can run more than once

A step that can run more than once (a retry, a wake-up running it again, a cleanup after a hand merge) can undo what other steps did in between: a cleanup adds back a label another step removed, a step recreates a worktree another step cleaned up. Such a step checks the state other steps have recorded since its first run before it writes, and writes only what is still true. Test it the same way: write a test that runs it again after each of those steps, not only straight after itself (run it, let the step that removes the label or cleans up the worktree run, run it again, and check it left that state alone).

## Anti-patterns

- **Implementation-coupled**: mocks internal collaborators, tests private methods, or verifies through a side channel (querying the database instead of using the interface). The tell: the test breaks when you refactor but behavior hasn't changed.
- **Tautological**: the assertion recomputes the expected value the way the code does (`expect(add(a, b)).toBe(a + b)`, a snapshot derived by hand the same way, a constant asserted equal to itself), so it passes by construction and can never disagree with the code. Expected values must come from an independent source of truth: a known-good literal, a worked example, the spec.
- **Horizontal slicing**: writing all tests first, then all implementation. Bulk tests verify _imagined_ behavior: you test the _shape_ of things rather than user-facing behavior, the tests go insensitive to real changes, and you commit to test structure before understanding the implementation. Work in **vertical slices** instead: one test → one implementation → repeat, each test a **tracer bullet** that responds to what the last cycle taught you.

## Rules of the loop

- **Red before green.** Write the failing test first and watch it fail, then write only enough code to pass it. Don't anticipate future tests or add speculative features.
- **One slice at a time.** One seam, one test, one minimal implementation per cycle.
- **Refactoring is not part of the loop.** It belongs to the review stage, not the red → green cycle.
