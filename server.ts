import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

export const ALLOWED_GEMINI_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
] as const;

export type AllowedGeminiModel = (typeof ALLOWED_GEMINI_MODELS)[number];

export const DEFAULT_GEMINI_MODEL: AllowedGeminiModel = 'gemini-2.5-flash';

const ALLOWED_MODEL_SET = new Set<string>(ALLOWED_GEMINI_MODELS);
const MAX_FILES_PER_REQUEST = 60;
const MAX_RULES_PER_REQUEST = 100;
const MAX_KEYWORDS_PER_RULE = 50;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveGeminiApiKey(override?: string): string | null {
  const candidate = (override ?? process.env.GEMINI_API_KEY ?? '').trim();
  if (!candidate || candidate === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return candidate;
}

export function resolveAllowedModel(
  raw?: unknown,
): { ok: true; model: AllowedGeminiModel } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, model: DEFAULT_GEMINI_MODEL };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Field "model" must be a string.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, model: DEFAULT_GEMINI_MODEL };
  }
  if (!ALLOWED_MODEL_SET.has(trimmed)) {
    return {
      ok: false,
      error: `Unsupported Gemini model "${trimmed}". Allowed models: ${ALLOWED_GEMINI_MODELS.join(', ')}.`,
    };
  }
  return { ok: true, model: trimmed as AllowedGeminiModel };
}

