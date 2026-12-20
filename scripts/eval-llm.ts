import { readFileSync } from 'node:fs';
import { ZodError } from 'zod';
import { loadConfig } from '@/server/config';
import { getProvider, PROVIDER_IDS } from '@/server/llm';
import { getSavedSelection, resolveEffectiveSelection } from '@/server/llm/settings';
import { dispatchTool } from '@/server/tools/tools';
import { readCatalog } from '@/server/catalog/store';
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
  const stored = process.argv.includes('--stored'); // use the model the admin saved in Settings > AI model, as the chat route does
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
  const cfg = base;
  let llm;
  if (stored) {
    try {
      // With --provider: that provider's saved settings, even when another one is active.
      llm = override ? await getSavedSelection(cfg, override as (typeof PROVIDERS)[number]) : await resolveEffectiveSelection(cfg);
    } catch {
      fail('Could not read the saved AI model settings in DATA_DIR.');
    }
    if (!llm && override) fail(`No saved settings for ${override} (Settings > AI model).`);
    if (!llm) fail('No AI model saved (Settings > AI model) and none in the environment.');
  } else {
    if (!base.envLlm) fail('No complete LLM_PROVIDER / LLM_MODEL / LLM_API_KEY (custom: LLM_BASE_URL) in the environment. Or use --stored.');
    llm = override ? { ...base.envLlm, provider: override as (typeof PROVIDERS)[number] } : base.envLlm;
  }
  const tokens = await getTokens(cfg, userId);
  if (!tokens) fail('No stored tokens for EVAL_USER_ID in DATA_DIR. Sign in through the app (pnpm dev) as that user first.');
  const ctx = { userId: tokens.userId, instanceUrl: tokens.instanceUrl, accessToken: tokens.accessToken };

  const load = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as EvalCase[];
  // EVAL_SKILL_QUESTION / EVAL_LOOKUP_QUESTION replace the generic skill and lookup questions with ones that fit this catalog.
  const cases = [...load('evals/leadership-questions.json'), ...load('evals/v2-questions.json')].map((c) => ({
    ...c,
    question: (c.expectSkill && process.env.EVAL_SKILL_QUESTION) || (c.expectLookup && process.env.EVAL_LOOKUP_QUESTION) || c.question,
  }));
  const catalog = await readCatalog(cfg);
  const available = {
    skills: Object.values(catalog.skills).some((k) => k.enabled),
    records: Object.keys(catalog.records.objects).length > 0,
  };
  console.log(`provider=${llm.provider} model=${llm.model} cases=${cases.length}`);
  const show = ({ c, chosen, score, skipped }: CaseResult) => {
    const kind = [c.context && 'follow-up', c.expectSkill && 'skill', c.expectLookup && 'lookup'].filter(Boolean).join(',');
    const exp = c.expectNoMatch ? 'NO_MATCH'
      : c.expectReports ? `${c.expectReports.join(' + ')} / ${c.expectLiteral ?? '-'}`
        : c.expectReport ? `${c.expectReport} / ${c.expectLiteral ?? '-'}`
          : kind;
    const got = chosen.reportNames ? `${chosen.reportNames.join(' + ')} / ${(chosen.literals ?? []).map((l) => l ?? '-').join(',')}`
      : chosen.reportName ? `${chosen.reportName} / ${chosen.literal ?? '-'}` : score.reason;
    console.log(`${skipped ? 'SKIP' : score.pass ? 'PASS' : 'FAIL'}${kind ? ` [${kind}]` : ''} | ${c.question}\n     expected: ${exp}\n     chosen:   ${got}${!score.pass && !skipped ? `\n     reason:   ${score.reason}` : ''}`);
  };
  const { results, accuracy } = await runCases(
    cases, answerQuestion,
    { cfg, ctx, llm: getProvider(llm), dispatch: dispatchTool, locale: 'en' }, // per-case locale overrides this
    show, available,
  );
  const ran = results.filter((r) => !r.skipped);
  const passed = ran.filter((r) => r.score.pass).length;
  console.log(`\nAccuracy: ${passed}/${ran.length} = ${(accuracy * 100).toFixed(0)}% (skipped ${results.length - ran.length})`);
  process.exit(meetsThreshold(accuracy) ? 0 : 1);
}

main().catch((e) => fail(`Eval failed: ${e instanceof Error ? e.constructor.name : 'error'}`, 3));
