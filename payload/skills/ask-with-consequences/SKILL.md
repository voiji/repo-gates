---
name: ask-with-consequences
description: >-
  For an agent that hands a decision back to the owner, in a chat tool, in a report file or on a board row. Writes the question so that the owner can answer it from the question alone. It gives the situation, one decision, two to four options with the result of each, the default on silence and the cost of a wrong default. Trigger: /ask-with-consequences, or asks like "ask the owner", "write this up as a question", "what do we need decided".
---

# Ask with consequences

The owner sees only the question and its options. They did not read the code, the
report or the conversation that led to the question, and they can come back to it
hours later. A question that makes them ask "what does this mean?" failed.

No incident in this repository is behind this skill: it is adopted from CasperCode,
a colleague's agent kit.

## Where a question is written

The rules hold wherever the question goes: a question tool in the chat, a report
file, or a board row that waits on the owner. A tool can add limits of its own
("Notes for a question tool" below). The rules do not change with the place.

## The owner must understand it from the question alone

- Say what it is about in plain words. Name the feature or the part of the system,
  and what it does for its users, before any internal identifier. An identifier (a
  function, a flag, a file) appears only next to a few words that say what it is.
- Give the situation. Say what exists now, what problem or gap forces a decision,
  and why the decision is needed now (what work waits on it).
- Ask one decision. One question decides one thing. When two decisions are tangled,
  ask first the one that unblocks the other, and say so.
- No unexplained jargon, abbreviations or review ids. "F3", "OQ-2" or "the holder
  rule" mean nothing to the owner. Say what they stand for.

## Each option says what it means and what follows from it

Each option tells the owner the result of picking it:

- What it means: what gets built or changed, or what behavior users of the system
  will see.
- What follows: the effect on behavior and compatibility, the cost (work,
  complexity, performance), the risks, what it rules out later, and whether it is
  easy to reverse.
- Two to four options, each sound, and mutually exclusive. Include "leave it as is"
  when that is a real choice, with its consequence spelled out like any other option.

## The default on silence, and the cost if it is wrong

Every question also states the default on silence, which is the result of no
answer, and the cost of a wrong default. These are the same two cells
that a parked row owes, and `/park-with-a-condition` holds the rules for them. This
skill does not restate those rules.

## Recommendation

If the facts favor one option, recommend it. Put it first, mark it
`(Recommended)`, and give the facts in one sentence. When the choice is a trade-off
between values that only the owner can weigh, say so and recommend nothing.

## The parts of a question

- ID: `Q-1`, `Q-2`, and so on, or the owning document's own scheme. Never reused,
  and never the only explanation shown to the owner.
- Question: the context and the question together, in two to five short sentences
  that end in `?`: the part of the system, the situation, the decision. This is the
  only text the owner is sure to read.
- Options: each with a short label and one to three sentences that give its meaning
  and its consequences.
- Default on silence, and the cost of a wrong default.
- Recommendation: the option and the facts, or `none` and why.
- Blocks: the work that waits on the answer. For questions that depend on each
  other, also the order to answer them in.

Order the questions most consequential first. Ask at most four at a time, and keep
the rest for the next round.

## Notes for a question tool

Claude Code's `AskUserQuestion` tool adds limits of its own. A header has at most 12
characters, and an option label has one to five words. One call holds two to four
options per question, and at most four questions. It has no field for the default on silence or for the
blocked work, so write both into the question text or the option descriptions.

## For whoever relays a question

Before you show a question to the owner, compare it with this skill. A question can
fall short: missing context, an unexplained identifier, an option without
consequences, or no default on silence. If it does, complete it from the agent's
report, or send it back to the agent to be rewritten. Never change what the question asks or what an option means.
If you are unsure what an option means, send it back.
