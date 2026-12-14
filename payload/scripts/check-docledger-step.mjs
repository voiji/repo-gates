/**
 * DOCLEDGER-STEP GATE — `node scripts/check-docledger-step.mjs`, row
 * `docledger-step` in `scripts/gates.sh`, and the `pre-merge-commit` hook in
 * `lefthook.yml`. Installed by `--with-docledger`.
 *
 * WHY THIS EXISTS. The docledger layer used to be text only: a "Last step of a
 * lane: docledger" section in LANES.md, and nothing that checked it. Before
 * that it was a gate row that read a receipt from the local git directory, so
 * CI never had one and the row read `skip`. In the one repository that used
 * it, six merges in a row landed with blocking docledger findings. Nobody lied.
 * The review step was forgotten, and nothing noticed.
 *
 * WHAT IT ASKS. A lane that changes anything outside `docs/lanes/` carries a
 * line in a tracked lane report:
 *
 *     docledger: reviewed <sha>
 *
 * where `<sha>` is the commit at which the docledger step finished: the lane's
 * work and the fixes of its findings, committed. The gate passes when such a
 * line names a commit of the change's history, and every path changed after
 * that commit is under `docs/lanes/` or is `.docledger-dismissed.jsonl`. So the
 * report commit and a later dismissal do not make the line stale, and any other
 * edit does. Text after the sha is free: counts, what waits on the owner.
 *
 * The line lives in a tracked file, read from the committed tree, never the
 * working tree or the git directory. CI, every worktree and the merge see the
 * same line. That is the fix for the receipt.
 *
 * WHICH CHANGE.
 *   - While a merge is in progress (`pre-merge-commit`, or `git commit` after a
 *     conflict), each incoming head, from its merge base with HEAD. See
 *     `scripts/lib/git-reachable.mjs` for how a merge in progress is detected.
 *   - Otherwise HEAD, from its merge base with the integration branch
 *     (LANE_MAIN, else `@@CI_BRANCH@@`: the branch CI ran on at install). On
 *     that branch itself there is no lane to judge: SKIP.
 *
 * WHAT IT ATTESTS. That someone recorded the docledger step for exactly this
 * code. NOT that a review ran: an agent can type the line by hand. It catches a
 * step that was forgotten, which is the failure that happened, and not one that
 * was faked. It never reads what docledger found, so a model run that blocks on
 * one try and passes on the next cannot turn this gate red or green.
 */

import { git, gitLine, headBranch, repoRoot } from './lib/git-env.mjs';
import { isAncestor, mergeHeads } from './lib/git-reachable.mjs';

const ROOT = repoRoot();
const MAIN = process.env.LANE_MAIN || '@@CI_BRANCH@@';
const REPORTS = 'docs/lanes';
const DISMISSED = '.docledger-dismissed.jsonl';
const LINE = /^docledger: reviewed ([0-9a-f]{7,64})\b/;

/** A path the step does not review: the lane reports, and the owner's dismissals. */
const free = (path) => path.startsWith(`${REPORTS}/`) || path === DISMISSED;

function die(...lines) {
	for (const l of lines) console.error(l);
	process.exit(1);
}

/** The paths changed from one commit to another, renames as a delete and an add. */
const changed = (from, to) =>
	git(['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', from, to], { cwd: ROOT }).split('\0').filter(Boolean);

/** The full commit id `rev` names, or null. */
function commitOf(rev) {
	try {
		return gitLine(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { cwd: ROOT });
	} catch {
		return null;
	}
}

function mergeBase(a, b) {
	try {
		return gitLine(['merge-base', a, b], { cwd: ROOT });
	} catch (e) {
		die(
			`check-docledger-step: git merge-base ${a} ${b} failed.`,
			`  ${(e?.stderr || '').toString().trim()}`,
			'In a shallow clone the base is not there. Give the checkout full history',
			'(`actions/checkout` with `fetch-depth: 0`) and run it again.',
		);
	}
}

/** The shas of every `docledger: reviewed <sha>` line in the tracked reports of commit `tip`. */
function recorded(tip) {
	let out = '';
	try {
		out = git(['grep', '-h', '-I', '-E', '^docledger: reviewed [0-9a-f]{7,64}', tip, '--', REPORTS], { cwd: ROOT });
	} catch (e) {
		if (e?.status === 1) return []; // no match
		die(`check-docledger-step: git grep in ${tip} failed.`, `  ${(e?.stderr || '').toString().trim()}`);
	}
	return [...new Set(out.split('\n').map((l) => LINE.exec(l)?.[1]).filter(Boolean))];
}

/** The changes to judge: each incoming head during a merge, else HEAD against the integration branch. */
function changes() {
	const incoming = mergeHeads(ROOT);
	if (incoming.length) return incoming.map((tip) => ({ tip, base: mergeBase('HEAD', tip), label: `incoming ${tip === 'MERGE_HEAD' ? 'MERGE_HEAD' : tip.slice(0, 8)}` }));
	const { branch } = headBranch(ROOT);
	if (branch === MAIN) {
		console.log(`SKIP: on ${MAIN}, the integration branch. A lane is judged on its own branch, and when it merges.`);
		process.exit(0);
	}
	const main = commitOf(`refs/heads/${MAIN}`) ? `refs/heads/${MAIN}` : commitOf(`refs/remotes/origin/${MAIN}`) ? `refs/remotes/origin/${MAIN}` : null;
	if (!main) die(`check-docledger-step: no branch ${MAIN} and no origin/${MAIN} to judge this lane against.`, '  Set LANE_MAIN to the branch lanes merge into, or fetch it.');
	return [{ tip: 'HEAD', base: mergeBase(main, 'HEAD'), label: branch || 'HEAD (detached)' }];
}

const failures = [];
const passes = [];
for (const { tip, base, label } of changes()) {
	const owed = changed(base, tip).filter((p) => !free(p));
	if (!owed.length) {
		passes.push(`${label}: changes nothing outside ${REPORTS}/, nothing to review`);
		continue;
	}
	const why = [];
	let ok = null;
	for (const sha of recorded(tip)) {
		const full = commitOf(sha);
		if (!full) {
			why.push(`  ${sha} names no commit`);
			continue;
		}
		const verdict = isAncestor(full, tip, ROOT);
		if (typeof verdict === 'object' && 'unknown' in verdict) die(`check-docledger-step: cannot judge whether ${sha} is in ${label}.`, `  ${verdict.unknown}`);
		if (verdict !== true) {
			why.push(`  ${sha} is not in the history of ${label}`);
			continue;
		}
		const after = changed(full, tip).filter((p) => !free(p));
		if (!after.length) {
			ok = full;
			break;
		}
		why.push(`  ${sha} is stale: ${after.length} path(s) changed after it, such as ${after.slice(0, 3).join(', ')}`);
	}
	if (ok) passes.push(`${label}: docledger step recorded at ${ok.slice(0, 8)}`);
	else failures.push(`${label} changes ${owed.length} path(s) outside ${REPORTS}/ and records no docledger step for them.`, ...why, '');
}

if (failures.length) {
	console.error('');
	for (const l of failures) console.error(l);
	console.error('Run the last step of a lane (LANES.md, "Last step of a lane: docledger"). Then, in the');
	console.error(`lane report under ${REPORTS}/, write the line \`docledger: reviewed <sha>\`, where <sha> is the`);
	console.error('commit that holds the lane work and the fixes, and commit the report.');
	console.error('');
	console.error('check-docledger-step FAILED');
	process.exit(1);
}
console.log(`ok  ${passes.join('; ')}`);
