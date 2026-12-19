import { readFileSync } from 'node:fs';
import { loadConfig } from '@/server/config';
import { getProvider } from '@/server/llm';
import { dispatchTool } from '@/server/tools/tools';
import { getTokens } from '@/server/auth/tokenStore';
import { answerQuestion } from '@/server/orchestrator';
import { meetsThreshold, runCases, type CaseResult, type EvalCase } from '@/eval/evalCore';

// Output is limited to question, expected/chosen report name and literal, PASS/FAIL.
// Never print report rows, values, labels or answer text (customer data).

const PROVIDERS = ['openai', 'anthropic', 'deepseek'] as const;

function fail(msg: string): never {
  console.error(msg);
  process.exit(2);
}

async function main() {
  const i = process.argv.indexOf('--provider');
  const override = i >= 0 ? process.argv[i + 1] : undefined;
  if (override && !(PROVIDERS as readonly string[]).includes(override)) fail(`--provider must be one of: ${PROVIDERS.join(', ')}`);
  const userId = process.env.EVAL_USER_ID;
  if (!userId) fail('EVAL_USER_ID is not set. Set it to the Salesforce user id of a pilot user who has signed in through the app on this machine.');

  const base = loadConfig();
  const cfg = override ? { ...base, llmProvider: override as (typeof PROVIDERS)[number] } : base;
  const tokens = await getTokens(cfg, userId);
  if (!tokens) fail('No stored tokens for EVAL_USER_ID in DATA_DIR. Sign in through the app (pnpm dev) as that user first.');
  const ctx = { userId: tokens.userId, instanceUrl: tokens.instanceUrl, accessToken: tokens.accessToken };

  const cases = JSON.parse(readFileSync('evals/leadership-questions.json', 'utf8')) as EvalCase[];
  console.log(`provider=${cfg.llmProvider} model=${cfg.llmModel} cases=${cases.length}`);
  const show = ({ c, chosen, score }: CaseResult) => {
    const exp = c.expectNoMatch ? 'NO_MATCH' : `${c.expectReport} / ${c.expectLiteral ?? '-'}`;
    const got = chosen.reportName ? `${chosen.reportName} / ${chosen.literal ?? '-'}` : score.reason;
    console.log(`${score.pass ? 'PASS' : 'FAIL'} | ${c.question}\n     expected: ${exp}\n     chosen:   ${got}`);
  };
  const { results, accuracy } = await runCases(
    cases, answerQuestion,
    { cfg, ctx, llm: getProvider(cfg), dispatch: dispatchTool, locale: 'en' },
    show,
  );
  const passed = results.filter((r) => r.score.pass).length;
  console.log(`\nAccuracy: ${passed}/${results.length} = ${(accuracy * 100).toFixed(0)}%`);
  process.exit(meetsThreshold(accuracy) ? 0 : 1);
}

main().catch((e) => fail(`Eval failed: ${e instanceof Error ? e.constructor.name : 'error'}`));
