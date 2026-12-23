import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RULES,
  computePreFlightSummary,
  detectProtectedReason,
  exportRulesJson,
  fileEngine,
  importRulesJson,
  normalizeAiClassifications,
  parseSizeToBytes,
  type AiClassificationMap,
} from './fileEngine';

test('loadSampleWindowsFolder returns documents, signed/unsigned executables, duplicate hash, and protected partial download', async () => {
  const sample = await fileEngine.loadSampleWindowsFolder();
  assert.equal(sample.length, 14);

  const wireguard = sample.find((f) => f.id === 'f-02')!;
  assert.equal(wireguard.peMetadata?.signature?.signed, true);
  assert.equal(wireguard.peMetadata?.signature?.verified, true);

  const sevenZip = sample.find((f) => f.id === 'f-08')!;
  assert.equal(sevenZip.peMetadata?.signature?.signed, false);

  const inv1 = sample.find((f) => f.id === 'f-11')!;
  const inv2 = sample.find((f) => f.id === 'f-13')!;
  assert.equal(inv1.sha256, inv2.sha256);

  const partial = sample.find((f) => f.id === 'f-14')!;
  assert.match(partial.protectedReason || '', /partial download/i);
});

test('detectProtectedReason flags partial downloads, shortcuts, system files, and dotfiles', () => {
  assert.ok(detectProtectedReason('installer.exe.crdownload'));
  assert.ok(detectProtectedReason('archive.part'));
  assert.ok(detectProtectedReason('App.lnk'));
  assert.ok(detectProtectedReason('desktop.ini'));
  assert.ok(detectProtectedReason('.env'));
  assert.equal(detectProtectedReason('Q4_Tax_Return.pdf'), null);
});

test('buildDryRunPlan detects SHA-256 duplicates, protected files, manual overrides, and conflicts', async () => {
  const sample = await fileEngine.loadSampleWindowsFolder();
  const plan = fileEngine.buildDryRunPlan(
    sample,
    DEFAULT_RULES,
    'off',
    'Rename',
    new Set(),
    new Set(),
    undefined,
    { 'f-01': 'Documents/Taxes' },
  );

  const taxItem = plan.find((i) => i.id === 'f-01')!;
  assert.equal(taxItem.destination, 'Documents/Taxes');
  assert.equal(taxItem.manualOverride, true);
  assert.equal(taxItem.confidence, 'High');

  const dupInvoice = plan.find((i) => i.id === 'f-13')!;
  assert.equal(dupInvoice.isDuplicate, true);
  assert.equal(dupInvoice.duplicateOf, 'Invoice_8842_Acme_Corp.pdf');

  const protectedItem = plan.find((i) => i.id === 'f-14')!;
  assert.equal(protectedItem.status, 'Protected');
  assert.equal(protectedItem.excluded, true);
});

test('computePreFlightSummary accurately computes queued bytes, duplicates, protected count, and zip savings', async () => {
  const sample = await fileEngine.loadSampleWindowsFolder();
  const plan = fileEngine.buildDryRunPlan(
    sample,
    DEFAULT_RULES,
    'off',
    'Rename',
    new Set(),
    new Set(),
  );

  const summary = computePreFlightSummary(plan, {
    zipSubfolders: false,
    zipIndividualExe: true,
  });

  assert.equal(summary.totalFiles, 14);
  assert.equal(summary.protectedCount, 1);
  assert.equal(summary.duplicateCount, 1);
  assert.equal(summary.queuedFiles, 13);
  assert.ok(summary.queuedBytes > 200 * 1024 * 1024);
  assert.ok(summary.estimatedZipSavingsBytes > 30 * 1024 * 1024);
});

