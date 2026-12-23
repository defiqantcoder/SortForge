import 'dotenv/config';
import express from 'express';
import rateLimit from 'express-rate-limit';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const DEFAULT_GEMINI_MODEL = 'gemini-helium';
const MODEL_NAME_RE = /^[a-zA-Z0-9._-]+$/;

function resolveGeminiApiKey(override?: string): string | null {
  const candidate = (override ?? process.env.GEMINI_API_KEY ?? '').trim();
  if (!candidate || candidate === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return candidate;
}

function resolveModelName(raw?: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && trimmed.length <= 80 && MODEL_NAME_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_GEMINI_MODEL;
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

interface ClassifyFilePayload {
  id: string;
  name: string;
  ext?: string;
  type: 'document' | 'executable';
  snippet?: string | null;
  peMetadata?: {
    FileDescription?: string;
    ProductName?: string;
    CompanyName?: string;
    FileVersion?: string;
    signature?: {
      signed: boolean;
      signer?: string | null;
    } | null;
  } | null;
}

interface ClassifyRulePayload {
  kind: 'document' | 'executable';
  category: string;
  keywords: string[];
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

function formatGeminiError(err: unknown): { status: number; message: string } {
  const errorObj = err as { status?: number; message?: string };
  const rawMessage = errorObj?.message || 'Unexpected error calling Gemini API.';
  const lower = rawMessage.toLowerCase();

  if (
    errorObj?.status === 400 ||
    errorObj?.status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('api key not valid')
  ) {
    return {
      status: errorObj?.status || 403,
      message:
        'Gemini API key is missing or invalid. Please check your GEMINI_API_KEY in Settings > Secrets.',
    };
  }

  if (errorObj?.status === 429 || lower.includes('resource_exhausted')) {
    return {
      status: 429,
      message:
        'Gemini API rate limit or quota reached. Please wait a moment or check your billing quota in Settings > Secrets.',
    };
  }

  return {
    status: typeof errorObj?.status === 'number' && errorObj.status >= 400 ? errorObj.status : 500,
    message: rawMessage,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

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
    });
  });

  app.post('/api/config/test-gemini', apiLimiter, async (req, res) => {
    const headerKey = typeof req.headers['x-gemini-api-key'] === 'string'
      ? req.headers['x-gemini-api-key']
      : undefined;
    const ai = createGeminiClient(headerKey);
    if (!ai) {
      res.status(400).json({
        error: 'No Gemini API key provided and GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const model = resolveModelName(req.body?.model);
    try {
      await ai.interactions.create({
        model,
        input: 'Reply with OK.',
        store: false,
      });
      res.json({ ok: true, model });
    } catch (err) {
      const { status, message } = formatGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/classify', apiLimiter, async (req, res) => {
    const headerKey = typeof req.headers['x-gemini-api-key'] === 'string'
      ? req.headers['x-gemini-api-key']
      : undefined;
    const ai = createGeminiClient(headerKey);
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is not configured. Add one in Settings → API Keys or set it in your server .env file.',
      });
      return;
    }

    const model = resolveModelName(req.body?.model);
    const useGoogleSearch = req.body?.useGoogleSearch !== false;

    const rawFiles = req.body?.files;
    const rawRules = req.body?.rules;

    if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
      res.status(400).json({ error: 'Request must include a non-empty files array.' });
      return;
    }

    if (rawFiles.length > 60) {
      res.status(400).json({ error: 'A maximum of 60 files can be classified per request.' });
      return;
    }

    const files: ClassifyFilePayload[] = rawFiles.map((f) => ({
      id: String(f?.id ?? ''),
      name: String(f?.name ?? ''),
      ext: typeof f?.ext === 'string' ? f.ext : '',
      type: f?.type === 'executable' ? 'executable' : 'document',
      snippet: typeof f?.snippet === 'string' ? f.snippet.slice(0, 600) : null,
      peMetadata: f?.peMetadata
        ? {
            FileDescription: String(f.peMetadata.FileDescription ?? '').slice(0, 200),
            ProductName: String(f.peMetadata.ProductName ?? '').slice(0, 200),
            CompanyName: String(f.peMetadata.CompanyName ?? '').slice(0, 200),
            FileVersion: String(f.peMetadata.FileVersion ?? '').slice(0, 80),
            signature: f.peMetadata.signature
              ? {
                  signed: Boolean(f.peMetadata.signature.signed),
                  signer:
                    typeof f.peMetadata.signature.signer === 'string'
                      ? f.peMetadata.signature.signer.slice(0, 200)
                      : null,
                }
              : null,
          }
        : null,
    }));

    const rules: ClassifyRulePayload[] = Array.isArray(rawRules)
      ? rawRules.map((r) => ({
          kind: r?.kind === 'executable' ? 'executable' : 'document',
          category: String(r?.category ?? '').trim(),
          keywords: Array.isArray(r?.keywords)
            ? r.keywords.map((k: unknown) => String(k).trim()).filter(Boolean)
            : [],
        }))
      : [];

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
          Documents: docCategories.length > 0 ? docCategories : ['Finance', 'Work', 'Personal', 'Reference'],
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

      const parsed = JSON.parse(rawText);
      const classifications = Array.isArray(parsed?.classifications)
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

startServer().catch((err) => {
  console.error('Failed to start SortForge server:', err);
  process.exit(1);
});
