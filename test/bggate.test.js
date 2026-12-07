// The background gate, each claim by observation in a scratch install: the marked
// gate overlaps a serial one, a failing serial row stops it, and every serial arm
// (--ci, GATES_SERIAL=1, no marker) shows no overlap. Serial rows run in the
// foreground as the serial runner runs them: their stdin and terminal, Ctrl-C reaching
// the row's own handler, Ctrl-\ and a hangup, exit statuses and output. The
// background gate is stopped on every way the runner ends: a failed row, Ctrl-C,
// Ctrl-\ and a hangup through a pty, INT, TERM, QUIT and HUP sent to the runner's pid
// alone (acted on when the running row returns, and at once while waiting at the
// job's turn), and the runner's own exit. Gates sleep a few seconds at most and are
// polled against a deadline, not waited on for a fixed time.
//
// Every process a host starts carries that host's marker (the `rgm<n>` argument of
// its scripts, and the digits <n> ending every sleep's duration), and every test ends
// by asserting, with pgrep, that nothing carrying its marker still runs. The tests run
// concurrently; each has its own host.
import './lib/home.js';
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, test } from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'bin', 'repo-gates.js');
const BASH = existsSync('/bin/bash') ? '/bin/bash' : 'bash';
const GATES = 'scripts/gates.sh';
const execFileP = promisify(execFile);
const git = async (cwd, ...args) => (await execFileP('git', args, { cwd, encoding: 'utf8' })).stdout;