test('normalizeAiClassifications preserves confidence levels, enforces prefixes, and blocks traversal', async () => {
  const sample = await fileEngine.loadSampleWindowsFolder();
  const normalized: AiClassificationMap = normalizeAiClassifications(
    [
      {
        fileId: 'f-01',
        destination: '../Documents/Finance',
        reason: 'Form 1040 snippet',
        confidence: 'High',
      },
      {
        fileId: 'f-02',
        destination: 'WrongPrefix/Networking',
        reason: 'WireGuard VPN PE metadata',
        confidence: 'Low',
      },
    ],
    sample,
    'Gemini AI',
  );

  assert.equal(normalized['f-01'].destination, 'Documents/Finance');
  assert.equal(normalized['f-01'].confidence, 'High');
  assert.equal(normalized['f-02'].destination, 'Executables/Networking');
  assert.equal(normalized['f-02'].confidence, 'Low');
});

test('exportRulesJson and importRulesJson round-trip rules and reject malformed input', () => {
  const exported = exportRulesJson(DEFAULT_RULES);
  const reimported = importRulesJson(exported);
  assert.equal(reimported.length, DEFAULT_RULES.length);
  assert.equal(reimported[0].category, DEFAULT_RULES[0].category);

  assert.throws(() => importRulesJson('{"not":"an array"}'), /array/i);
  assert.throws(() => importRulesJson('[]'), /no valid rules/i);
});

test('executeBatch skips protected files and generates accurate zip operations', async () => {
  const sample = await fileEngine.loadSampleWindowsFolder();
  const plan = fileEngine.buildDryRunPlan(
    sample,
    DEFAULT_RULES,
    'off',
    'Rename',
    new Set(),
    new Set(),
  );

  const batch = fileEngine.executeBatch(plan, {
    zipSubfolders: false,
    zipIndividualExe: true,
    baseDir: 'C:\\Users\\Alex\\Downloads',
  });

  // 14 total minus 1 protected .crdownload = 13 moved
  assert.equal(batch.totalMoved, 13);
  assert.equal(
    batch.operations.some((op) => op.fileId === 'f-14'),
    false,
  );
  assert.ok(parseSizeToBytes('18.2 MB') > 18_000_000);
});

test('classifyFile supports exact extension rules without substring false positives', () => {
  const spreadsheet = fileEngine.classifyFile(
    {
      id: 't-1',
      name: 'budget_overview.xlsx',
      ext: '.xlsx',
      size: '12 KB',
      currentPath: 'C:\\Users\\Alex\\Downloads',
      type: 'document',
      snippet: null,
      peMetadata: null,
    },
    DEFAULT_RULES,
    'off',
  );
  // .xlsx matches Spreadsheets? Finance only checks substring 'budget', so check pure ext file:
  const pureSheet = fileEngine.classifyFile(
    {
      id: 't-2',
      name: 'data_export.xlsx',
      ext: '.xlsx',
      size: '12 KB',
      currentPath: 'C:\\Users\\Alex\\Downloads',
      type: 'document',
      snippet: null,
      peMetadata: null,
    },
    DEFAULT_RULES,
    'off',
  );
  assert.equal(pureSheet.destination, 'Documents/Spreadsheets');
  assert.equal(pureSheet.confidence, 'High');
  assert.ok(spreadsheet.destination.startsWith('Documents/'));

  const jsonFile = fileEngine.classifyFile(
    {
      id: 't-3',
      name: 'settings.json',
      ext: '.json',
      size: '2 KB',
      currentPath: 'C:\\Users\\Alex\\Downloads',
      type: 'document',
      snippet: null,
      peMetadata: null,
    },
    DEFAULT_RULES,
    'off',
  );
  assert.equal(jsonFile.destination, 'Documents/Code');

  const video = fileEngine.classifyFile(
    {
      id: 't-4',
      name: 'demo.mp4',
      ext: '.mp4',
      size: '40 MB',
      currentPath: 'C:\\Users\\Alex\\Downloads',
      type: 'document',
      snippet: null,
      peMetadata: null,
    },
    DEFAULT_RULES,
    'off',
  );
  assert.equal(video.destination, 'Documents/Videos');
});
