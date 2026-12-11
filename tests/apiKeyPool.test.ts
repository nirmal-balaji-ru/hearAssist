import test from 'node:test';
import assert from 'node:assert/strict';

// Provide minimal import.meta.env shim if needed before importing service
import { RoundRobinKeyPool } from '../src/services/apiKeyPool.ts';

test('RoundRobinKeyPool rotates keys and respects maxAttempts', async () => {
  const pool = new RoundRobinKeyPool('k1, k2, k3, k4');
  assert.equal(pool.hasKeys(), true);
  assert.equal(pool.size(), 4);

  const seen: string[] = [];
  const result = await pool.executeWithFallback<string>(async (key) => {
    seen.push(key);
    return key === 'k2' ? 'ok-k2' : null;
  }, 3);

  assert.equal(result, 'ok-k2');
  assert.deepEqual(seen, ['k1', 'k2']);

  // Capped retries when all fail
  const failedSeen: string[] = [];
  const failed = await pool.executeWithFallback<string>(async (key) => {
    failedSeen.push(key);
    throw new Error('simulated failure');
  }, 2);
  assert.equal(failed, null);
  assert.equal(failedSeen.length, 2);
});
