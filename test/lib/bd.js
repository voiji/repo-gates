// The one place that decides whether a test that needs a real `bd` runs.
// A test that runs `bd init` in a scratch repository takes `{ skip: bdSkip() }`
// (or `bdSkip(otherReason)` when it has another condition too), and nothing else
// in test/ decides it; test/bd.test.js guards that.
//
// Three answers, by REPO_GATES_TEST_BD, which `npm run test:all` sets to 1:
//   not set:           skip, whether or not bd is on PATH, naming the command that runs it.
//   set, bd found:     run (`otherReason` still applies).
//   set, bd NOT found: run, and fail: a skip is not a pass, so the full run cannot go green
//                      on a machine that could not run it. A skip option cannot fail a test,
//                      so a `bd` that prints what to do and exits 1 is put first on PATH; the
//                      test fails at its first bd call, and the same text goes to stderr once.
//
// Import after ./home.js (every test file does): the stub lives under the isolated TMPDIR.
import './home.js';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after } from 'node:test';

export const BD_OPT_IN = 'REPO_GATES_TEST_BD';
export const BD_ALL_COMMAND = 'npm run test:all';
export const BD_WHERE = 'brew install beads (https://github.com/gastownhall/beads), measured against bd 1.3.4';

/** True when the full run was asked for. Hooks that build a bd template key on this. */
export const BD_ON = process.env[BD_OPT_IN] === '1';
const FOUND = spawnSync('bd', ['--version'], { encoding: 'utf8' }).status === 0;
const MISSING = `bd is not on PATH, and ${BD_OPT_IN}=1 asks for the tests that need it. Install bd: ${BD_WHERE}.`;
const LEFT_OUT = `needs a real bd: ${BD_ALL_COMMAND} runs it (bd on PATH)`;

if (BD_ON && !FOUND) {
	const dir = mkdtempSync(join(tmpdir(), 'rg-nobd-'));
	writeFileSync(join(dir, 'bd'), `#!/bin/sh\necho ${JSON.stringify(MISSING)} >&2\nexit 1\n`);
	chmodSync(join(dir, 'bd'), 0o755);
	process.env.PATH = `${dir}${delimiter}${process.env.PATH ?? ''}`;
	console.error(MISSING);
}

let left = 0;
let reported = false;

/** The skip value of one bd-dependent test: a reason, `otherReason`, or false. */
export function bdSkip(otherReason = false) {
	if (BD_ON) return otherReason;
	left++;
	if (!reported) {
		reported = true;
		after((t) => t.diagnostic(`${left} test${left === 1 ? '' : 's'} in this file left out: ${LEFT_OUT}`));
	}
	return LEFT_OUT;
}
