/**
 * Tool-calling chat with DeepSeek (OpenAI format), for the job agent and
 * CareerKit. Without a key everything still runs: the agent follows a fixed
 * plan and CareerKit uses keyword matching and templates.
 */

const ENDPOINT = 'https://api.deepseek.com/chat/completions'

export class LLMError extends Error {}

export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }
export type Tool = { type: 'function'; function: { name: string; description: string; parameters: object } }

export type Llm = ReturnType<typeof createLlm>

export function createLlm(apiKey: string | undefined, model = 'deepseek-chat') {
  async function chat(
    messages: Message[],
    options: { tools?: Tool[]; json?: boolean; temperature?: number } = {},
  ): Promise<Extract<Message, { role: 'assistant' }>> {
    if (!apiKey) throw new LLMError('No model key')
    let response: Response
    try {
      response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({
          model,
          messages,
          temperature: options.temperature ?? 0.4,
          ...(options.tools?.length ? { tools: options.tools } : {}),
          ...(options.json ? { response_format: { type: 'json_object' } } : {}),
        }),
      })
    } catch (error) {
      throw new LLMError(`Model unreachable: ${(error as Error).message}`)
    }
    if (!response.ok) throw new LLMError(`Model answered ${response.status}: ${(await response.text()).slice(0, 200)}`)
    const data = (await response.json()) as { choices?: { message?: Extract<Message, { role: 'assistant' }> }[] }
    const message = data.choices?.[0]?.message
    if (!message) throw new LLMError('The model sent no answer')
    return message
  }

  return {
    enabled: !!apiKey,
    model: apiKey ? model : null,
    chat,

    /** Asks for a JSON object back. */
    async json<T = Record<string, unknown>>(system: string, user: string): Promise<T> {
      const message = await chat(
        [
          { role: 'system', content: `${system}\nAnswer with a single JSON object.` },
          { role: 'user', content: user },
        ],
        { json: true, temperature: 0.2 },
      )
      try {
        return JSON.parse(message.content || '{}') as T
      } catch {
        throw new LLMError("The model didn't return JSON")
      }
    },

    async text(system: string, user: string, temperature = 0.6) {
      const message = await chat(
        [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        { temperature },
      )
      return (message.content || '').trim()
    },
  }
}