// The background gate: records its pid, starts its sleep and records that pid, then
// its start (so `start` means both pids are on disk), sleeps, records its end.
// BG_MODE=term traps TERM and leaves a marker; BG_MODE=ignore ignores TERM, so only KILL ends it.
const BG = `echo $$ > "$T/bgpid"
case "\${BG_MODE:-}" in
term) trap 'echo got > "$T/termmark"; kill "$!"; exit 0' TERM ;;
ignore) trap '' TERM ;;
esac
echo "bg-log-line-\${BG_MARK:-x}"
sleep "$BG_SLEEP" &
echo $! > "$T/bgsleep"
: > "$T/start"
wait "$!"
: > "$T/end"
exit "\${BG_RC:-0}"
`;
// The serial gate: waits (bounded) for the background gate to start, then records
// whether it saw the background gate running. SER_SLEEP makes it sleep, between the
// serstart and serend files (serend holds the sleep's status); SER_RC makes it fail
// afterwards. SER_KILL_SH=1 makes it kill the row's own sh with KILL.
const SERIAL = `i=0
while [ ! -e "$T/start" ] && [ "$i" -lt "\${POLL:-100}" ]; do sleep 0.05; i=$((i + 1)); done
if [ -e "$T/start" ] && [ ! -e "$T/end" ]; then echo overlap > "$T/obs"; else echo none > "$T/obs"; fi
[ -z "\${SER_KILL_SH:-}" ] || { kill -KILL "$PPID"; exit 0; }
if [ -n "\${SER_SLEEP:-}" ]; then sleep "$SER_SLEEP" & echo $! > "$T/sersleep"; : > "$T/serstart"; wait "$!"; echo $? > "$T/serend"; fi
exit "\${SER_RC:-0}"
`;
// A serial row whose sleep is in the foreground, so a terminal's signal reaches it.
const FGROW = `i=0
while [ ! -e "$T/start" ] && [ "$i" -lt "\${POLL:-100}" ]; do sleep 0.05; i=$((i + 1)); done
echo $$ > "$T/serpid"
: > "$T/serstart"
sleep "$SER_SLEEP"
: > "$T/serend"
`;
// Serial rows for the terminal and stdin claims.
const STDIN = `read x; echo "got=[$x]" > "$T/stdin"
`;
const TTY = `printf 'prompt> ' > /dev/tty; : > "$T/serstart"; read x < /dev/tty; echo "got=[$x]" > "$T/tty"
`;
const CHILD = `sleep "$CHILD_SLEEP" & echo $! > "$T/childpid"; exit 0
`;
const LOTS = `i=0
while [ "$i" -lt 10000 ]; do echo "out-$i"; echo "err-$i" >&2; i=$((i + 1)); done
exit "\${LOTS_RC:-0}"
`;
// Three rows that clean up on Ctrl-C, each its own way: a bash script that traps INT
// only, a node script whose SIGINT handler takes 1.5 s, a python script with a
// try/finally. Each makes $T/tmpd, and only its cleanup removes it and writes $T/cleanup.
const INTROW = `mkdir -p "$T/tmpd"
trap 'echo bash > "$T/cleanup"; rm -rf "$T/tmpd"; kill "$S" 2>/dev/null; exit 0' INT
sleep "\${INT_SLEEP:-$SER_SLEEP}" & S=$!
: > "$T/serstart"
: > "$T/intstart"
wait "$S"
`;
const NODEROW = `const fs = require('node:fs');
const T = process.env.T;
fs.mkdirSync(T + '/tmpd', { recursive: true });
process.on('SIGINT', () => setTimeout(() => { fs.rmSync(T + '/tmpd', { recursive: true }); fs.writeFileSync(T + '/cleanup', 'node'); process.exit(0); }, 1500));
fs.writeFileSync(T + '/serstart', '');
setTimeout(() => {}, 10000);
`;
const PYROW = `import os, shutil, time
T = os.environ['T']
os.makedirs(T + '/tmpd', exist_ok=True)
try:
    open(T + '/serstart', 'w').close()
    time.sleep(10)
finally:
    shutil.rmtree(T + '/tmpd')
    open(T + '/cleanup', 'w').write('python')
`;
// A pty whose session leader acts as a job-control shell does: it starts the runner
// in its own process group, gives that group the terminal, passes a hangup on to it,
// and reports how the runner ended. Once the ready file exists the driver types Ctrl-C
// or Ctrl-\ or a line, or hangs up (closes the master), and prints the runner's end
// as JSON, with the ms from that action to the runner's end. Written under each
// test's own scratch dir.
const PTY = `import json, os, pty, select, signal, sys, time
ready, action, cmd = sys.argv[1], sys.argv[2], sys.argv[3:]
rp, wp = os.pipe()
pid, fd = pty.fork()
if pid == 0:
    os.close(rp)
    for s in (signal.SIGTTOU, signal.SIGINT, signal.SIGQUIT):
        signal.signal(s, signal.SIG_IGN)
    gc = os.fork()
    if gc == 0:
        os.setpgid(0, 0)
        os.tcsetpgrp(0, os.getpid())
        for s in (signal.SIGTTOU, signal.SIGINT, signal.SIGQUIT):
            signal.signal(s, signal.SIG_DFL)
        os.close(wp)
        os.execvp(cmd[0], cmd)
    try:
        os.setpgid(gc, gc)
    except OSError:
        pass
    def hup(*_):
        try:
            os.killpg(gc, signal.SIGHUP)
            os.killpg(gc, signal.SIGCONT)
        except OSError:
            pass
    signal.signal(signal.SIGHUP, hup)
    while True:
        try:
            _, st = os.waitpid(gc, 0)
            break
        except InterruptedError:
            continue
    res = {'signal': os.WTERMSIG(st) if os.WIFSIGNALED(st) else None, 'status': None if os.WIFSIGNALED(st) else os.WEXITSTATUS(st), 'end': time.time()}
    os.write(wp, json.dumps(res).encode())
    os._exit(0)
os.close(wp)
out, acted, deadline = b'', None, time.time() + 20
def drain(wait):
    global out
    while fd is not None:
        r, _, _ = select.select([fd], [], [], wait)
        if not r:
            return
        try:
            b = os.read(fd, 4096)
        except OSError:
            return
        if not b:
            return
        out += b
while True:
    p, _ = os.waitpid(pid, os.WNOHANG)
    if p == pid:
        break
    drain(0.02) if fd is not None else time.sleep(0.02)
    if acted is None and action != 'none' and os.path.exists(ready):
        acted = time.time()
        if action == 'int':
            os.write(fd, b'\\x03')
        elif action == 'quit':
            os.write(fd, b'\\x1c')
        elif action == 'hup':
            os.close(fd)
            fd = None
        elif action.startswith('type:'):
            os.write(fd, action[5:].encode() + b'\\n')
    if time.time() > deadline:
        os.killpg(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        print(json.dumps({'hung': True, 'status': None, 'signal': None, 'ms': None, 'out': out.decode('utf8', 'replace')}))
        sys.exit(0)
drain(0.1)
raw = os.read(rp, 4096)
res = json.loads(raw) if raw else {'status': None, 'signal': None, 'end': time.time()}
end = res.pop('end')
res.update({'hung': False, 'acted': acted, 'ms': int((end - acted) * 1000) if acted else None, 'out': out.decode('utf8', 'replace').replace('\\r', '')})
print(json.dumps(res))
`;
const PYTHON = spawnSync('python3', ['-I', '-c', 'import pty, select'], { encoding: 'utf8' }).status === 0 ? 'python3' : null;
const NO_PTY = PYTHON ? false : 'no python3 with the pty module on PATH, so no pty can be driven from here';
// Two things the gates' own claims take from macOS and that Linux does not give.
// QUIT_FATAL: can a bash script end itself by SIGQUIT? bash 3.2 can. bash 5.3.9 (Ubuntu 26.04)
// cannot: it sets SIGQUIT to ignored at start and sets it ignored again after `trap - QUIT`
// (strace: rt_sigaction(SIGQUIT, SIG_IGN) right before kill(self, SIGQUIT)), so `kill -QUIT $$`
// returns and the script goes on. A runner that wants to end "by QUIT" there ends by its
// `exit 131`, the status a shell reports for a death by signal 3; a QUIT sent to a serial runner
// that has no trap does not end it at all, and it reports the killed row as FAIL (exit 131).
// SH_IS_BASH: is `sh`, which every row runs under (`sh -c`), bash? On macOS it is (3.2, posix
// mode), and that bash waits for a row that handled Ctrl-C and returned 0. On Debian and Ubuntu
// `sh` is dash, which takes the tty's SIGINT itself and dies of it, and the runner, whose
// foreground child died of SIGINT, ends by SIGINT too, though the row handled it.
const QUIT_FATAL = spawnSync(BASH, ['-c', 'trap - QUIT; kill -QUIT $$; exit 0'], { encoding: 'utf8' }).signal === 'SIGQUIT';
const SH_IS_BASH = spawnSync('sh', ['-c', 'printf %s "$BASH_VERSION"'], { encoding: 'utf8' }).stdout !== '';
// The job-control notices bash can print; none may reach a run's output unless the
// serial runner prints it too.
const NOTICE = /Terminated|Killed|Done|Stopped|Hangup|Quit|\[\d+\]/;
// bash 3.2's rare line at the job's `set -m` fork on macOS, documented in gates.sh and
// kept by the hub's ruling; a check of a run's exact output removes it first.
const SETPGID = /^.*child setpgid \(\d+ to \d+\): Operation not permitted\n/gm;

