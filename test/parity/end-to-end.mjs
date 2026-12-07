// End-to-end parity for the drift gates:
//
//   node test/parity/end-to-end.mjs <git repo>...
//
// For each repository: clone it (shared, into a temp dir), install the three
// gates twice (the old gates, on `typescript` 6 through the `typescript6`
// alias, then from this working tree, on oxc-parser) with EMPTY allowlists,
// run each gate and compare stdout, stderr and exit status. With an empty
// allowlist test-clones prints every family's key (a hash of its normalised
// body) and type-laundering every file/type key, so equal output means equal
// keys. Exit 1 on any difference.
//
// The old gates are the payload from before the parser change, kept byte for
// byte in test/fixtures/drift-typescript/: the three check scripts and
// lib/ts-decls.mjs. The parser change did not touch lib/repo-root.mjs,
// lib/ratchet.mjs or lib/git-env.mjs, so both installs take those from payload/.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RG = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OLD = join(RG, 'test/fixtures/drift-typescript');
const CHECKS = ['check-mirrors.mjs', 'check-test-clones.mjs', 'check-type-laundering.mjs'];
const LIBS = ['lib/ts-decls.mjs', 'lib/repo-root.mjs', 'lib/ratchet.mjs', 'lib/git-env.mjs'];
const OLD_FILES = new Set([...CHECKS, 'lib/ts-decls.mjs']);

function install(dst, variant) {
	mkdirSync(join(dst, 'scripts/lib'), { recursive: true });
	for (const f of [...CHECKS, ...LIBS]) {
		const from = variant === 'old' && OLD_FILES.has(f) ? join(OLD, f) : join(RG, 'payload/scripts', f);
		cpSync(from, join(dst, 'scripts', f));
	}
	writeFileSync(join(dst, 'scripts/test-clone-allowlist.json'), '{ "_": "", "minBody": 300, "perLabel": {} }\n');
	writeFileSync(join(dst, 'scripts/type-laundering-allowlist.json'), '{ "_": "", "perFile": {} }\n');
	rmSync(join(dst, 'node_modules'), { recursive: true, force: true });
	mkdirSync(join(dst, 'node_modules'));
	symlinkSync(join(RG, 'node_modules', variant === 'old' ? 'typescript6' : 'oxc-parser'), join(dst, 'node_modules', variant === 'old' ? 'typescript' : 'oxc-parser'));
}

function run(dst) {
	return CHECKS.map((c) => {
		const r = spawnSync(process.execPath, [join(dst, 'scripts', c)], { cwd: dst, encoding: 'utf8', maxBuffer: 1 << 28 });
		return { check: c, status: r.status, stdout: r.stdout, stderr: r.stderr };
	});
}

let bad = 0;
for (const repo of process.argv.slice(2).map((p) => resolve(p))) {
	const dst = join(mkdtempSync(join(tmpdir(), 'rg-parity-')), 'repo');
	execFileSync('git', ['clone', '-q', '--shared', repo, dst]);
	install(dst, 'old');
	const before = run(dst);
	install(dst, 'new');
	const after = run(dst);
	for (let i = 0; i < CHECKS.length; i++) {
		const a = before[i];
		const b = after[i];
		const same = a.status === b.status && a.stdout === b.stdout && a.stderr === b.stderr;
		const lines = (a.stdout + a.stderr).split('\n').filter(Boolean).length;
		console.log(`${same ? 'same' : 'DIFF'}  ${repo}  ${a.check}  exit ${a.status}/${b.status}  ${lines} output lines`);
		if (!same) {
			bad++;
			const x = (a.stdout + a.stderr).split('\n');
			const y = (b.stdout + b.stderr).split('\n');
			for (let j = 0, shown = 0; j < Math.max(x.length, y.length) && shown < 6; j++) {
				if (x[j] !== y[j]) {
					console.log(`    old: ${x[j]}\n    new: ${y[j]}`);
					shown++;
				}
			}
		}
	}
	rmSync(dirname(dst), { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
