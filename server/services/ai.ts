// Thin provider abstraction. Claude goes through the official Anthropic SDK; any
// OpenAI-compatible chat completions endpoint (OpenAI, Ollama, LM Studio, LiteLLM, ...)
// through fetch. Settings come from aiSettings.ts (app settings over environment).
// Every call is recorded in ai_usage. API keys never leave the server.
import Anthropic from '@anthropic-ai/sdk';
import type { AiFeature, Effort } from '../../shared/types.ts';
import { aiConfigured, getAiSettings, type AiSettings } from './aiSettings.ts';
import { loc, type Localized } from '../i18n.ts';
import { BudgetExceeded, checkBudget, recordUsage } from './aiUsage.ts';

/** A photo sent along with a message (resized in the browser; base64 without the data: prefix). */
export interface ImagePart {
  type: 'image';
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string | (ImagePart | { type: 'text'; text: string })[];
}

function toAnthropic(m: ChatMessage): Anthropic.MessageParam {
  if (typeof m.content === 'string') return { role: m.role, content: m.content };
  return {
    role: m.role,
    content: m.content.map((p) =>
      p.type === 'text' ? { type: 'text' as const, text: p.text } : { type: 'image' as const, source: { type: 'base64' as const, media_type: p.mediaType, data: p.data } },
    ),
  };
}

