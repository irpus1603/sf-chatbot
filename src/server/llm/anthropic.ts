import type { ToolDef } from '../tools/tools';
import { toLlmError } from './errors';
import type { LlmMessage, LlmProvider, LlmTurn } from './types';

type Block = Record<string, unknown>;
type AMsg = { role: 'user' | 'assistant'; content: string | Block[] };

function mapMessages(messages: LlmMessage[]): { system: string | undefined; msgs: AMsg[] } {
  const system: string[] = [];
  const msgs: AMsg[] = [];
  for (const m of messages) {
    if (m.role === 'system') {
      system.push(m.content);
    } else if (m.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content };
      const last = msgs[msgs.length - 1];
      if (last && last.role === 'user' && Array.isArray(last.content) && last.content.every((b) => b.type === 'tool_result')) {
        last.content.push(block);
      } else {
        msgs.push({ role: 'user', content: [block] });
      }
    } else if ('toolCalls' in m) {
      msgs.push({
        role: 'assistant',
        content: m.toolCalls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input })),
      });
    } else {
      const last = msgs[msgs.length - 1];
      // Two user messages in a row (tool results, then a nudge) go into one user turn.
      if (m.role === 'user' && last && last.role === 'user') {
        const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content;
        last.content = [...blocks, { type: 'text', text: m.content }];
      } else {
        msgs.push({ role: m.role, content: m.content });
      }
    }
  }
  return { system: system.length ? system.join('\n\n') : undefined, msgs };
}

export function createAnthropicProvider(client: any, model: string): LlmProvider {
  return {
    async complete(messages: LlmMessage[], tools: ToolDef[]): Promise<LlmTurn> {
      const { system, msgs } = mapMessages(messages);
      let res: any;
      try {
        res = await client.messages.create({
          model,
          max_tokens: 2048,
          temperature: 0,
          ...(system !== undefined ? { system } : {}),
          messages: msgs,
          ...(tools.length > 0
            ? {
                tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
                tool_choice: { type: 'auto' },
              }
            : {}),
        });
      } catch (err) {
        throw toLlmError(err);
      }
      const blocks = (res?.content ?? []) as any[];
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text as string).join('');
      const toolCalls = blocks
        .filter((b) => b.type === 'tool_use')
        .map((b) => ({ id: b.id as string, name: b.name as string, input: b.input ?? {} }));
      return { text: text === '' ? null : text, toolCalls };
    },
  };
}
