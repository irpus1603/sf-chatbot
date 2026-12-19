import { describe, expect, it } from 'vitest';
import { loadConfig } from '@/server/config';
import { runSf } from './cli';

// Skipped unless two real pilot-user access tokens are provided. See docs/SETUP-SANDBOX.md.
const A = process.env.SF_IT_TOKEN_A;
const B = process.env.SF_IT_TOKEN_B;
const URL_ = process.env.SF_IT_INSTANCE_URL ?? 'https://b2b-io--cpqpro.sandbox.my.salesforce.com';

describe.skipIf(!A || !B)('runSf isolation (real sf)', () => {
  it('concurrent users each see their own org identity', async () => {
    const cfg = loadConfig();
    const ctxA = { userId: 'it-user-a', instanceUrl: URL_, accessToken: A! };
    const ctxB = { userId: 'it-user-b', instanceUrl: URL_, accessToken: B! };
    const [a, b] = (await Promise.all([
      runSf(cfg, ctxA, ['org', 'display']),
      runSf(cfg, ctxB, ['org', 'display']),
    ])) as { username: string }[];
    expect(a.username).toBeTruthy();
    expect(b.username).toBeTruthy();
    expect(a.username).not.toBe(b.username);
    const [a2, b2] = (await Promise.all([
      runSf(cfg, ctxA, ['org', 'display']),
      runSf(cfg, ctxB, ['org', 'display']),
    ])) as { username: string }[];
    expect(a2.username).toBe(a.username);
    expect(b2.username).toBe(b.username);
  });
});