function createGeminiClient(apiKeyOverride?: string): GoogleGenAI | null {
  const apiKey = resolveGeminiApiKey(apiKeyOverride);
  if (!apiKey) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export interface ClassifyFilePayload {
  id: string;
  name: string;
  ext: string;
  type: 'document' | 'executable';
  snippet: string | null;
  peMetadata: {
    FileDescription: string;
    ProductName: string;
    CompanyName: string;
    FileVersion: string;
    signature: {
      signed: boolean;
      signer: string | null;
    } | null;
  } | null;
}

export interface ClassifyRulePayload {
  kind: 'document' | 'executable';
  category: string;
  keywords: string[];
}

export interface ValidatedClassifyRequest {
  model: AllowedGeminiModel;
  useGoogleSearch: boolean;
  files: ClassifyFilePayload[];
  rules: ClassifyRulePayload[];
}

export function validateClassifyRequest(
  body: unknown,
): { ok: true; value: ValidatedClassifyRequest } | { ok: false; status: number; error: string } {
  if (!isPlainObject(body)) {
    return { ok: false, status: 400, error: 'Request body must be a JSON object.' };
  }

  const modelResult = resolveAllowedModel(body.model);
  if (!modelResult.ok) {
    return { ok: false, status: 400, error: modelResult.error };
  }

  if (body.useGoogleSearch !== undefined && typeof body.useGoogleSearch !== 'boolean') {
    return { ok: false, status: 400, error: 'Field "useGoogleSearch" must be a boolean.' };
  }
  const useGoogleSearch = body.useGoogleSearch !== false;

  const rawFiles = body.files;
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    return { ok: false, status: 400, error: 'Request must include a non-empty "files" array.' };
  }
  if (rawFiles.length > MAX_FILES_PER_REQUEST) {
    return {
      ok: false,
      status: 400,
      error: `A maximum of ${MAX_FILES_PER_REQUEST} files can be classified per request.`,
    };
  }

  const seenIds = new Set<string>();
  const files: ClassifyFilePayload[] = [];
  for (let i = 0; i < rawFiles.length; i++) {
    const raw = rawFiles[i];
    if (!isPlainObject(raw)) {
      return { ok: false, status: 400, error: `files[${i}] must be an object.` };
    }
    if (typeof raw.id !== 'string' || !raw.id.trim() || raw.id.length > 200) {
      return {
        ok: false,
        status: 400,
        error: `files[${i}].id must be a non-empty string (max 200 chars).`,
      };
    }
    const id = raw.id.trim();
    if (seenIds.has(id)) {
      return { ok: false, status: 400, error: `Duplicate file id "${id}" in files array.` };
    }
    seenIds.add(id);

    if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 260) {
      return {
        ok: false,
        status: 400,
        error: `files[${i}].name must be a non-empty string (max 260 chars).`,
      };
    }
    if (raw.type !== 'document' && raw.type !== 'executable') {
      return {
        ok: false,
        status: 400,
        error: `files[${i}].type must be "document" or "executable".`,
      };
    }
    if (raw.ext !== undefined && (typeof raw.ext !== 'string' || raw.ext.length > 32)) {
      return {
        ok: false,
        status: 400,
        error: `files[${i}].ext must be a string (max 32 chars).`,
      };
    }
    if (raw.snippet !== undefined && raw.snippet !== null && typeof raw.snippet !== 'string') {
      return { ok: false, status: 400, error: `files[${i}].snippet must be a string or null.` };
    }
    if (raw.peMetadata !== undefined && raw.peMetadata !== null && !isPlainObject(raw.peMetadata)) {
      return {
        ok: false,
        status: 400,
        error: `files[${i}].peMetadata must be an object or null.`,
      };
    }

    const pe = isPlainObject(raw.peMetadata) ? raw.peMetadata : null;
    const sig = pe && isPlainObject(pe.signature) ? pe.signature : null;

    files.push({
      id,
      name: raw.name.trim(),
      ext: typeof raw.ext === 'string' ? raw.ext.trim() : '',
      type: raw.type,
      snippet: typeof raw.snippet === 'string' ? raw.snippet.slice(0, 600) : null,
      peMetadata: pe
        ? {
            FileDescription: String(pe.FileDescription ?? '').slice(0, 200),
            ProductName: String(pe.ProductName ?? '').slice(0, 200),
            CompanyName: String(pe.CompanyName ?? '').slice(0, 200),
            FileVersion: String(pe.FileVersion ?? '').slice(0, 80),
            signature: sig
              ? {
                  signed: Boolean(sig.signed),
                  signer: typeof sig.signer === 'string' ? sig.signer.slice(0, 200) : null,
                }
              : null,
          }
        : null,
    });
  }

  const rawRules = body.rules;
  const rules: ClassifyRulePayload[] = [];
  if (rawRules !== undefined) {
    if (!Array.isArray(rawRules)) {
      return { ok: false, status: 400, error: 'Field "rules" must be an array when provided.' };
    }
    if (rawRules.length > MAX_RULES_PER_REQUEST) {
      return {
        ok: false,
        status: 400,
        error: `A maximum of ${MAX_RULES_PER_REQUEST} rules can be provided per request.`,
      };
    }

    for (let i = 0; i < rawRules.length; i++) {
      const r = rawRules[i];
      if (!isPlainObject(r)) {
        return { ok: false, status: 400, error: `rules[${i}] must be an object.` };
      }
      if (r.kind !== 'document' && r.kind !== 'executable') {
        return {
          ok: false,
          status: 400,
          error: `rules[${i}].kind must be "document" or "executable".`,
        };
      }
      if (typeof r.category !== 'string' || !r.category.trim() || r.category.length > 80) {
        return {
          ok: false,
          status: 400,
          error: `rules[${i}].category must be a non-empty string (max 80 chars).`,
        };
      }
      if (!Array.isArray(r.keywords) || r.keywords.length > MAX_KEYWORDS_PER_RULE) {
        return {
          ok: false,
          status: 400,
          error: `rules[${i}].keywords must be an array (max ${MAX_KEYWORDS_PER_RULE} entries).`,
        };
      }
      const keywords: string[] = [];
      for (let k = 0; k < r.keywords.length; k++) {
        const kw = r.keywords[k];
        if (typeof kw !== 'string' || kw.length > 64) {
          return {
            ok: false,
            status: 400,
            error: `rules[${i}].keywords[${k}] must be a string (max 64 chars).`,
          };
        }
        const trimmed = kw.trim();
        if (trimmed) keywords.push(trimmed);
      }

      rules.push({
        kind: r.kind,
        category: r.category.trim(),
        keywords,
      });
    }
  }

  return {
    ok: true,
    value: {
      model: modelResult.model,
      useGoogleSearch,
      files,
      rules,
    },
  };
}

