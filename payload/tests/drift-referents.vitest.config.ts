// Runs only the drift guard, in node: the host's own vitest config can narrow its include to src/ or set a DOM setup file, and neither applies here.
export default { test: { include: ['tests/drift-referents.test.ts'], environment: 'node' } };
