# When init refuses

`init` exits 1 and writes nothing. Under `--plan-json` the same refusal is the `refusal`
key of the object (`refusal.code` for a program, `refusal.message` for the owner), with
nothing on stderr. Show the message and its remedy, and do the remedy only with the owner's
yes. Then start again at step 1.

| message starts with | remedy |
|---|---|
| `repo-gates: refusing to install git hooks.` … `git's default hooks dir, already holding hooks lefthook would replace` | move what that hook runs into `lefthook.yml` as a command under that hook, delete the hook file; or `--no-lefthook` (no hooks and no receipts: wire `scripts/check-gates.sh` into pre-push yourself) |
| the same, owner `bd` (bd's shims in `.beads/hooks` or in `.git/hooks`; `unknown bd layout`, `no hook here carries bd's BEGIN BEADS INTEGRATION marker`, `<hook>.old is not repo-gates' file`) | `bd hooks install --beads` (or plain `bd hooks install` for `.git/hooks`), remove what is listed, re-run; or `--no-lefthook`. bd's shims alone, in either place, are not refused: `init` chains lefthook behind them |
| the same, owner `bd`, `<path>/<hook> line N: … sits outside bd's section` | a bd shim holds executable content outside its BEGIN..END section (a line that can end the hook before bd runs the chained hook, or run after it). Move that line into a lefthook job or remove it, then re-run. Only the `#!` line, blank lines and comments may sit outside bd's section; this applies to `.beads/hooks` and `.git/hooks` alike, and is new for `.beads/hooks`: a harmless `echo` after bd's END marker was accepted before and is refused now. Blank means spaces and tabs only, as for `sh`: a no-break space, vertical tab or form feed before `#` is a command. A shim without exactly one BEGIN and one END marker line is refused as an unknown bd layout, and so is one with a NUL byte on its first line (the macOS `/bin/sh` refuses to run it: exit 126, bd is not called), a carriage return ending its `#!` line, or a carriage return anywhere in a line of code inside bd's section (the remedy is LF line endings and no NUL on line 1). A NUL byte on any later line is accepted, because `/bin/sh`, `dash` and direct execution all drop it and run the file as before; a NUL inside a BEGIN or END marker line is still refused, as a marker count. A line holding only a carriage return outside the section is a stray line; a carriage return on a marker or comment line is accepted. The check does not cover lines INSIDE bd's section: bd manages those and rewrites them on upgrade |
| the same, owner `husky`, `unknown`, another tool, or a global/system setting | `git config --<scope> --unset core.hooksPath` if the owner gives the hooks to lefthook; or `--no-lefthook` |
| the same, `this is a linked worktree` | run from the main checkout |
| `.claude/settings.json: NOT edited (…). Add: …` and `repo-gates did not touch it and wrote nothing` | the file is not strict JSON or has a wrongly typed `hooks`: the owner fixes it, or the printed entries are added by hand; or the install runs without `--with-ai`, `--with-verify-owed` and `--all`, which are the flags that write to it |
| `HOOK_RECEIPTS_CUTOFF='…' names no commit` | unset it (step 2 leaves it unset) |
| `E2E_DEFAULT_PORT='…' is not a port number` | correct the value |
| `not a git repository` / `no package.json in` | wrong directory; step 1 should have stopped |
| `.repo-gates.json: not valid JSON` (code `host-choices-unreadable`) | the owner fixes the file or deletes it. Only `--plan-json` reads it; a plain `init` does not |
| `.repo-gates.json: unknown key`, `unknown layer`, or a layer or package answer that is not one of the allowed ones (code `host-choices-invalid`) | the message names the key and the allowed values: a layer is `on` or `off`, a missing package is `install`, `skip` or `self`. The owner corrects it, or the skill writes it again from the answers given, on the owner's ask |