function isRetryableError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  if (typeof status === 'number') {
    return status === 500 || status === 502 || status === 503 || status === 504;
  }
  const msg = String((err as Error)?.message || '').toLowerCase();
  return msg.includes('fetch failed') || msg.includes('econnreset') || msg.includes('timeout');
}

async function runWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let attempt = 0;
  let lastError: unknown;
  while (attempt <= maxRetries) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries || !isRetryableError(err)) {
        throw err;
      }
      const delayMs = 400 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      attempt += 1;
    }
  }
  throw lastError;
}

export function formatGeminiError(err: unknown): { status: number; message: string } {
  const errorObj = err as { status?: number; message?: string };
  const rawMessage = errorObj?.message || 'Unexpected error calling Gemini API.';
  const lower = rawMessage.toLowerCase();

  if (
    errorObj?.status === 401 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid')
  ) {
    return {
      status: 401,
      message:
        'Gemini API key is missing or invalid. Update your key in Settings -> API Keys or server .env.',
    };
  }

  if (errorObj?.status === 403 || lower.includes('permission_denied')) {
    return {
      status: 403,
      message:
        'Gemini API access denied. Verify your API key permissions and enabled APIs.',
    };
  }

  if (errorObj?.status === 429 || lower.includes('resource_exhausted')) {
    return {
      status: 429,
      message:
        'Gemini API rate limit or quota reached. Wait a moment or check your billing quota.',
    };
  }

  if (errorObj?.status === 400) {
    return { status: 400, message: rawMessage };
  }

  if (errorObj?.status === 404) {
    return {
      status: 502,
      message: 'Configured Gemini model was not found upstream. Select another model in Settings.',
    };
  }

  const upstreamStatus =
    typeof errorObj?.status === 'number' && errorObj.status >= 500 && errorObj.status < 600
      ? errorObj.status
      : 502;
  return {
    status: upstreamStatus,
    message: rawMessage,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // Return structured 400/413 JSON for malformed or oversized request bodies.
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    const httpErr = err as { status?: number; type?: string };
    if (httpErr?.type === 'entity.too.large' || httpErr?.status === 413) {
      res.status(413).json({ error: 'Request payload exceeds the 2 MB limit.' });
      return;
    }
    if (err instanceof SyntaxError && httpErr?.status === 400) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    next(err);
  });

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many classification requests. Please wait a minute and try again.' },
  });

  const staticLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
  });

  app.get('/api/config/status', apiLimiter, (_req, res) => {
    res.json({
      geminiConfigured: Boolean(resolveGeminiApiKey()),
      defaultModel: DEFAULT_GEMINI_MODEL,
      allowedModels: [...ALLOWED_GEMINI_MODELS],
    });
  });

  app.post('/api/config/test-gemini', apiLimiter, async (req, res) => {
    if (req.body !== undefined && !isPlainObject(req.body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }

    const headerKey =
      typeof req.headers['x-gemini-api-key'] === 'string'
        ? req.headers['x-gemini-api-key']
        : undefined;
    const ai = createGeminiClient(headerKey);
    if (!ai) {
      res.status(400).json({
        error: 'No Gemini API key provided and GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const modelResult = resolveAllowedModel(req.body?.model);
    if (!modelResult.ok) {
      res.status(400).json({ error: modelResult.error });
      return;
    }

    try {
      await ai.interactions.create({
        model: modelResult.model,
        input: 'Reply with OK.',
        store: false,
      });
      res.json({ ok: true, model: modelResult.model });
    } catch (err) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/classify', apiLimiter, async (req, res) => {
    const validation = validateClassifyRequest(req.body);
    if (!validation.ok) {
      res.status(validation.status).json({ error: validation.error });
      return;
    }

    const headerKey =
      typeof req.headers['x-gemini-api-key'] === 'string'
        ? req.headers['x-gemini-api-key']
        : undefined;
    const ai = createGeminiClient(headerKey);
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is not configured. Add one in Settings -> API Keys or set it in your server .env file.',
      });
      return;
    }

    const { model, useGoogleSearch, files, rules } = validation.value;

    const docCategories = rules
      .filter((r) => r.kind === 'document' && r.category)
      .map((r) => `${r.category} (${r.keywords.join(', ')})`);
    const exeCategories = rules
      .filter((r) => r.kind === 'executable' && r.category)
      .map((r) => `${r.category} (${r.keywords.join(', ')})`);

    const systemInstruction = [
      'You are SortForge, a Windows file classifier. Return one classification for every input fileId.',
      '- Destination: "Documents/<Category>" for type "document", "Executables/<Category>" for type "executable".',
      '- Reuse enabled categories first; invent a concise 1-word category only if none fit.',
      '- Signals: use filename, snippet, and PE metadata (ProductName, CompanyName, FileDescription, signer).',
      '- Lookup: if a file or app is unfamiliar or ambiguous, run a quick Google search on its name/publisher to confirm its purpose.',
      '- Reason: 4-8 words naming the key signal (e.g. "Form 1040 snippet -> Finance", "WireGuard VPN PE -> Privacy").',
      '- Confidence: "High" (snippet/PE/search confirmed), "Medium" (filename/ext only), or "Low" (ambiguous).',
    ].join('\n');

    const prompt = JSON.stringify(
      {
        enabledCategories: {
          Documents:
            docCategories.length > 0 ? docCategories : ['Finance', 'Work', 'Personal', 'Reference'],
          Executables:
            exeCategories.length > 0
              ? exeCategories
              : ['Security', 'Privacy', 'Games', 'Productivity', 'Utilities'],
        },
        files,
      },
      null,
      2,
    );

    try {
      const interaction = await runWithRetry(() =>
        ai.interactions.create({
          model,
          system_instruction: systemInstruction,
          input: `Classify these files into destination folders:\n${prompt}`,
          ...(useGoogleSearch ? { tools: [{ type: 'google_search' }] } : {}),
          generation_config: {
            thinking_level: 'low',
          },
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                classifications: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      fileId: {
                        type: 'string',
                        description: 'The exact id of the input file.',
                      },
                      destination: {
                        type: 'string',
                        description:
                          'Target folder path formatted as Documents/<Category> or Executables/<Category>.',
                      },
                      reason: {
                        type: 'string',
                        description:
                          'Concise explanation citing the filename, text snippet, or PE metadata signal.',
                      },
                      confidence: {
                        type: 'string',
                        enum: ['High', 'Medium', 'Low'],
                        description: 'Classification confidence level.',
                      },
                    },
                    required: ['fileId', 'destination', 'reason', 'confidence'],
                  },
                },
              },
              required: ['classifications'],
            },
          },
        }),
      );

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: 'Gemini returned an empty classification response.' });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        res.status(502).json({ error: 'Gemini returned malformed JSON.' });
        return;
      }

      const classifications =
        isPlainObject(parsed) && Array.isArray(parsed.classifications)
          ? parsed.classifications
          : [];

      res.json({ classifications });
    } catch (err) {
      const { status, message } = formatGeminiError(err);
      console.error('[SortForge /api/classify] Error:', message);
      res.status(status).json({ error: message });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', staticLimiter, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SortForge server running on http://0.0.0.0:${PORT}`);
  });
}

const isEntrypoint =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isEntrypoint) {
  startServer().catch((err) => {
    console.error('Failed to start SortForge server:', err);
    process.exit(1);
  });
}