function toOpenAi(m: ChatMessage): unknown {
  if (typeof m.content === 'string') return m;
  return {
    role: m.role,
    content: m.content.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.data}` } })),
  };
}

export interface CompletionRequest {
  feature: AiFeature;
  system: string;
  messages: ChatMessage[];
  maxTokens?: number;
  /** Ask the model for a single JSON object. */
  json?: boolean;
  /** What the model may look up before it answers. Each round is a call of its own, for the usage and the budget. */
  tools?: AiTool[];
}

export interface ToolResult {
  text: string;
  isError: boolean;
}

/** Something the model can look up. `run` checks the input itself and never throws: the model wrote that input. */
export interface AiTool {
  name: string;
  description: string;
  /** JSON Schema of the input. */
  inputSchema: Record<string, unknown>;
  run(input: unknown): Promise<ToolResult>;
}

/** Rounds of lookups before the model has to answer. */
const MAX_LOOKUP_ROUNDS = 6;
/** After this long no new lookups: a proxy in front of the app commonly gives up after 60 seconds. */
const MAX_LOOKUP_MS = 30_000;

const TIMED_OUT = loc('The AI took too long. Try again.', 'De AI deed er te lang over. Probeer het opnieuw.');
const EMPTY = loc('The AI gave an empty answer.', 'De AI gaf een leeg antwoord.');

/** AI failure shown to the user: English and Dutch text (the error handler picks one). */
export class AiError extends Error {
  status: number;
  text: Localized;
  constructor(message: string | Localized, status = 502) {
    const text = typeof message === 'string' ? { en: message, nl: message } : message;
    super(text.en);
    this.text = text;
    this.status = status;
  }
}

/** Models that accept the server-side refusal fallback ("default" routing). */
const FALLBACK_MODELS = new Set(['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-fable-5-1']);

function effortFor(feature: AiFeature, s: AiSettings): Effort | null {
  if (feature === 'coach') return s.coachEffort;
  if (feature === 'parse' || feature === 'photo' || feature === 'label') return s.parseEffort;
  return 'low';
}

async function assertBudget(): Promise<void> {
  try {
    await checkBudget();
  } catch (err) {
    throw err instanceof BudgetExceeded ? new AiError(err.text, 503) : err;
  }
}

/** The model's answer. With `tools` it may look things up first. */
export async function complete(req: CompletionRequest): Promise<string> {
  if (!aiConfigured())
    throw new AiError(loc('No AI is set up. Add an API key in the AI settings.', 'Er is geen AI ingesteld. Voeg een API-sleutel toe in de AI-instellingen.'), 503);
  await assertBudget();
  const s = getAiSettings();
  return s.provider === 'anthropic' ? completeAnthropic(req, s) : completeOpenAi(req, s);
}

function apiErrorMessage(err: unknown): AiError {
  // Most specific first; all SDK errors extend Anthropic.APIError.
  if (err instanceof Anthropic.AuthenticationError)
    return new AiError(loc('The API key was not accepted. Check it in the AI settings.', 'De API-sleutel wordt niet geaccepteerd. Controleer hem in de AI-instellingen.'), 502);
  if (err instanceof Anthropic.PermissionDeniedError)
    return new AiError(loc('This API key has no access to this model.', 'Deze API-sleutel heeft geen toegang tot dit model.'), 502);
  if (err instanceof Anthropic.NotFoundError)
    return new AiError(loc('This model does not exist or is not available to your account.', 'Dit model bestaat niet of is niet beschikbaar voor je account.'), 502);
  if (err instanceof Anthropic.RateLimitError)
    return new AiError(
      loc('Too many requests, or your Anthropic limit was reached. Try again later.', 'Te veel verzoeken of je limiet bij Anthropic is bereikt. Probeer het later opnieuw.'),
      502,
    );
  if (err instanceof Anthropic.BadRequestError)
    return new AiError(loc(`The AI provider rejected the request: ${err.message}`, `De AI-provider weigerde het verzoek: ${err.message}`), 502);
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new AiError(TIMED_OUT, 504);
  if (err instanceof Anthropic.APIConnectionError)
    return new AiError(loc('No connection to the AI provider. Does the server have outbound internet?', 'Geen verbinding met de AI-provider. Heeft de server uitgaand internet?'), 504);
  if (err instanceof Anthropic.APIError)
    return new AiError(loc(`AI provider error (${err.status ?? 'unknown'}).`, `Fout bij de AI-provider (${err.status ?? 'onbekend'}).`), 502);
  return new AiError(loc(`AI request failed: ${(err as Error).message}`, `AI-verzoek mislukt: ${(err as Error).message}`));
}

/** What a tool says, for the model; a failed one is passed on as an error so the model can try something else. */
async function runTool(tools: AiTool[], name: string, input: unknown): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === name);
  return tool ? tool.run(input) : { text: `There is no tool "${name}".`, isError: true };
}

/** Whether this is the last call of a request: after it no more lookups, so the model has to answer. */
const isLast = (round: number, startedAt: number) => round >= MAX_LOOKUP_ROUNDS || Date.now() - startedAt > MAX_LOOKUP_MS;
const ANSWER_NOW = '\n\n(This was the last lookup. Answer now with what you have, and say what is missing.)';

async function completeAnthropic(req: CompletionRequest, s: AiSettings): Promise<string> {
  const client = new Anthropic({ apiKey: s.apiKey, baseURL: s.baseUrl || undefined, timeout: s.timeoutMs, maxRetries: 2 });
  const effort = effortFor(req.feature, s);
  const tools = req.tools ?? [];
  // Only ever appended to: the model's thinking goes back unchanged and is only valid in the same conversation.
  const messages: Anthropic.MessageParam[] = req.messages.map(toAnthropic);
  const startedAt = Date.now();
  let last = !tools.length;
  for (let round = 1; ; round++) {
    if (round > 1) await assertBudget();
    const params = {
      model: s.model,
      // Thinking counts towards max_tokens, so leave room; only what is used is billed.
      max_tokens: req.maxTokens ?? 8000,
      system: req.system,
      messages,
      ...(effort ? { output_config: { effort } } : {}),
      ...(tools.length
        ? {
            tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Tool.InputSchema })),
            tool_choice: { type: last ? ('none' as const) : ('auto' as const) },
            // Each round sends everything before it again; from the cache that costs a fraction.
            cache_control: { type: 'ephemeral' as const },
          }
        : {}),
    };

    let response: Anthropic.Message | Anthropic.Beta.BetaMessage;
    try {
      response = FALLBACK_MODELS.has(s.model)
        ? // On a safety decline the API retries on a fallback model within the same call.
          await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
        : await client.messages.create(params);
    } catch (err) {
      const mapped = apiErrorMessage(err);
      await recordUsage({ feature: req.feature, provider: 'anthropic', model: s.model, input: 0, output: 0, ok: false, error: mapped.message });
      throw mapped;
    }

    const calls = response.stop_reason === 'tool_use' ? response.content.flatMap((b) => (b.type === 'tool_use' ? [b] : [])) : [];
    const text = response.content
      .flatMap((b) => (b.type === 'text' ? [b.text] : []))
      .join('')
      .trim();
    const problem =
      response.stop_reason === 'refusal'
        ? loc('The model refused this request.', 'Het model weigerde dit verzoek.')
        : response.stop_reason === 'max_tokens'
          ? loc('The answer was too long and was cut off.', 'Het antwoord was te lang en is afgekapt.')
          : !text && !calls.length
            ? EMPTY
            : null;
    const u = response.usage;
    await recordUsage({
      feature: req.feature,
      provider: 'anthropic',
      model: response.model,
      input: u.input_tokens,
      output: u.output_tokens,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
      ok: !problem,
      error: problem?.en,
    });
    if (problem) throw new AiError(problem);
    if (!calls.length) return text;
    // Asked for a lookup while there were none left.
    if (last) throw new AiError(EMPTY);

    last = isLast(round, startedAt);
    const results = await Promise.all(calls.map((c) => runTool(tools, c.name, c.input)));
    messages.push(
      { role: 'assistant', content: response.content as Anthropic.ContentBlockParam[] },
      // All results in one message, in the order of the calls.
      {
        role: 'user',
        content: calls.map((c, i) => ({
          type: 'tool_result' as const,
          tool_use_id: c.id,
          content: results[i].text + (last && i === calls.length - 1 ? ANSWER_NOW : ''),
          ...(results[i].isError ? { is_error: true } : {}),
        })),
      },
    );
  }
}

/** Models (per server) that turned out not to take tools; they answer from the prompt alone. Until a restart. */
const withoutTools = new Set<string>();

class ToolsUnsupported extends Error {}

async function completeOpenAi(req: CompletionRequest, s: AiSettings): Promise<string> {
  const base = s.baseUrl || 'https://api.openai.com/v1';
  const key = `${base} ${s.model}`;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (s.apiKey) headers.authorization = `Bearer ${s.apiKey}`;
  let tools = withoutTools.has(key) ? [] : (req.tools ?? []);
  const messages: unknown[] = [{ role: 'system', content: req.system }, ...req.messages.map(toOpenAi)];
  const startedAt = Date.now();
  let last = !tools.length;
  for (let round = 1; ; round++) {
    if (round > 1) await assertBudget();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), s.timeoutMs);
    let data: any;
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: s.model,
          max_tokens: req.maxTokens ?? 8000,
          messages,
          ...(req.json ? { response_format: { type: 'json_object' } } : {}),
          ...(tools.length
            ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })), tool_choice: last ? 'none' : 'auto' }
            : {}),
        }),
      });
      const body = await res.text();
      // For example Ollama: "… does not support tools".
      if (tools.length && round === 1 && [400, 404, 422, 501].includes(res.status) && /tool|function/i.test(body)) throw new ToolsUnsupported(`No tools: ${body.slice(0, 200)}`);
      if (!res.ok) throw new AiError(loc(`The AI provider returned error ${res.status}: ${body.slice(0, 200)}`, `De AI-provider gaf fout ${res.status}: ${body.slice(0, 200)}`));
      data = JSON.parse(body);
    } catch (err) {
      const mapped =
        err instanceof AiError
          ? err
          : (err as Error).name === 'AbortError'
            ? new AiError(TIMED_OUT, 504)
            : new AiError(loc(`AI request failed: ${(err as Error).message}`, `AI-verzoek mislukt: ${(err as Error).message}`));
      await recordUsage({ feature: req.feature, provider: 'openai', model: s.model, input: 0, output: 0, ok: false, error: mapped.message });
      if (err instanceof ToolsUnsupported) {
        withoutTools.add(key);
        tools = [];
        last = true;
        continue;
      }
      throw mapped;
    } finally {
      clearTimeout(timer);
    }
    const message = data.choices?.[0]?.message;
    const text: string = message?.content ?? '';
    const calls: { id: string; function?: { name?: string; arguments?: string } }[] = tools.length && !last ? (message?.tool_calls ?? []) : [];
    const ok = Boolean(text) || calls.length > 0;
    await recordUsage({
      feature: req.feature,
      provider: 'openai',
      model: data.model ?? s.model,
      input: data.usage?.prompt_tokens ?? 0,
      output: data.usage?.completion_tokens ?? 0,
      ok,
      error: ok ? undefined : EMPTY.en,
    });
    if (!ok) throw new AiError(EMPTY);
    if (!calls.length) return text;

    last = isLast(round, startedAt);
    const results = await Promise.all(
      calls.map(async (c): Promise<ToolResult> => {
        let input: unknown;
        try {
          input = JSON.parse(c.function?.arguments || '{}');
        } catch {
          return { text: 'The arguments were not valid JSON.', isError: true };
        }
        return runTool(tools, c.function?.name ?? '', input);
      }),
    );
    messages.push(message, ...calls.map((c, i) => ({ role: 'tool', tool_call_id: c.id, content: results[i].text + (last && i === calls.length - 1 ? ANSWER_NOW : '') })));
  }
}

/** Extract the first JSON object from a model response (tolerates code fences and prose). */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) throw new AiError('AI response contained no JSON object');
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new AiError('AI response contained invalid JSON');
  }
}
