// The home every test process runs in. IMPORT THIS FIRST in every test file:
// importing it is the whole act, it sets the environment of the process, so every
// child the file starts (bd, git, repo-gates, hooks bd's shims run) inherits it
// unless the test builds another one on purpose. A per-call opt-in leaks; this
// cannot be forgotten per call. `node --test` runs each file in its own process,
// so the switch is per file and cannot leak between files.
//
// TMPDIR is switched too: the process gets one root, `rg-test-<pid>-*`, the
// home lives inside it, and os.tmpdir() and every child's mktemp resolve to it. So no
// mkdtemp in a test needs its own removal: the root is removed at normal exit. A killed
// process leaves its root behind, and no signal handler is installed because a handler
// waits for the event loop, so a test file that runs bd synchronously would finish green
// before it ran; instead the next import removes every root whose pid is gone.
//
// bd reads the developer's home: `bd init` consults ~/.claude/settings.json
// (with `beads@beads-marketplace` enabled it writes `{"hooks":{}}` instead of
// its SessionStart `bd prime --hook-json` entry), and it reads and writes
// ~/.beads (machine id, event queue), ~/.config/bd and ~/.dolt. git reads
// ~/.gitconfig and $XDG_CONFIG_HOME/git. So HOME is an empty temp directory made
// for this process, identity comes from a global git config file inside it, and
// the system gitconfig is off. PATH is left alone: node, bd and git resolve to
// real paths; tests that strip PATH build their own and still inherit HOME.
//
// The real home is read from HOME at import time, so a caller that replaces HOME before
// importing this helper gets that replacement as its "real home" (no asdf directory).
//
// The REAL home is still needed for exactly one purpose, tool managers (`realHome`
// is exported for the tests of that). On a machine where npm is an asdf wrapper, it runs
//    `${ASDF_DATA_DIR:-$HOME/.asdf}`, which under the temp HOME is nothing. So
//    ASDF_DATA_DIR (and ASDF_CONFIG_FILE) are set from the real home, only when
//    unset and the path exists. Other tool managers (mise, volta, nvm) are not handled.
//    A shim such as python3 also needs a version file, which asdf looks for from the cwd
//    up and finally in $HOME: so the real home's ~/.tool-versions (tool names and version
//    numbers, nothing else) is copied into the temp home. asdf's env var takes a file
//    name, not a path, so a copy is the one mechanism that works.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/** The developer's home, read before it is replaced. */
export const realHome = process.env.HOME || homedir();

const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return e.code === 'EPERM';
	}
};
const outer = tmpdir();
for (const n of readdirSync(outer)) {
	const pid = /^rg-test-(\d+)-/.exec(n)?.[1];
	if (pid && !alive(Number(pid))) rmSync(join(outer, n), { recursive: true, force: true });
}
const root = mkdtempSync(join(outer, `rg-test-${process.pid}-`));
process.env.TMPDIR = root;
const home = join(root, 'home');
mkdirSync(join(home, '.config'), { recursive: true });
writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = repo-gates test\n\temail = test\n[init]\n\tdefaultBranch = main\n');

for (const [name, rel] of [
	['ASDF_DATA_DIR', '.asdf'],
	['ASDF_CONFIG_FILE', '.asdfrc'],
]) {
	if (!process.env[name] && existsSync(join(realHome, rel))) process.env[name] = join(realHome, rel);
}
if (existsSync(join(realHome, '.asdf')) && existsSync(join(realHome, '.tool-versions'))) copyFileSync(join(realHome, '.tool-versions'), join(home, '.tool-versions'));
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = join(home, '.config');
process.env.GIT_CONFIG_GLOBAL = join(home, '.gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
// scripts/gates.sh waits for a low load average before its first row, with no time limit.
// A test that runs it must not wait on how busy this machine is: the wait is off here, and
// the tests of the wait itself set GATES_MAX_LOAD and read the load from a file.
process.env.GATES_MAX_LOAD = 'off';

const cleanup = () => rmSync(root, { recursive: true, force: true });
process.on('exit', cleanup);

/** The temp home of this process. */
export const bdHome = () => home;

/** process.env (already isolated) plus `extra`. */
export const bdEnv = (extra = {}) => ({ ...process.env, ...extra });
