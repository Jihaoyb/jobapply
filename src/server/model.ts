import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Database } from './db.js';
import { appendEvent, HttpError } from './ledger.js';

export interface ModelRequest<T> {
  applicantId: string;
  jobId: string;
  purpose:
    'eligibility' | 'answer_equivalence' | 'contact_ranking' | 'outreach_draft';
  promptVersion: string;
  instructions: string;
  input: string;
  output: z.ZodType<T>;
}
interface ModelConfig {
  apiKey?: string;
  solModel: string;
  lunaModel: string;
}
/** Only curated messages cross the provider boundary; never expose raw provider errors. */
export class ModelCallError extends Error {
  constructor(
    public readonly failure: string,
    detail: string,
  ) {
    super(`Model call failed: ${detail}`);
    this.name = 'ModelCallError';
  }
}
async function rejectedRequest(response: Response): Promise<ModelCallError> {
  let code: unknown, param: unknown;
  try {
    const error = (await response.json())?.error;
    code = error?.code;
    param = error?.param;
  } catch {}
  if (response.status === 401)
    return new ModelCallError(
      'authentication',
      'OpenAI rejected the API key (HTTP 401). Check OPENAI_API_KEY in Railway, then redeploy.',
    );
  if (code === 'insufficient_quota')
    return new ModelCallError(
      'quota',
      'OpenAI API quota is exhausted. Check the API project billing and spending limits before retrying.',
    );
  if (response.status === 403)
    return new ModelCallError(
      'permission',
      'OpenAI denied this API project access (HTTP 403). Check key permissions and model access.',
    );
  if (response.status === 404 || code === 'model_not_found')
    return new ModelCallError(
      'model_access',
      'The configured OpenAI model was not found or is unavailable to this API project. Check model access and OPENAI_SOL_MODEL.',
    );
  if (response.status === 429)
    return new ModelCallError(
      'rate_limit',
      'OpenAI rate-limited the request (HTTP 429). Wait before retrying and check project limits.',
    );
  if (response.status === 400)
    return new ModelCallError(
      'invalid_request',
      `OpenAI rejected the request settings (HTTP 400)${typeof param === 'string' && ['model', 'input', 'instructions', 'reasoning.effort', 'text.format', 'text.format.type', 'text.format.schema', 'max_output_tokens', 'store'].includes(param) ? `; parameter: ${param}` : ''}. Check the configured model and its supported request parameters.`,
    );
  if (response.status >= 500)
    return new ModelCallError(
      'provider_unavailable',
      'OpenAI returned a service error. Retry later.',
    );
  return new ModelCallError(
    'request_rejected',
    'OpenAI rejected the request. Check the API project configuration.',
  );
}
const responseSchema = z.object({
  status: z.literal('completed'),
  model: z.string().min(1),
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
  }),
  output: z.array(
    z.object({
      type: z.string(),
      content: z
        .array(z.object({ type: z.string(), text: z.string().optional() }))
        .optional(),
    }),
  ),
});
/** The only provider boundary. No key, raw prompt, or provider error enters the ledger. */
export function modelCaller(
  db: Database,
  config: ModelConfig,
  transport: typeof fetch = fetch,
) {
  return async function callModel<T>(request: ModelRequest<T>): Promise<T> {
    z.string().trim().min(1).parse(request.promptVersion);
    const owner = await db.query(
      'SELECT id FROM jobs WHERE id=$1 AND applicant_id=$2',
      [request.jobId, request.applicantId],
    );
    if (!owner.rows.length) throw new HttpError(404, 'Job not found');
    if (!config.apiKey?.trim())
      throw new ModelCallError(
        'not_configured',
        'OPENAI_API_KEY is missing. Configure it in Railway and redeploy.',
      );
    const requestedModel =
      request.purpose === 'eligibility' ? config.solModel : config.lunaModel;
    let model = requestedModel,
      inputTokens: number | null = null,
      outputTokens: number | null = null;
    const callId = randomUUID();
    let result: T | undefined,
      completed = false;
    let failure: ModelCallError | null = null,
      receivedResponse = false;
    // Send the same contract enforced locally as a strict Responses API schema.
    // Structured output avoids legacy JSON-mode compatibility and prompt checks.
    const { $schema: _dialect, ...outputSchema } = z.toJSONSchema(
      request.output,
      { target: 'draft-7' },
    );
    try {
      const response = await transport('https://api.openai.com/v1/responses', {
        method: 'POST',
        signal: AbortSignal.timeout(60_000),
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: requestedModel,
          instructions: request.instructions,
          input: request.input,
          reasoning: { effort: 'low' },
          store: false,
          max_output_tokens: 4000,
          text: {
            format: {
              type: 'json_schema',
              name: 'jobapply_result',
              strict: true,
              schema: outputSchema,
            },
          },
        }),
      });
      if (!response.ok) throw await rejectedRequest(response);
      receivedResponse = true;
      const body: unknown = await response.json();
      // Usage still counts when a response is incomplete, refused, or fails validation.
      const accounting = z
        .object({
          model: z.string().min(1),
          usage: z.object({
            input_tokens: z.number().int().nonnegative(),
            output_tokens: z.number().int().nonnegative(),
          }),
        })
        .safeParse(body);
      if (accounting.success) {
        model = accounting.data.model;
        inputTokens = accounting.data.usage.input_tokens;
        outputTokens = accounting.data.usage.output_tokens;
      }
      const parsed = responseSchema.parse(body);
      const text = parsed.output
        .filter((item) => item.type === 'message')
        .flatMap((item) => item.content ?? [])
        .filter((item) => item.type === 'output_text')
        .map((item) => item.text ?? '')
        .join('');
      result = request.output.parse(JSON.parse(text));
      completed = true;
    } catch (error) {
      failure =
        error instanceof ModelCallError
          ? error
          : error instanceof Error &&
              ['TimeoutError', 'AbortError'].includes(error.name)
            ? new ModelCallError(
                'timeout',
                'OpenAI did not finish within the request timeout. Retry later.',
              )
            : receivedResponse
              ? new ModelCallError(
                  'invalid_response',
                  'OpenAI returned an incomplete response or output that did not match the expected format. Retry; repeated failures need investigation.',
                )
              : new ModelCallError(
                  'network',
                  'Could not reach OpenAI. Check network availability and retry.',
                );
      console.warn(
        'OpenAI model request failed',
        JSON.stringify({ failure: failure.failure, model: requestedModel }),
      );
    }
    const status = completed ? ('completed' as const) : ('failed' as const);
    await db.transaction(async (sql) => {
      await sql.query(
        'INSERT INTO model_calls (id,applicant_id,job_id,provider,model,prompt_version,input_tokens,output_tokens,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [
          callId,
          request.applicantId,
          request.jobId,
          'openai',
          model,
          request.promptVersion,
          inputTokens,
          outputTokens,
          status,
        ],
      );
      await appendEvent(
        sql,
        request.applicantId,
        request.jobId,
        'model.called',
        {
          callId,
          provider: 'openai',
          model,
          promptVersion: request.promptVersion,
          inputTokens,
          outputTokens,
          status,
        },
      );
    });
    if (!completed)
      throw (
        failure ??
        new ModelCallError(
          'unknown',
          'Screening failed. Retry or review manually.',
        )
      );
    return result as T;
  };
}

export function configuredModelCaller(db: Database) {
  return modelCaller(db, {
    apiKey: process.env.OPENAI_API_KEY,
    solModel: process.env.OPENAI_SOL_MODEL ?? 'gpt-6.1-sol',
    lunaModel: process.env.OPENAI_LUNA_MODEL ?? 'gpt-6-luna',
  });
}
