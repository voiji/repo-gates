---
name: delivery-loop
description: >-
  Use for a large or risky change: work of several days, across several modules, or on a trust boundary, stored data, concurrency or a public interface. Runs it from seam-scan and plan through one independent review to a local merge. Not for a small fix or a change that fits in one reviewable diff. Trigger: /delivery-loop, or asks like "plan and build this feature", "take this from spec to merge".
---

# Delivery loop

For a change that is too large or too risky to hold in one diff. A small change does
not need it: make it, check the behavior that changed, run the gates.

This skill holds the steps. The process section of the repository's CLAUDE.md or
AGENTS.md holds the acceptance criteria, the gate command and the local merge, and they
apply here too.

An agent that was handed a brief does what the brief bounds, and no more. This loop
belongs to whoever dispatched that agent.

## 1. Seam-scan

Read the real code that the change touches before you plan it. Record what surprised you
in the plan header, and settle in code each unknown that the plan rests on. This step
catches the blocker that would invalidate the plan, so do not skip it.

## 2. Settle the forks

Name only the design forks that change what gets built. Decide the ones you can. Write
the ones that belong to the owner with `/ask-with-consequences`, recommended option first.

## 3. Write the spec and the plan

- The spec lands in the repository, beside the module it specifies. Write it once,
  already hardened. Hold a separate spec review only for work of several weeks or a
  change to an invariant that many modules rely on.
- The plan lists the exact files, the interfaces and what each test must show. It holds no
  step-by-step code.
- Keep a progress ledger in a file. After a context compaction, trust it and `git log`
  over recollection.

## 4. Build

Work through the plan and commit each task. Check the behavior of each task as you go.

Do the work yourself by default. Hand a task to a subagent only when it is independent and
sizeable, and brief it once, in full: the files, the bounds, the acceptance criteria.

## 5. Review once, independently

When the branch is complete, one reviewer who did not write it reads the whole diff
against the spec. Give the reviewer files, not pasted context, and name each focus that
the diff triggers:

- Security: a trust boundary or a sink (network, files, processes, parsing, secrets).
- Performance: hot paths, loops over data of real size, caching, I/O, queries, startup.
- Concurrency: threads, processes, async code, locks, queues, timeouts, shared state.
- UI: components, markup, styles, client-side state, user-facing copy, terminal output.

Ask for gaps that affect correctness or the spec, not for style. Review a single task
early only when later tasks build on it and a mistake there would be expensive.

**Review every fix.** In an audit of eight merges, 7 of 8 defects that a second review
caught came from an earlier fix. The second review reads the fixes, not the whole branch.

**Stop patching after the second bad fix round.** When a fix round adds a new defect, and
that happens a second time, do not write a third patch. The seam is wrong, not the line:
plan that seam again, record the fork with its failing case where open work is recorded,
and do not merge until it is planned.

## 6. Land it

1. Before you merge on a pass that carries weight, audit it with `/earn-the-green`.
2. Push the branch if this repository reviews on the host. Find the cause of every red in
   CI. Verify each review comment: fix it if it is real, else answer with the evidence.
3. Merge as the process section says, then delete the branch.
4. Record what is still open, and keep the facts that the next session would have to
   find again.
