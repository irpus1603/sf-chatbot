import type { ToolDef } from '../tools/tools';
import { toLlmError } from './errors';
import { parseToolInput, type LlmMessage, type LlmProvider, type LlmTurn } from './types';

function mapMessage(m: LlmMessage): Record<string, unknown> {
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
  if ('toolCalls' in m) {
    return {
      role: 'assistant',
      content: null,
      tool_calls: m.toolCalls.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.name, arguments: JSON.stringify(c.input) },
        ...(c.extra !== undefined ? { extra_content: c.extra } : {}),
      })),
    };
  }
  return { role: m.role, content: m.content };
}

export function createOpenAiCompatProvider(client: any, model: string): LlmProvider {
  return {
    async complete(messages: LlmMessage[], tools: ToolDef[]): Promise<LlmTurn> {
      let res: any;
      try {
        res = await client.chat.completions.create({
          model,
          temperature: 0,
          messages: messages.map(mapMessage),
          ...(tools.length > 0
            ? {
                tools: tools.map((t) => ({
                  type: 'function',
                  function: { name: t.name, description: t.description, parameters: t.inputSchema },
                })),
                tool_choice: 'auto',
              }
            : {}),
        });
      } catch (err) {
        throw toLlmError(err);
      }
      const msg = res?.choices?.[0]?.message;
      const toolCalls = ((msg?.tool_calls ?? []) as any[])
        .filter((c) => c?.type === 'function' && c.function)
        .map((c) => ({
          id: c.id as string,
          name: c.function.name as string,
          input: parseToolInput(c.function.arguments),
          ...(c.extra_content !== undefined ? { extra: c.extra_content as unknown } : {}),
        }));
      const text = typeof msg?.content === 'string' && msg.content !== '' ? msg.content : null;
      return { text, toolCalls };
    },
  };
}
