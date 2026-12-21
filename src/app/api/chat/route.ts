import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { loadConfig } from '@/server/config';
import { getUserCtx } from '@/server/auth/userContext';
import { canUseSetupTools } from '@/server/auth/admin';
import { SESSION_COOKIE } from '@/server/auth/session';
import { getProvider } from '@/server/llm';
import { resolveEffectiveSelection } from '@/server/llm/settings';
import { originOk } from '@/app/api/admin/guard';
import { log } from '@/server/log';
import type { LlmSelection } from '@/lib/providers';
import { dispatchTool } from '@/server/tools/tools';
import { answerQuestion, type ChatEvent } from '@/server/orchestrator';
import { AppError } from '@/server/types';
import { appendTurn, createChat, getChat, toContext, type StoredTurn } from '@/server/history/store';
import type { ContextTurn } from '@/server/orchestrator';

export const dynamic = 'force-dynamic';

// conversationId: an existing chat of this user continues it (its last turns are the context); anything else starts a new chat.
const body = z.strictObject({
  question: z.string().min(1).max(500), locale: z.enum(['en', 'id']), conversationId: z.string().min(1).max(40).optional(),
});

const MAX_TURNS = 30; // matches the store's per-chat limit
const HEADERS = { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' };
const ndjson = (events: ChatEvent[]) => new Response(events.map((e) => `${JSON.stringify(e)}\n`).join(''), { headers: HEADERS });

export async function POST(req: NextRequest) {
  const cfg = loadConfig();
  if (!originOk(cfg, req)) return NextResponse.json({ code: 'FORBIDDEN' }, { status: 403 });
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ code: 'INVALID_TOOL_INPUT' }, { status: 400 });

  let ctx;
  let tokens;
  try {
    ({ ctx, tokens } = await getUserCtx(cfg, req.cookies.get(SESSION_COOKIE)?.value));
  } catch (e) {
    if (e instanceof AppError && e.code === 'SESSION_EXPIRED') return NextResponse.json({ code: 'SESSION_EXPIRED' }, { status: 401 });
    if (e instanceof AppError && e.code === 'AUTH_ERROR') return NextResponse.json({ code: 'AUTH_ERROR' }, { status: 502 });
    return NextResponse.json({ code: 'SF_UNAVAILABLE' }, { status: 502 });
  }

  const { question, locale, conversationId } = parsed.data;
  let sel: LlmSelection | null;
  try {
    sel = await resolveEffectiveSelection(cfg);
  } catch {
    log.info({ event: 'llm_settings_read_failed' }); // no contents
    return ndjson([{ type: 'error', code: 'LLM_ERROR' }]);
  }
  if (!sel) return ndjson([{ type: 'error', code: 'LLM_NOT_CONFIGURED' }]);
  const model = { provider: sel.provider, model: sel.model };

  // History problems never block the answer: without a chat id the turn is simply not saved.
  const userId = ctx.userId;
  let chatId: string | null = null;
  let announce: { type: 'conversation'; id: string; title: string } | null = null;
  let context: ContextTurn[] = [];
  try {
    const existing = conversationId ? await getChat(cfg, userId, conversationId) : null;
    if (existing) {
      if (existing.turns.length >= MAX_TURNS) return ndjson([{ type: 'error', code: 'CHAT_FULL' }]);
      chatId = existing.summary.id;
      context = toContext(existing.turns);
    } else {
      const created = await createChat(cfg, userId, question);
      chatId = created.id;
      announce = { type: 'conversation', id: created.id, title: created.title };
    }
  } catch {
    log.info({ event: 'history_read_failed' }); // no contents
  }
  let events: AsyncGenerator<ChatEvent>;
  try {
    events = answerQuestion({
      cfg, ctx, llm: getProvider(sel), dispatch: dispatchTool, locale, context,
      isTechnical: () => canUseSetupTools(cfg, tokens),
      logger: { info: (fields) => log.info({ ...fields, ...model }) },
    }, question);
  } catch {
    return NextResponse.json({ code: 'LLM_ERROR' }, { status: 500 });
  }
  const enc = new TextEncoder();
  const line = (e: ChatEvent | { type: 'conversation'; id: string; title: string }) => enc.encode(`${JSON.stringify(e.type === 'answer' ? { ...e, model } : e)}\n`);
  const save = async (turn: Omit<StoredTurn, 'question' | 'at'>) => {
    if (!chatId) return;
    try {
      await appendTurn(cfg, userId, chatId, { question, ...turn, at: Date.now() });
    } catch {
      log.info({ event: 'history_write_failed' }); // no contents
    }
  };
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      if (announce) controller.enqueue(line(announce));
      let last: ChatEvent | undefined;
      try {
        for await (const e of events) {
          if (closed) return;
          if (e.type !== 'step') last = e;
          controller.enqueue(line(e));
        }
      } catch {
        if (!closed) { last = { type: 'error', code: 'LLM_ERROR' }; controller.enqueue(line(last)); }
      }
      if (!closed && last?.type === 'answer') await save({ answer: last.answer, model });
      else if (!closed && last?.type === 'clarify') await save({ clarify: { reason: last.reason, question: last.question, choices: last.choices }, model });
      else if (!closed && last?.type === 'reply') await save({ reply: last.text, model });
      else if (!closed && last?.type === 'error') await save({ error: { code: last.code, ...(last.closest ? { closest: last.closest } : {}) }, model });
      if (!closed) { closed = true; controller.close(); }
    },
    async cancel() {
      closed = true;
      await events.return(undefined);
    },
  });
  return new Response(stream, { headers: HEADERS });
}
