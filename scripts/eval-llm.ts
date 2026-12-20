import { readFileSync } from 'node:fs';
import { ZodError } from 'zod';
import { loadConfig } from '@/server/config';
import { getProvider, PROVIDER_IDS } from '@/server/llm';
import { dispatchTool } from '@/server/tools/tools';
import { getTokens } from '@/server/auth/tokenStore';
import { answerQuestion } from '@/server/orchestrator';
import { meetsThreshold, runCases, type CaseResult, type EvalCase } from '@/eval/evalCore';

// Output is limited to question, expected/chosen report name and literal, PASS/FAIL.
// Never print report rows, values, labels or answer text (customer data).

const PROVIDERS = PROVIDER_IDS;

// Exit 2 = setup problem, 3 = unexpected error, 1 = accuracy below threshold.
function fail(msg: string, code = 2): never {
  console.error(msg);
  process.exit(code);
}

async function main() {
  const i = process.argv.indexOf('--provider');
  const override = i >= 0 ? process.argv[i + 1] : undefined;
  if (override && !(PROVIDERS as readonly string[]).includes(override)) fail(`--provider must be one of: ${PROVIDERS.join(', ')}`);
  const userId = process.env.EVAL_USER_ID;
  if (!userId) fail('EVAL_USER_ID is not set. Set it to the Salesforce user id of a pilot user who has signed in through the app on this machine.');

  let base;
  try {
    base = loadConfig();
  } catch (e) {
    if (e instanceof ZodError) {
      fail(`Invalid or missing configuration: ${[...new Set(e.issues.map((x) => x.path.join('.') || '(root)'))].join(', ')}`);
    }
    throw e;
  }
  if (!base.envLlm) fail('No complete LLM_PROVIDER / LLM_MODEL / LLM_API_KEY (custom: LLM_BASE_URL) in the environment.');
  const cfg = base;
  const llm = override ? { ...base.envLlm, provider: override as (typeof PROVIDERS)[number] } : base.envLlm;
  const tokens = await getTokens(cfg, userId);
  if (!tokens) fail('No stored tokens for EVAL_USER_ID in DATA_DIR. Sign in through the app (pnpm dev) as that user first.');
  const ctx = { userId: tokens.userId, instanceUrl: tokens.instanceUrl, accessToken: tokens.accessToken };

  const cases = JSON.parse(readFileSync('evals/leadership-questions.json', 'utf8')) as EvalCase[];
  console.log(`provider=${llm.provider} model=${llm.model} cases=${cases.length}`);
  const show = ({ c, chosen, score }: CaseResult) => {
    const exp = c.expectNoMatch ? 'NO_MATCH' : `${c.expectReport} / ${c.expectLiteral ?? '-'}`;
    const got = chosen.reportName ? `${chosen.reportName} / ${chosen.literal ?? '-'}` : score.reason;
    console.log(`${score.pass ? 'PASS' : 'FAIL'} | ${c.question}\n     expected: ${exp}\n     chosen:   ${got}`);
  };
  const { results, accuracy } = await runCases(
    cases, answerQuestion,
    { cfg, ctx, llm: getProvider(llm), dispatch: dispatchTool, locale: 'en' }, // per-case locale overrides this
    show,
  );
  const passed = results.filter((r) => r.score.pass).length;
  console.log(`\nAccuracy: ${passed}/${results.length} = ${(accuracy * 100).toFixed(0)}%`);
  process.exit(meetsThreshold(accuracy) ? 0 : 1);
}

main().catch((e) => fail(`Eval failed: ${e instanceof Error ? e.constructor.name : 'error'}`, 3));
