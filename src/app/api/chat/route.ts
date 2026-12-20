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
    if (e instanceof AppError && e.code === 'AUTH_ERROR') return NextResponse.json({ code: 'AUTH_ERROR' }, { status: 502 });
    return NextResponse.json({ code: 'SF_UNAVAILABLE' }, { status: 502 });
  }

  const { question, locale } = parsed.data;
  if (!cfg.envLlm) {
    const body = `${JSON.stringify({ type: 'error', code: 'LLM_NOT_CONFIGURED' } satisfies ChatEvent)}\n`;
    return new Response(body, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } });
  }
  let events: AsyncGenerator<ChatEvent>;
  try {
    events = answerQuestion({ cfg, ctx, llm: getProvider(cfg.envLlm), dispatch: dispatchTool, locale }, question);
  } catch {
    return NextResponse.json({ code: 'LLM_ERROR' }, { status: 500 });
  }
  const enc = new TextEncoder();
  const line = (e: ChatEvent) => enc.encode(`${JSON.stringify(e)}\n`);
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const e of events) {
          if (closed) return;
          controller.enqueue(line(e));
        }
      } catch {
        if (!closed) controller.enqueue(line({ type: 'error', code: 'LLM_ERROR' }));
      }
      if (!closed) { closed = true; controller.close(); }
    },
    async cancel() {
      closed = true;
      await events.return(undefined);
    },
  });
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } });
}
