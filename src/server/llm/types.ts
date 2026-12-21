import type { ToolDef } from '../tools/tools';

// extra: opaque provider data that must be sent back with the call (Gemini's thought signature).
export type LlmToolCall = { id: string; name: string; input: unknown; extra?: unknown };
export type LlmMessage =
  | { role: 'system' | 'user' | 'assistant'; content: string }
  | { role: 'assistant'; toolCalls: LlmToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };
export type LlmTurn = { text: string | null; toolCalls: LlmToolCall[] };
export interface LlmProvider {
  complete(messages: LlmMessage[], tools: ToolDef[]): Promise<LlmTurn>;
}

export const LLM_TIMEOUT_MS = 60_000;
export const LLM_MAX_RETRIES = 2;

/** Parse tool-call arguments; invalid JSON becomes a marker the strict validator rejects. */
export function parseToolInput(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw ?? {};
  if (raw.trim() === '') return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { __invalid_json: true };
  }
}
