import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { loadConfig } from '@/server/config';
import { getUserCtx } from '@/server/auth/userContext';
import { SESSION_COOKIE } from '@/server/auth/session';
import { getProvider } from '@/server/llm';
import { dispatchTool } from '@/server/tools/tools';
import { answerQuestion, type ChatEvent } from '@/server/orchestrator';
import { AppError } from '@/server/types';

export const dynamic = 'force-dynamic';

const body = z.strictObject({ question: z.string().min(1).max(500), locale: z.enum(['en', 'id']) });

export async function POST(req: NextRequest) {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ code: 'INVALID_TOOL_INPUT' }, { status: 400 });

  const cfg = loadConfig();
  let ctx;
  try {
    ({ ctx } = await getUserCtx(cfg, req.cookies.get(SESSION_COOKIE)?.value));
  } catch (e) {
    if (e instanceof AppError && e.code === 'SESSION_EXPIRED') return NextResponse.json({ code: 'SESSION_EXPIRED' }, { status: 401 });
    return NextResponse.json({ code: 'SF_UNAVAILABLE' }, { status: 502 });
  }

  const { question, locale } = parsed.data;
  const events = answerQuestion({ cfg, ctx, llm: getProvider(cfg), dispatch: dispatchTool, locale }, question);
  const enc = new TextEncoder();
  const line = (e: ChatEvent) => enc.encode(`${JSON.stringify(e)}\n`);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const e of events) controller.enqueue(line(e));
      } catch {
        controller.enqueue(line({ type: 'error', code: 'LLM_ERROR' }));
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } });
}