let seq = 0;
const marks = new Map();
/** A scratch install whose first row is `serial` (its command `serialCmd`, @M@ standing for the host's marker). `edit` changes the rendered gates.sh. */
async function host(scripts = { test: 'bash scripts/t-bg.sh @M@' }, serialCmd = 'bash scripts/t-serial.sh @M@', edit = (s) => s) {
	const dir = mkdtempSync(join(tmpdir(), 'repo-gates-bg-'));
	const mark = `${(process.pid % 900) + 100}${String(++seq).padStart(3, '0')}`;
	marks.set(dir, mark);
	const sub = (s) => s.replaceAll('@M@', `rgm${mark}`);
	const files = {
		'package.json': JSON.stringify({ name: 'fx', version: '1.0.0', scripts: Object.fromEntries(Object.entries(scripts).map(([k, v]) => [k, sub(v)])) }, null, 2),
		'scripts/t-bg.sh': BG,
		'scripts/t-serial.sh': SERIAL,
		'scripts/t-fg.sh': FGROW,
		'scripts/t-stdin.sh': STDIN,
		'scripts/t-tty.sh': TTY,
		'scripts/t-child.sh': CHILD,
		'scripts/t-lots.sh': LOTS,
		'scripts/t-int.sh': INTROW,
		'scripts/t-node.js': NODEROW,
		'scripts/t-py.py': PYROW,
	};
	for (const [p, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, p)), { recursive: true });
		writeFileSync(join(dir, p), body);
	}
	await git(dir, 'init', '-q');
	await git(dir, 'config', 'user.email', 'test');
	await git(dir, 'config', 'user.name', 't');
	await git(dir, 'add', '-A');
	await git(dir, 'commit', '-qm', 'init');
	await execFileP(process.execPath, [CLI, 'init'], { cwd: dir, encoding: 'utf8' });
	// A serial row in front of the others, so the background gate starts before it.
	const f = join(dir, GATES);
	const before = readFileSync(f, 'utf8');
	const after = sub(edit(before.replace(/^NAMES=\(/m, 'NAMES=(serial ').replace(/^CMDS=\(\n/m, `CMDS=(\n\t"${sub(serialCmd)}"\n`)));
	assert.notEqual(after, before);
	writeFileSync(f, after);
	await git(dir, 'add', '-A');
	await git(dir, 'commit', '-qm', 'gates');
	return dir;
}
/** The observation directory, outside the repo so the tree stays clean and a stamp is possible. */
const scratchOf = (dir) => {
	const t = `${dir}-obs`;
	mkdirSync(t, { recursive: true });
	return t;
};
/** The run's environment: every sleep's duration ends in the host's marker digits. */
const envOf = (dir, env) => {
	const e = { ...process.env, T: scratchOf(dir), BG_SLEEP: '1', ...env };
	for (const k of ['BG_SLEEP', 'SER_SLEEP', 'CHILD_SLEEP', 'INT_SLEEP']) {
		if (e[k]) e[k] = `${e[k].includes('.') ? e[k] : `${e[k]}.0`}${marks.get(dir)}`;
	}
	return e;
};
/** Start the runner without waiting; `done` resolves with its exit status and output so far in `out()`. */
const launch = (dir, args = [], env = {}, input = undefined) => {
	const child = spawn(BASH, [GATES, ...args], { cwd: dir, env: envOf(dir, env) });
	let out = '';
	child.stdout.on('data', (d) => (out += d));
	child.stderr.on('data', (d) => (out += d));
	child.stdin.end(input);
	const done = new Promise((res) => child.on('close', (status, sig) => res({ status, sig, out })));
	return { child, done, out: () => out };
};
const run = (dir, args = [], env = {}, input = undefined) => launch(dir, args, env, input).done;
/** A recorded pid. An empty or partial file is refused: Number('') is 0, and kill(0, 0) succeeds for the caller's own group. */
const pidOf = (dir, f) => {
	const p = Number(readFileSync(join(scratchOf(dir), f), 'utf8'));
	assert.ok(Number.isInteger(p) && p > 1, `${f} holds no pid: ${JSON.stringify(readFileSync(join(scratchOf(dir), f), 'utf8'))}`);
	return p;
};
/** When a gate wrote the file, in ms since the epoch: a gate's own clock, not this process's event loop. */
const mtimeOf = (dir, f) => statSync(join(scratchOf(dir), f)).mtimeMs;
const has = (dir, f) => existsSync(join(scratchOf(dir), f));
/** The runner on a pty, `action` taken once the ready file exists (see PTY). */
const runPty = async (dir, action, args = [], env = {}, ready = 'serstart') => {
	const drv = join(scratchOf(dir), 'ptydrive.py');
	writeFileSync(drv, PTY);
	const { stdout } = await execFileP(PYTHON, ['-I', drv, join(scratchOf(dir), ready), action, BASH, GATES, ...args], { cwd: dir, encoding: 'utf8', env: envOf(dir, env) });
	return JSON.parse(stdout);
};
const obs = (dir) => (has(dir, 'obs') ? readFileSync(join(scratchOf(dir), 'obs'), 'utf8').trim() : 'missing');
const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const stamp = (dir) => join(dir, '.git', 'gates-ok');
/** Poll until `fn` holds, or the deadline, so the check is not a fixed wait. */
const until = async (fn, ms = 5000) => {
	const end = Date.now() + ms;
	while (Date.now() < end && !fn()) await new Promise((r) => setTimeout(r, 20));
	return fn();
};
/** The pids of every process still carrying the host's marker. */
const markedPids = (dir) => {
	const m = marks.get(dir);
	const r = spawnSync('pgrep', ['-f', `rgm${m}|^sleep [0-9]+\\.[0-9]*${m}$`], { encoding: 'utf8' });
	return r.stdout.split('\n').filter(Boolean).map(Number);
};
/** Whether the host's sleep of `secs` has exec'd (its pid shows the sleep's own command line). */
const sleeping = (dir, secs) => spawnSync('pgrep', ['-f', `^sleep ${secs}\\.0${marks.get(dir)}$`], { encoding: 'utf8' }).stdout.trim() !== '';
/** Nothing of this host's may still run: assert it, after killing any leftover so no later test inherits it. */
const noneLeft = async (...dirs) => {
	for (const dir of dirs) {
		const gone = await until(() => markedPids(dir).length === 0, 2000);
		const left = markedPids(dir);
		const ps = left.length ? spawnSync('ps', ['-o', 'pid=,ppid=,pgid=,stat=,command=', '-p', left.join(',')], { encoding: 'utf8' }).stdout : '';
		for (const p of left) {
			try {
				process.kill(p, 'SIGKILL');
			} catch {}
		}
		assert.equal(gone, true, `still running with marker rgm${marks.get(dir)}:\n${ps}`);
	}
};
/** At this moment the background gate's sleeper must already be gone (or go within `ms`). */
const bgGone = (dir, ms = 300) => until(() => !alive(pidOf(dir, 'bgsleep')), ms);

describe('the background gate', { concurrency: 6 }, () => {
	test('the marked gate overlaps a serial row, and the table keeps declared order', async () => {
		const dir = await host();
		assert.match(readFileSync(join(dir, GATES), 'utf8'), /^BG_ROW=test$/m);
		const r = await run(dir);
		assert.equal(r.status, 0, r.out);
		assert.equal(obs(dir), 'overlap', 'the serial row must see the background gate running');
		const at = ['serial', 'ci-skips', 'test'].map((n) => r.out.search(new RegExp(`^  ${n}\\s+ok`, 'm')));
		assert.ok(at.every((n) => n >= 0) && at[0] < at[1] && at[1] < at[2], `rows out of order: ${at}\n${r.out}`);
		assert.equal(readFileSync(stamp(dir), 'utf8').trim(), (await git(dir, 'rev-parse', 'HEAD')).trim());
		assert.doesNotMatch(r.out, NOTICE);
		await noneLeft(dir);
	});

	test("the background row prints the job's own duration, not the wait at its turn", async () => {
		const dir = await host();
		const r = await run(dir, ['--no-stamp'], { BG_SLEEP: '2.2', SER_SLEEP: '3.5' });
		assert.equal(r.status, 0, r.out);
		const secs = Number(/^ {2}test\s+ok\s+(\d+)s$/m.exec(r.out)?.[1]);
		// The wait at its turn is about 0s; the job's own run is at least its 2.2s sleep (more under load).
		assert.ok(secs >= 2, `the job slept 2.2s and finished before its turn, yet its row says ${secs}s:\n${r.out}`);
		await noneLeft(dir);
	});

	test('a failing serial row stops the background gate: process gone, no stamp, row says stopped', async () => {
		const dir = await host();
		const r = await run(dir, [], { BG_SLEEP: '30', SER_RC: '1' });
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /test was running in the background and was stopped/);
		assert.doesNotMatch(r.out, /^  test\s+ok/m);
		assert.doesNotMatch(r.out, NOTICE);
		const pid = pidOf(dir, 'bgpid');
		assert.ok(pid > 1);
		assert.equal(await until(() => !alive(pid) && !alive(pidOf(dir, 'bgsleep')), 1000), true, `background pid ${pid} still running`);
		assert.equal(has(dir, 'end'), false, 'the stopped gate must not have finished');
		assert.equal(existsSync(stamp(dir)), false);
		await noneLeft(dir);
	});

	test('a failing background gate with green serial rows: non-zero, no stamp, its log shown', async () => {
		const dir = await host();
		const r = await run(dir, [], { BG_RC: '3', BG_MARK: 'unique-7731' });
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /^bg-log-line-unique-7731$/m, 'the failed background row must show its log');
		assert.match(r.out, /^ {2}test\s+FAIL\s+\d+s {2}\(exit 3\)/m);
		assert.match(r.out, /--- last 25 lines of .*test\.log ---/);
		assert.match(r.out, /gates FAILED at 'test'/);
		assert.doesNotMatch(r.out, NOTICE);
		assert.equal(existsSync(stamp(dir)), false);
		await noneLeft(dir);
	});

	test('--ci and GATES_SERIAL=1 run in series: no overlap', async () => {
		for (const [args, env] of [
			[['--ci'], {}],
			[[], { GATES_SERIAL: '1' }],
		]) {
			const dir = await host();
			const r = await run(dir, args, { ...env, POLL: '6' });
			assert.equal(r.status, 0, r.out);
			assert.equal(obs(dir), 'none', `${args}${JSON.stringify(env)} overlapped`);
			assert.match(r.out, /^ {2}test\s+ok/m);
			await noneLeft(dir);
		}
	});

	test('no unit-test gate: the marker is empty and the run is serial', async () => {
		const dir = await host({});
		const sh = readFileSync(join(dir, GATES), 'utf8');
		assert.match(sh, /^BG_ROW=""$/m);
		assert.doesNotMatch(sh, /^NAMES=.*\btest\b/m);
		const r = await run(dir, [], { POLL: '6' });
		assert.equal(r.status, 0, r.out);
		assert.equal(obs(dir), 'none');
		await noneLeft(dir);
	});

	test('a BG_ROW that names no gate is BROKEN, before any gate runs', async () => {
		const dir = await host(undefined, undefined, (s) => s.replace(/^BG_ROW=test$/m, 'BG_ROW=no-such-gate'));
		const r = await run(dir);
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /gates is BROKEN — BG_ROW names 'no-such-gate', which is not a gate/);
		assert.equal(has(dir, 'start'), false, 'no gate may have started');
		await noneLeft(dir);
	});

	test('GATES_BG_NICE outside 0-19 or not a number, or GATES_TEST_BG_GRACE not a number, is refused before any gate runs', async () => {
		const dir = await host();
		for (const [k, bad, msg] of [
			['GATES_BG_NICE', '20', /GATES_BG_NICE must be a whole number from 0 to 19/],
			['GATES_BG_NICE', 'abc', /GATES_BG_NICE must be a whole number from 0 to 19/],
			['GATES_BG_NICE', '-1', /GATES_BG_NICE must be a whole number from 0 to 19/],
			['GATES_TEST_BG_GRACE', '0.5', /GATES_TEST_BG_GRACE must be a whole number of seconds/],
		]) {
			const r = await run(dir, [], { [k]: bad });
			assert.equal(r.status, 2, r.out);
			assert.match(r.out, msg);
			assert.equal(has(dir, 'start'), false, 'no gate may have started');
		}
		assert.equal((await run(dir, [], { GATES_BG_NICE: '19' })).status, 0);
		await noneLeft(dir);
	});

	// ── The stop: TERM to the job's group, then KILL after the grace, by the clock. The
	// stop starts when the failing row returns, just after it wrote obs; the runner's
	// start and the job's own start-up are not part of it, so they are not measured.
	test('the stop sends TERM first: a gate that traps TERM gets it and dies inside the grace period', async () => {
		const dir = await host();
		const r = await run(dir, [], { BG_MODE: 'term', BG_SLEEP: '31', SER_RC: '1' });
		const took = Date.now() - mtimeOf(dir, 'obs');
		assert.equal(r.status, 1, r.out);
		assert.ok(took < 4000, `the TERM-trapping gate was held for the whole grace period: the run ended ${took}ms after the failing row`);
		assert.equal(has(dir, 'termmark'), true, 'the gate never saw TERM');
		assert.equal(await until(() => !alive(pidOf(dir, 'bgpid')) && !alive(pidOf(dir, 'bgsleep')), 1000), true);
		await noneLeft(dir);
	});

	for (const [grace, lo, hi] of [
		[undefined, 5000, 7500],
		['1', 1000, 3000],
	]) {
		test(`the stop sends KILL after the grace period (${grace ?? 'default 5'}s): a gate that ignores TERM is gone afterwards`, async () => {
			const dir = await host();
			const r = await run(dir, [], { BG_MODE: 'ignore', BG_SLEEP: '31', SER_RC: '1', ...(grace ? { GATES_TEST_BG_GRACE: grace } : {}) });
			const took = Date.now() - mtimeOf(dir, 'obs');
			assert.equal(r.status, 1, r.out);
			assert.ok(took >= lo && took < hi, `the run ended ${took}ms after the failing row, outside ${lo}-${hi}ms`);
			assert.match(r.out, /test was running in the background and was stopped/);
			assert.equal(await until(() => !alive(pidOf(dir, 'bgpid')) && !alive(pidOf(dir, 'bgsleep')), 1000), true, 'the gate survived KILL');
			assert.doesNotMatch(r.out, NOTICE);
			await noneLeft(dir);
		});
	}

	test('a background gate that failed before a serial row failed is reported with its exit and its log', async () => {
		const dir = await host();
		const r = await run(dir, [], { BG_SLEEP: '0.2', BG_RC: '3', BG_MARK: 'd4-5521', SER_RC: '1', SER_SLEEP: '1.5' });
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /test finished in the background with exit 3/);
		assert.match(r.out, /^bg-log-line-d4-5521$/m);
		assert.match(r.out, /gates FAILED at 'serial'/);
		assert.equal(existsSync(stamp(dir)), false);
		await noneLeft(dir);
	});

	// ── A signal sent to the runner's pid alone. While a serial row runs, bash runs the
	// trap only once that foreground row returns: the row is not touched, finishes, and
	// then the runner stops the job and ends, 130 on INT, 143 on TERM, by the same
	// signal on QUIT and HUP. Times are the gates' own: the job traps TERM and writes
	// termmark when the stop reaches it, so "acted on when the row returns" is serend's
	// write, then termmark's, and the event loop's lag here measures nothing.
	for (const [sig, code] of [
		['SIGTERM', 143],
		['SIGINT', 130],
		['SIGQUIT', QUIT_FATAL ? null : 131],
		['SIGHUP', null],
	]) {
		test(`${sig} to the runner's pid during a serial row: acted on when the row returns, the row untouched, then the background gate stopped`, async () => {
			const dir = await host();
			const { child, done, out } = launch(dir, [], { BG_MODE: 'term', BG_SLEEP: '31', SER_SLEEP: '1.5' });
			assert.equal(await until(() => has(dir, 'serstart')), true, 'the serial row never started');
			await new Promise((r) => setTimeout(r, 300));
			assert.equal(has(dir, 'serend'), false, 'the row ended before the signal; nothing was measured');
			child.kill(sig);
			const r = await done;
			// The base runner on TERM, QUIT and HUP dies at once and leaves the row running: serend must already exist.
			assert.equal(has(dir, 'serend'), true, `the runner ended before the row did\n${r.out}`);
			assert.equal(readFileSync(join(scratchOf(dir), 'serend'), 'utf8').trim(), '0', "the row's sleep was signalled: the row must be left to its own end");
			assert.equal(has(dir, 'termmark'), true, `the stop never reached the background gate\n${r.out}`);
			const gap = mtimeOf(dir, 'termmark') - mtimeOf(dir, 'serend');
			assert.ok(gap >= 0, `the background gate was stopped ${-gap}ms before the row ended`);
			// Far below the job's 31 s and the 5 s grace: what a runner that waited for either would show.
			assert.ok(gap < 1000, `the background gate was stopped ${gap}ms after the row ended\n${r.out}`);
			if (code === null) assert.equal(r.sig, sig, `the runner must end by ${sig}: ${JSON.stringify(r)}`);
			else assert.equal(r.status, code, r.out);
			assert.equal(await bgGone(dir), true, 'the background gate survived the runner');
			assert.match(out().replace(SETPGID, ''), /^ {2}serial\s+$/, `the stop must print nothing after the row's name:\n${r.out}`);
			assert.equal(existsSync(stamp(dir)), false);
			await noneLeft(dir);
		});

		// Between rows the runner runs its own code, builtins and commands of milliseconds;
		// a loop of builtins, injected between two rows for up to 5 s, stands for that time
		// here (bash runs a pending trap after each command). The loop writes between-end
		// if it runs out, which a runner acting at once never lets it do.
		test(`${sig} to the runner's pid between rows: acted on at once`, async () => {
			const dir = await host(undefined, undefined, (s) =>
				s.replace(
					/^for i in "\$\{!NAMES\[@\]\}"; do\n\tname="\$\{NAMES\[\$i\]\}"\n/m,
					(m) => `${m}\t[ "$name" != ci-skips ] || { : > "$T/between"; rg_end=$((SECONDS + 5)); while [ "$SECONDS" -le "$rg_end" ]; do :; done; : > "$T/between-end"; }\n`,
				),
			);
			const { child, done, out } = launch(dir, [], { BG_MODE: 'term', BG_SLEEP: '31' });
			assert.equal(await until(() => has(dir, 'between')), true, `the runner never reached the gap between rows:\n${out()}`);
			const t0 = Date.now();
			child.kill(sig);
			const r = await done;
			assert.equal(has(dir, 'between-end'), false, `the runner waited out the gap between rows\n${r.out}`);
			assert.equal(has(dir, 'termmark'), true, `the stop never reached the background gate\n${r.out}`);
			const took = mtimeOf(dir, 'termmark') - t0;
			assert.ok(took < 1000, `the background gate was stopped ${took}ms after the signal\n${r.out}`);
			if (code === null) assert.equal(r.sig, sig, `the runner must end by ${sig}: ${JSON.stringify(r)}`);
			else assert.equal(r.status, code, r.out);
			assert.equal(await bgGone(dir), true, 'the background gate survived the runner');
			assert.doesNotMatch(r.out, NOTICE);
			assert.equal(existsSync(stamp(dir)), false);
			await noneLeft(dir);
		});

		test(`${sig} to the runner's pid while it waits for the background gate at its turn: acted on at once`, async () => {
			const dir = await host();
			const { child, done, out } = launch(dir, [], { BG_MODE: 'term', BG_SLEEP: '31' });
			assert.equal(await until(() => /^ {2}test\s+$/m.test(out())), true, `the runner never reached the job's turn:\n${out()}`);
			const t0 = Date.now();
			child.kill(sig);
			const r = await done;
			assert.equal(has(dir, 'end'), false, `the runner waited for the background gate to finish\n${r.out}`);
			assert.equal(has(dir, 'termmark'), true, `the stop never reached the background gate\n${r.out}`);
			const took = mtimeOf(dir, 'termmark') - t0;
			assert.ok(took < 1000, `the background gate was stopped ${took}ms after the signal\n${r.out}`);
			if (code === null) assert.equal(r.sig, sig, `the runner must end by ${sig}: ${JSON.stringify(r)}`);
			else assert.equal(r.status, code, r.out);
			assert.equal(await bgGone(dir), true, 'the background gate survived the runner');
			assert.doesNotMatch(r.out, NOTICE);
			assert.equal(existsSync(stamp(dir)), false);
			await noneLeft(dir);
		});
	}

	// ── The runner's own exit by another path runs the EXIT trap, which stops the job.
	for (const [what, line] of [
		['a set -u error', 'rg_fault() { echo "$rg_no_such_variable"; }'],
		['an `exit` in a helper', 'rg_fault() { exit 7; }'],
	]) {
		test(`the runner's own exit by ${what} while the background gate runs stops it`, async () => {
			const dir = await host(undefined, undefined, (s) => s.replace(/^for i in "\$\{!NAMES\[@\]\}"; do\n\tname=/m, (m) => `${line}\nwhile [ ! -e "$T/start" ]; do sleep 0.05; done\nrg_fault\n${m}`));
			const r = await run(dir, [], { BG_SLEEP: '31' });
			assert.notEqual(r.status, 0, r.out);
			if (what.includes('set -u')) assert.match(r.out, /rg_no_such_variable: unbound variable/);
			else assert.equal(r.status, 7, r.out);
			assert.equal(has(dir, 'start'), true, 'the background gate never started');
			assert.equal(await bgGone(dir), true, 'the background gate survived the runner');
			assert.equal(existsSync(stamp(dir)), false);
			await noneLeft(dir);
		});
	}

	// ── Serial rows in the foreground, as the serial runner runs them. With no gate
	// marked the runner sets no trap, so what each row sees is the serial runner's.
	test("a serial row keeps the runner's stdin: a non-final command reads it, the last command reads nothing", async () => {
		for (const [cmd, want] of [
			['bash scripts/t-stdin.sh @M@ && true', 'got=[typed-line]'],
			['bash scripts/t-stdin.sh @M@', 'got=[]'],
		]) {
			for (const scripts of [{}, undefined]) {
				const dir = await host(scripts, cmd);
				const r = await run(dir, ['--no-stamp'], {}, 'typed-line\n');
				assert.equal(r.status, 0, r.out);
				assert.equal(readFileSync(join(scratchOf(dir), 'stdin'), 'utf8').trim(), want, cmd);
				await noneLeft(dir);
			}
		}
	});

	test('a serial row that reads /dev/tty on a terminal gets it, and the run finishes, with and without a marked gate', { skip: NO_PTY }, async () => {
		for (const scripts of [{}, undefined]) {
			const dir = await host(scripts, 'bash scripts/t-tty.sh @M@');
			const r = await runPty(dir, 'type:hello-tty', ['--no-stamp']);
			assert.equal(r.hung, false, r.out);
			assert.equal(r.status, 0, JSON.stringify(r));
			assert.equal(readFileSync(join(scratchOf(dir), 'tty'), 'utf8').trim(), 'got=[hello-tty]');
			assert.match(r.out, /^ {2}serial\s+prompt> hello-tty\nok/m);
			await noneLeft(dir);
		}
	});

	// Ctrl-C reaches the running row directly, and the row's own cleanup runs to its end.
	// With no gate marked the run then goes on as the serial runner's does: a row that
	// handled INT and exited 0 is `ok`; python ends by SIGINT after its finally, and so
	// does the runner. With a gate marked the runner stops the job as soon as the row
	// has returned and ends with 130; a TERM-ignoring job takes the grace more.
	for (const [label, cmd, handles, baseEnd] of [
		['a bash row that traps INT only', 'bash scripts/t-int.sh @M@', 0, SH_IS_BASH ? { status: 0, signal: null } : { status: null, signal: 2 }],
		['a node row whose SIGINT handler takes 1.5 s', `${process.execPath} scripts/t-node.js @M@`, 1500, SH_IS_BASH ? { status: 0, signal: null } : { status: null, signal: 2 }],
		['a python row with try/finally', 'python3 scripts/t-py.py @M@', 0, { status: null, signal: 2 }],
	]) {
		test(`Ctrl-C on a terminal, no gate marked: ${label} cleans up, and the run ends as the serial runner's`, { skip: NO_PTY }, async () => {
			const dir = await host({}, cmd);
			const r = await runPty(dir, 'int', ['--no-stamp'], { SER_SLEEP: '9' });
			assert.equal(r.hung, false, r.out);
			assert.equal(readFileSync(join(scratchOf(dir), 'cleanup'), 'utf8').trim() !== '', true);
			assert.equal(has(dir, 'tmpd'), false, "the row's cleanup did not remove its temp dir");
			assert.deepEqual({ status: r.status, signal: r.signal }, baseEnd, JSON.stringify(r));
			if (baseEnd.status === 0) assert.match(r.out, /^ {2}serial\s+\^Cok\s+\d+s\n {2}ci-skips\s+ok/m);
			else assert.equal(r.out, `  ${'serial'.padEnd(22)} ^C`);
			assert.ok(r.ms >= handles, `the run ended ${r.ms}ms after Ctrl-C, before the row's ${handles}ms handler`);
			await noneLeft(dir);
		});

		test(`Ctrl-C on a terminal with a gate marked: ${label} cleans up, then the background gate is stopped at once`, { skip: NO_PTY }, async () => {
			const ignore = handles === 0 && cmd.includes('t-int.sh');
			const dir = await host(undefined, cmd);
			const go = until(() => has(dir, 'serstart') && has(dir, 'start'), 10000).then((ok) => ok && writeFileSync(join(scratchOf(dir), 'go'), ''));
			const r = await runPty(dir, 'int', [], { SER_SLEEP: '9', BG_SLEEP: '31', BG_MODE: ignore ? 'ignore' : 'term', ...(ignore ? { GATES_TEST_BG_GRACE: '1' } : {}) }, 'go');
			await go;
			assert.equal(r.hung, false, r.out);
			assert.equal(has(dir, 'cleanup'), true, "the row's cleanup never ran");
			assert.equal(has(dir, 'tmpd'), false, "the row's cleanup did not remove its temp dir");
			assert.equal(r.status, 130, JSON.stringify(r));
			// A TERM-ignoring job ends by KILL, which it cannot record: the run's end, by the pty's
			// leader. Otherwise the job's own record of the stop's TERM, from the Ctrl-C.
			const [lo, hi] = ignore ? [1000, 3000] : [handles, handles + 1000];
			if (!ignore) assert.equal(has(dir, 'termmark'), true, `the stop never reached the background gate\n${r.out}`);
			const ms = ignore ? r.ms : mtimeOf(dir, 'termmark') - r.acted * 1000;
			assert.ok(ms >= lo && ms < hi, `the ${ignore ? 'run ended' : 'background gate was stopped'} ${ms}ms after Ctrl-C, outside ${lo}-${hi}ms`);
			assert.equal(await bgGone(dir), true, 'the background gate survived the runner');
			assert.doesNotMatch(r.out, NOTICE);
			assert.equal(existsSync(stamp(dir)), false);
			await noneLeft(dir);
		});
	}

	test("after the background gate's row the traps are gone: Ctrl-C to a later row that handles it lets the run go on, as the serial runner does", { skip: NO_PTY }, async () => {
		const dir = await host(undefined, undefined, (s) => s.replace(/^NAMES=\((.*)\)$/m, 'NAMES=($1 later)').replace(/^(CMDS=\(\n(?:\t.*\n)*)\)$/m, '$1\t"bash scripts/t-int.sh @M@"\n)'));
		assert.match(readFileSync(join(dir, GATES), 'utf8'), /^NAMES=\(serial ci-skips test later\)$/m);
		const r = await runPty(dir, 'int', ['--no-stamp'], { BG_SLEEP: '0.5', INT_SLEEP: '9' }, 'intstart');
		assert.equal(r.hung, false, r.out);
		assert.equal(has(dir, 'tmpd'), false, "the row's cleanup did not remove its temp dir");
		assert.deepEqual({ status: r.status, signal: r.signal }, SH_IS_BASH ? { status: 0, signal: null } : { status: null, signal: 2 }, JSON.stringify(r));
		assert.match(r.out, SH_IS_BASH ? /^ {2}test\s+ok\s+\d+s\n {2}later\s+\^Cok/m : /^ {2}test\s+ok\s+\d+s\n {2}later\s+\^C$/m);
		await noneLeft(dir);
	});

	// Ctrl-\ and a hangup end the row by its signal, as on the serial runner, and the
	// runner by the same signal; with a gate marked the job is stopped first.
	for (const [action, key, sig] of [
		['quit', 'Ctrl-\\', 3],
		['hup', 'a hangup', 1],
	]) {
		for (const marked of [false, true]) {
			test(`${key} on a terminal during a serial row, ${marked ? 'a gate marked: the background gate stopped too' : 'no gate marked'}`, { skip: NO_PTY }, async () => {
				const dir = await host(marked ? undefined : {}, 'bash scripts/t-fg.sh @M@');
				// The signal only once the row's sleep has exec'd: one sent to the group while the row
				// forks it misses the child, which then runs on alone, on the serial runner too.
				const go = until(() => has(dir, 'serstart') && sleeping(dir, '9'), 10000).then((ok) => ok && writeFileSync(join(scratchOf(dir), 'go'), ''));
				const r = await runPty(dir, action, [], { SER_SLEEP: '9', BG_SLEEP: '31', BG_MODE: 'term', POLL: marked ? '100' : '1' }, 'go');
				await go;
				assert.equal(r.hung, false, r.out);
				assert.ok(r.ms < 1000, `runner took ${r.ms}ms to stop\n${r.out}`);
				if (marked) {
					assert.equal(has(dir, 'termmark'), true, `the stop never reached the background gate\n${r.out}`);
					const ms = mtimeOf(dir, 'termmark') - r.acted * 1000;
					assert.ok(ms < 1000, `the background gate was stopped ${ms}ms after ${key}\n${r.out}`);
				}
				const ends = action === 'quit' && !QUIT_FATAL ? { status: marked ? 131 : 1, signal: null } : { status: null, signal: sig };
				assert.deepEqual({ status: r.status, signal: r.signal }, ends, JSON.stringify(r));
				// A bash row that cannot die of QUIT (QUIT_FATAL) loses its sleep to it and goes on to serend.
				if (QUIT_FATAL || action !== 'quit') assert.equal(has(dir, 'serend'), false, 'the row must have ended by the signal');
				assert.equal(await until(() => !alive(pidOf(dir, 'serpid')), 1000), true, 'the row survived');
				if (marked) assert.equal(await bgGone(dir), true, 'the background gate survived the runner');
				assert.equal(existsSync(stamp(dir)), false);
				await noneLeft(dir);
			});
		}
	}

	test('a serial row that starts a child and exits: the run goes on and the child is left running', async () => {
		const dir = await host({}, 'bash scripts/t-child.sh @M@');
		const r = await run(dir, ['--no-stamp'], { CHILD_SLEEP: '20' });
		assert.equal(r.status, 0, r.out);
		assert.match(r.out, /^ {2}serial\s+ok/m);
		const child = pidOf(dir, 'childpid');
		assert.equal(alive(child), true, 'the child must outlive the run');
		process.kill(child, 'SIGTERM');
		await noneLeft(dir);
	});

	test("a row's exit status is rendered as is, 130 and 143 included", async () => {
		const dir = await host({});
		for (const rc of [0, 1, 2, 126, 127, 130, 143]) {
			const r = await run(dir, ['--no-stamp'], { SER_RC: String(rc), POLL: '1' });
			assert.doesNotMatch(r.out, NOTICE);
			if (rc === 0) {
				assert.equal(r.status, 0, r.out);
				assert.match(r.out, /^ {2}serial\s+ok/m);
			} else {
				assert.equal(r.status, 1, r.out);
				assert.match(r.out, new RegExp(`^  serial\\s+FAIL\\s+\\d+s  \\(exit ${rc}\\)$`, 'm'));
				assert.match(r.out, /gates FAILED at 'serial'/);
			}
		}
		// The row's own sh killed by KILL: its status, and bash's notice of it, as the
		// serial runner prints it for a foreground command.
		const k = await run(dir, ['--no-stamp'], { SER_KILL_SH: '1', POLL: '1' });
		assert.equal(k.status, 1, k.out);
		// The notice comes on stderr, the row on stdout: their order here is the pipes'.
		assert.match(k.out, /^ {2}serial\s+(?:.*Killed(?:: 9)?.*\n)?FAIL\s+\d+s {2}\(exit 137\)$/m);
		assert.match(k.out, /^(?: {2}serial\s+)?scripts\/gates\.sh: line \d+: +\d+ Killed(?:: 9)? +sh -c "\$\{CMDS\[\$i\]\} < \/dev\/null" > "\$LOGDIR\/\$name\.log" 2>&1$/m);
		const nf = await host({}, 'rg-no-such-command-@M@');
		const r = await run(nf, ['--no-stamp']);
		assert.equal(r.status, 1, r.out);
		assert.match(r.out, /^ {2}serial\s+FAIL\s+\d+s {2}\(exit 127\)$/m);
		await noneLeft(dir, nf);
	});

	test("10,000 lines on stdout and stderr reach the row's log in order, green or red, with no job-control notice", async () => {
		const want = `${Array.from({ length: 10000 }, (_, i) => `out-${i}\nerr-${i}`).join('\n')}\n`;
		const dir = await host({}, 'bash scripts/t-lots.sh @M@');
		const green = await run(dir, ['--no-stamp']);
		assert.equal(green.status, 0, green.out);
		assert.equal(readFileSync(join(dir, '.git', 'gates-logs', 'serial.log'), 'utf8'), want);
		assert.doesNotMatch(green.out, NOTICE);
		const red = await run(dir, ['--no-stamp'], { LOTS_RC: '1' });
		assert.equal(red.status, 1, red.out);
		assert.equal(readFileSync(join(dir, '.git', 'gates-logs', 'serial.log'), 'utf8'), want);
		assert.match(red.out, /^out-9988\nerr-9988\n(?:.*\n){21}err-9999$/m, 'the last 25 lines of the log');
		assert.doesNotMatch(red.out, NOTICE);
		await noneLeft(dir);
	});
});
