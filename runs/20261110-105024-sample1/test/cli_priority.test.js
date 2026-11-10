import assert from 'node:assert';
import test from 'node:test';
import { execSync } from 'node:child_process';

// These tests execute the CLI to verify AC-1 and AC-5 which happen in the CLI layer

test('AC-1: CLI adds normal priority when flag is omitted', () => {
  // We assume 'add' command exists. We check output or store state via list
  execSync('node src/cli.js add "No Priority Task"');
  const output = execSync('node src/cli.js list').toString();
  assert.ok(output.includes('No Priority Task') && !output.includes('(normal)'));
});

test('AC-5: CLI returns error for unsupported priority', () => {
  try {
    execSync('node src/cli.js add "Urgent Task" --priority urgent');
    assert.fail('Should have thrown an error');
  } catch (error) {
    assert.ok(true);
    const output = execSync('node src/cli.js list').toString();
    assert.ok(!output.includes('Urgent Task'), 'Task should not have been added to store');
  }
});
