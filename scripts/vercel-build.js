'use strict';

const { spawnSync } = require('node:child_process');

function runNpmScript(script) {
  const result = spawnSync('npm', ['run', script], {
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
  if (result.error) {
    console.error(`Could not start npm run ${script}:`, result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status || 1);
}

if (process.env.DATABASE_URL) {
  runNpmScript('db:migrate');
} else {
  console.log('Skipping database migrations because DATABASE_URL is not configured.');
}

runNpmScript('build');
