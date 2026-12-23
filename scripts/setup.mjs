#!/usr/bin/env node
// First-time setup. Safe to run again: it never overwrites a file you already have.
// It works only inside this folder and does not commit, push or create accounts.
import { spawnSync } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));

function run(command) {
  console.log(`\n> ${command}`);
  return spawnSync(command, { shell: true, stdio: 'inherit' }).status === 0;
}

async function copyIfMissing(from, to) {
  try {
    await copyFile(from, to, constants.COPYFILE_EXCL);
    console.log(`Created ${to}`);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    console.log(`Kept your ${to}`);
  }
}

if (!run('npm ci')) {
  console.error('\nInstalling packages failed. Fix the error above and run this again.');
  process.exit(1);
}

await mkdir('.claude/agents', { recursive: true });
for (const file of (await readdir('docs/agents')).filter((name) => name.endsWith('.md'))) {
  await copyIfMissing(`docs/agents/${file}`, `.claude/agents/${file}`);
}
await copyIfMissing('.env.example', '.env.local');
if (!existsSync('.git') && run('git init --initial-branch=main') && existsSync('backstop.bundle')) {
  // Brings in the history of the first build. This kind of reset doesn't touch any file.
  if (run('git fetch --quiet backstop.bundle main')) run('git reset --quiet FETCH_HEAD');
}

run('node scripts/doctor.mjs');
