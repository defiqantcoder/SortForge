import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_GEMINI_MODELS,
  DEFAULT_GEMINI_MODEL,
  formatGeminiError,
  resolveAllowedModel,
  validateClassifyRequest,
} from '../../server';

const validFile = {
  id: 'f-01',
  name: 'Q4_Tax_Return.pdf',
  ext: '.pdf',
  type: 'document' as const,
  snippet: 'Form 1040',
  peMetadata: null,
};

test('resolveAllowedModel defaults to valid model and rejects unknown models', () => {
  assert.deepEqual(resolveAllowedModel(undefined), { ok: true, model: DEFAULT_GEMINI_MODEL });
  assert.deepEqual(resolveAllowedModel(''), { ok: true, model: DEFAULT_GEMINI_MODEL });
  assert.equal(ALLOWED_GEMINI_MODELS.includes(DEFAULT_GEMINI_MODEL), true);

  const valid = resolveAllowedModel('gemini-2.5-pro');
  assert.equal(valid.ok, true);

  const legacy = resolveAllowedModel('gemini-helium');
  assert.equal(legacy.ok, false);

  const nonString = resolveAllowedModel(123);
  assert.equal(nonString.ok, false);
});

test('validateClassifyRequest accepts well-formed payloads and normalizes fields', () => {
  const res = validateClassifyRequest({
    model: 'gemini-2.5-flash',
    useGoogleSearch: false,
    files: [validFile],
    rules: [{ kind: 'document', category: 'Finance', keywords: ['tax', '1040'] }],
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.value.model, 'gemini-2.5-flash');
    assert.equal(res.value.useGoogleSearch, false);
    assert.equal(res.value.files.length, 1);
    assert.equal(res.value.rules.length, 1);
  }
});

test('validateClassifyRequest rejects malformed files, duplicates, bad rules, and disallowed models with 400', () => {
  const cases: [string, unknown][] = [
    ['non-object body', null],
    ['array body', []],
    ['empty files', { files: [] }],
    ['too many files', { files: Array.from({ length: 61 }, (_, i) => ({ ...validFile, id: `f-${i}` })) }],
    ['duplicate file id', { files: [validFile, { ...validFile }] }],
    ['invalid file type', { files: [{ ...validFile, type: 'archive' }] }],
    ['missing file name', { files: [{ ...validFile, name: '   ' }] }],
    ['non-boolean useGoogleSearch', { files: [validFile], useGoogleSearch: 'yes' }],
    ['disallowed model', { files: [validFile], model: 'gemini-helium' }],
    ['non-array rules', { files: [validFile], rules: 'Finance' }],
    ['invalid rule kind', { files: [validFile], rules: [{ kind: 'other', category: 'X', keywords: [] }] }],
    ['empty rule category', { files: [validFile], rules: [{ kind: 'document', category: '', keywords: [] }] }],
    ['non-array rule keywords', { files: [validFile], rules: [{ kind: 'document', category: 'Fin', keywords: 'tax' }] }],
    ['non-string keyword', { files: [validFile], rules: [{ kind: 'document', category: 'Fin', keywords: [42] }] }],
  ];

  for (const [label, payload] of cases) {
    const res = validateClassifyRequest(payload);
    assert.equal(res.ok, false, `expected failure for: ${label}`);
    if (!res.ok) {
      assert.equal(res.status, 400, `expected 400 for: ${label}`);
    }
  }
});

test('formatGeminiError maps upstream statuses accurately', () => {
  assert.equal(formatGeminiError({ status: 400, message: 'API_KEY_INVALID' }).status, 401);
  assert.equal(formatGeminiError({ status: 403, message: 'PERMISSION_DENIED' }).status, 403);
  assert.equal(formatGeminiError({ status: 429, message: 'RESOURCE_EXHAUSTED' }).status, 429);
  assert.equal(formatGeminiError({ status: 404, message: 'model not found' }).status, 502);
  assert.equal(formatGeminiError({ status: 503, message: 'unavailable' }).status, 503);
  assert.equal(formatGeminiError(new Error('network blip')).status, 502);
});
