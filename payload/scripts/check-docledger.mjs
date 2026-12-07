#!/usr/bin/env node
/**
 * DOCLEDGER RECEIPT GATE: the `docledger` row in scripts/gates.sh.
 *
 * docledger is a separate tool. A model reviews the docs and comments of a
 * change, and a program checks the citations in its answer. A model run costs
 * money and a second run can give another answer, so this gate never calls a
 * model. It asks docledger to verify the receipt that the last model run left
 * in this worktree, with `docledger-check --verify-receipt --base <ref>`. That
 * command is free and gives the same answer each time.
 *
 * The receipt, its format and the rules that judge it belong to docledger
 * alone. This file reads none of them. It runs the command and passes its exit
 * status through:
 *   0  no blocking finding is left, or the change has nothing to review.
 *   1  a blocking finding is left, or there is no receipt, or the receipt is
 *      stale. docledger's own message names the command to run.
 *   2  docledger cannot run. That is a failure here too, never a pass.
 *
 * THE BASE IS ALWAYS GIVEN, never left to the receipt. A receipt records the
 * base its writer reviewed against, and a writer can scope that review to the
 * last commit alone. So this gate names the base itself: the full ref in the
 * env var DOCLEDGER_BASE when it is set, else the remote's default branch, from
 * `git symbolic-ref refs/remotes/origin/HEAD`. When neither gives a full ref,
 * the row fails. It does not skip, because a skip would pass a push unseen.
 *
 * When docledger-check is not on PATH, the gate cannot measure anything on this
 * machine. It says so on its last line with `SKIP: `, and scripts/gates.sh
 * records that skip in the stamp. It is a CI skip too: a runner has no
 * signed-in model and no receipt, because the receipt is per worktree.
 */
import { spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, gitEnv } from './lib/git-env.mjs';

const COMMAND = 'docledger-check';
const ORIGIN_HEAD = 'refs/remotes/origin/HEAD';
// This file lives at scripts/check-docledger.mjs, so its parent's parent is the worktree root.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const fail = (why) => {
	console.error(`docledger: FAIL, ${why}`);
	process.exit(1);
};

// 1. The command. Not on PATH: nothing can be measured on this machine. lstat, not exists: a dangling symlink
// named docledger-check is on PATH, and it fails at the spawn below instead of reading as a skip.
const present = (path) => {
	try {
		lstatSync(path);
		return true;
	} catch {
		return false;
	}
};
const onPath = (process.env.PATH ?? '').split(delimiter).some((d) => d && present(join(d, COMMAND)));
if (!onPath) {
	console.log(`SKIP: ${COMMAND} is not on PATH on this machine (run bun link in the docledger repo)`);
	process.exit(0);
}

// 2. The base: a full ref, never HEAD, the current branch, or a revision expression (docledger refuses those with exit 2).
const read = (args) => {
	try {
		return String(git(args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })).trim();
	} catch {
		return '';
	}
};
// An empty DOCLEDGER_BASE is the same as one that is not set.
const asked = process.env.DOCLEDGER_BASE || '';
const base = asked || read(['symbolic-ref', '--quiet', ORIGIN_HEAD]);
const setHead = 'Run `git remote set-head origin --auto`, or set DOCLEDGER_BASE to the full ref of the base branch (for example refs/remotes/origin/main).';
if (!base) fail(`no base to verify against: ${ORIGIN_HEAD} is not set, and DOCLEDGER_BASE is not set. ${setHead}`);
const from = asked ? 'DOCLEDGER_BASE' : ORIGIN_HEAD;
// The fix for a bad value is in the place the value came from.
const fix = asked ? 'Fix DOCLEDGER_BASE: set it to the full ref of the base branch (for example refs/remotes/origin/main), or unset it.' : setHead;
if (!/^refs\/[^\s~^:@{}\\]+$/.test(base) || base.includes('..')) {
	fail(`${from} is ${JSON.stringify(base)}, which is not a full ref (refs/...). ${fix}`);
}
if (base === read(['symbolic-ref', '--quiet', 'HEAD'])) {
	fail(`${from} is ${base}, the branch checked out here: the change would be empty. ${fix}`);
}

// 3. Run it. Only a command that is not there at all is a skip (step 1). One that is there but cannot start is a failure.
const r = spawnSync(COMMAND, ['--verify-receipt', '--base', base], { cwd: ROOT, stdio: 'inherit', env: gitEnv(ROOT) });
if (r.error) {
	console.error(`docledger: FAIL, could not run ${COMMAND} (${r.error.message}).`);
	process.exit(2);
}
// A signal leaves no status. It is a failure, not a pass.
if (r.status === null) {
	console.error(`docledger: FAIL, ${COMMAND} --verify-receipt was killed by ${r.signal}. The base was ${base}.`);
	process.exit(1);
}
if (r.status !== 0) {
	console.error(`docledger: FAIL, ${COMMAND} --verify-receipt exited ${r.status}. The base was ${base}. Read its message above.`);
	process.exit(r.status);
}
// The last line is always this script's own: a SKIP: or BYPASS: line that docledger-check printed must never be
// the last line scripts/gates.sh reads, or a pass would be recorded as a skip or a bypass.
console.log(`docledger: ok, against ${base}`);
process.exit(0);
