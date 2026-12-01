// Runs Vitest with an upper-case drive letter in all paths.
// VS Code on Windows can open terminals in "c:\..." while Node resolves modules as "C:\...";
// Vitest then loads two copies of itself and fails with "Cannot read properties of undefined (reading 'config')".
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const upper = (p) => p.replace(/^[a-z]:/, (d) => d.toUpperCase());
const cwd = upper(process.cwd());
const cli = upper(fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)));
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], { cwd, stdio: 'inherit' });
process.exit(result.status ?? 1);
