// WHICH repo-gates THE PAYLOAD IS COPIED FROM, as the one `source:` line init prints.
//
// The skill used to read HEAD once at preflight and print that in the install commit and the
// receipt. The installer copies later, from whatever the checkout holds THEN; between the two
// steps the checkout moved eight commits (a real host: receipt said f672267, files were from
// 4f5328a). The thing that copies is the thing that knows, so it says.
//
// The checkout asked about is the one that holds `payloadDir`, never the host's cwd and never
// the skill's REPO_GATES_DIR. Shapes of the line:
//
//   source: repo-gates <sha>
//   source: repo-gates <sha> + <n> uncommitted changes in bin, lib, payload
//   source: repo-gates <version> (no git checkout)         an npm package, or a copy without .git
//   source: repo-gates <version> (no sha: <why>)           git is there and said no
//
// The probe never throws: a failing git is a line, not a stopped install.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Every variable that moves git's idea of WHICH repository or object store. The same names
// payload/scripts/lib/git-env.mjs scrubs (a leaked GIT_DIR makes `rev-parse` echo the HOST
// back, measured in that file's header); the index goes too, unconditionally: nothing here
// reads the tree being committed, so an index that git left in the environment is only ever
// somebody else's.
const LEAKED = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_INDEX_FILE'];
const WATCHED = ['bin', 'lib', 'payload'];

const probeEnv = (base) => {
	const env = { ...base };
	for (const k of LEAKED) delete env[k];
	return env;
};

const versionOf = (root) => {
	try {
		return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version || 'unknown version';
	} catch {
		return 'unknown version';
	}
};

const real = (p) => {
	try {
		return realpathSync(p);
	} catch {
		return p;
	}
};

/** @returns {{ok: true, out: string} | {ok: false, why: string}} */
function runGit(git, root, args, env) {
	const r = spawnSync(git, ['-C', root, ...args], { encoding: 'utf8', env });
	if (r.error) return { ok: false, why: `could not run git: ${r.error.code || r.error.message}` };
	if (r.status !== 0) {
		const msg = (r.stderr || '').trim().split('\n')[0] || `exit ${r.status}`;
		return { ok: false, why: `git ${args[0]} failed: ${msg}` };
	}
	return { ok: true, out: r.stdout.trim() };
}

/**
 * The facts the `source:` line states, computed once; `sourceLine` prints them and `--plan-json` carries them.
 * `sha` is null when git gave none; `uncommitted` is the count of changed files under bin, lib and payload, or
 * null when it is not known; `reason` is why a sha or a count is missing (null when neither is).
 * @param {string} payloadDir  the payload directory init copies from
 * @param {{ env?: NodeJS.ProcessEnv, git?: string }} [o]
 * @returns {{ version: string, sha: string | null, uncommitted: number | null, reason: string | null }}
 */
export function sourceFacts(payloadDir, { env = process.env, git = 'git' } = {}) {
	const root = real(dirname(payloadDir));
	const genv = probeEnv(env);
	const version = versionOf(root);
	const none = (reason) => ({ version, sha: null, uncommitted: null, reason });

	const top = runGit(git, root, ['rev-parse', '--show-toplevel'], genv);
	// A package under the host's node_modules sits INSIDE the host's repository: git finds that
	// one. The checkout counts only when it is its own top level.
	if (!top.ok) {
		// A `.git` that git cannot read is a broken checkout, not an absent one.
		const absent = /not a git repository/i.test(top.why) && !existsSync(join(root, '.git'));
		return none(absent ? 'no git checkout' : `no sha: ${top.why}`);
	}
	if (real(top.out) !== root) return none('no git checkout');

	const sha = runGit(git, root, ['rev-parse', '--short', 'HEAD'], genv);
	if (!sha.ok) return none(`no sha: ${sha.why}`);

	const st = runGit(git, root, ['status', '--porcelain', '--untracked-files=all', '--', ...WATCHED], genv);
	if (!st.ok) return { version, sha: sha.out, uncommitted: null, reason: `changes unknown: ${st.why}` };
	return { version, sha: sha.out, uncommitted: st.out ? st.out.split('\n').length : 0, reason: null };
}

/** The one `source:` line of a report, from `sourceFacts`. */
export function sourceLineOf({ version, sha, uncommitted, reason }) {
	const head = 'source: repo-gates';
	if (!sha) return `${head} ${version} (${reason})`;
	if (reason) return `${head} ${sha} (${reason})`;
	return uncommitted ? `${head} ${sha} + ${uncommitted} uncommitted changes in ${WATCHED.join(', ')}` : `${head} ${sha}`;
}

/**
 * @param {string} payloadDir  the payload directory init copies from
 * @param {{ env?: NodeJS.ProcessEnv, git?: string }} [o]
 * @returns {string}
 */
export function sourceLine(payloadDir, o) {
	return sourceLineOf(sourceFacts(payloadDir, o));
}
