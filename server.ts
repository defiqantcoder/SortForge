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

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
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

  app.post('/api/classify', apiLimiter, async (req, res) => {
    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is not configured on the server. Please set it in Settings > Secrets.',
      });
      return;
    }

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
      'You are SortForge, an expert Windows file classification engine.',
      'Classify every provided file into a clean subfolder destination based on its filename, text snippet (for documents), and Windows PE metadata (FileDescription, ProductName, CompanyName, FileVersion, Authenticode signer for executables).',
      'Strict rules:',
      '1. For files with type "document", destination MUST start with "Documents/<Category>".',
      '2. For files with type "executable", destination MUST start with "Executables/<Category>".',
      '3. Strongly prefer the user\'s enabled categories listed in the prompt when a file fits them; only invent a concise single-word category if none of the enabled categories fit.',
      '4. For each file, write a concise 4-10 word "reason" explaining the specific filename, snippet, or PE metadata signal used (e.g. "Form 1040 tax snippet -> Finance" or "WireGuard LLC VPN PE metadata -> Privacy").',
      '5. Assign a "confidence" level: "High" when strong snippet or PE metadata confirms the category, "Medium" when inferred primarily from filename/extension, or "Low" when ambiguous.',
      '6. Return an entry for EVERY fileId in the input.',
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
          model: 'gemini-helium',
          system_instruction: systemInstruction,
          input: `Classify these files into destination folders:\n${prompt}`,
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
