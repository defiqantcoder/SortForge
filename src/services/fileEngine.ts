// ============================================================================
// ISOLATED SERVICE MODULE: src/services/fileEngine.ts
// ----------------------------------------------------------------------------
// All filesystem scanning, SHA-256 hashing, protected-file detection, PE
// metadata & Authenticode inspection, Gemini + local Ollama classification,
// dry-run planning, pre-flight stats, zipping, watch mode, rule persistence,
// and JSON undo logging live here.
// ============================================================================

export type FileKind = 'document' | 'executable';
export type AiMode = 'off' | 'gemini' | 'ollama';
export type ConflictMode = 'Rename' | 'Skip' | 'Overwrite';
export type SubfolderMode = 'keep-together' | 'root-only' | 'flatten';
export type ArchiveFormat = 'zip' | 'zip-store' | '7z' | 'tar.gz';

export interface ArchiveFormatOption {
  id: ArchiveFormat;
  label: string;
  ext: '.zip' | '.7z' | '.tar.gz';
  description: string;
  exeSavingsRatio: number;
  docSavingsRatio: number;
}

export const ARCHIVE_FORMAT_OPTIONS: readonly ArchiveFormatOption[] = [
  {
    id: 'zip',
    label: 'ZIP (Deflate)',
    ext: '.zip',
    description: 'Balanced speed & universal Windows support',
    exeSavingsRatio: 0.18,
    docSavingsRatio: 0.42,
  },
  {
    id: '7z',
    label: '7-Zip (LZMA2)',
    ext: '.7z',
    description: 'Strongest compression ratio (pure Rust)',
    exeSavingsRatio: 0.24,
    docSavingsRatio: 0.52,
  },
  {
    id: 'tar.gz',
    label: 'Tar + Gzip (.tar.gz)',
    ext: '.tar.gz',
    description: 'Cross-platform compressed tarball',
    exeSavingsRatio: 0.19,
    docSavingsRatio: 0.44,
  },
  {
    id: 'zip-store',
    label: 'ZIP (Stored / Fastest)',
    ext: '.zip',
    description: 'No compression — instant archiving',
    exeSavingsRatio: 0,
    docSavingsRatio: 0,
  },
] as const;

export function getArchiveFormatOption(format?: ArchiveFormat): ArchiveFormatOption {
  return ARCHIVE_FORMAT_OPTIONS.find((opt) => opt.id === format) ?? ARCHIVE_FORMAT_OPTIONS[0];
}
export type DryRunStatus = 'Move' | 'Rename' | 'Skip' | 'Overwrite' | 'Excluded' | 'Protected';
export type ConfidenceLevel = 'High' | 'Medium' | 'Low';
export type WatchModeBehavior = 'queue' | 'auto';

export interface AuthenticodeInfo {
  signed: boolean;
  signer: string | null;
  verified: boolean;
}

export interface PeMetadata {
  FileDescription: string;
  ProductName: string;
  CompanyName: string;
  FileVersion: string;
  signature?: AuthenticodeInfo | null;
}

export interface ScannedFile {
  id: string;
  name: string;
  ext: string;
  size: string;
  sizeBytes?: number;
  sha256?: string;
  currentPath: string;
  type: FileKind;
  snippet: string | null;
  peMetadata: PeMetadata | null;
  protectedReason?: string | null;
}

export interface SortingRule {
  id: string;
  kind: FileKind;
  category: string;
  keywords: string[];
  enabled: boolean;
}

export interface ClassificationResult {
  destination: string;
  reason: string;
  confidence: ConfidenceLevel;
}

export type AiClassificationMap = Record<string, ClassificationResult>;
export type ManualOverrideMap = Record<string, string>;

export interface DryRunItem extends ScannedFile {
  destination: string;
  finalName: string;
  reason: string;
  confidence: ConfidenceLevel;
  manualOverride: boolean;
  isDuplicate: boolean;
  duplicateOf: string | null;
  status: DryRunStatus;
  excluded: boolean;
}

export interface PreFlightSummary {
  totalFiles: number;
  queuedFiles: number;
  queuedBytes: number;
  conflictCount: number;
  duplicateCount: number;
  protectedCount: number;
  excludedCount: number;
  estimatedZipSavingsBytes: number;
}

export interface ExecuteBatchOptions {
  zipSubfolders: boolean;
  zipIndividualExe: boolean;
  baseDir: string;
  archiveFormat?: ArchiveFormat;
}

export interface BatchOperation {
  fileId: string;
  originalName: string;
  sourcePath: string;
  destinationFolder: string;
  destinationPath: string;
  action: string;
  zipped: boolean;
  sha256?: string;
}

export interface BatchLog {
  batchId: string;
  timestamp: string;
  totalMoved: number;
  zipSubfolders: boolean;
  zipIndividualExe: boolean;
  archiveFormat?: ArchiveFormat;
  operations: BatchOperation[];
}

export interface UndoBatchResult {
  undoneBatchId: string;
  revertedCount: number;
  timestamp: string;
}

export interface UnzipRecursiveResult {
  folderPath: string;
  archivesProcessed: number;
  restoredFiles: number;
  archivesRemoved: number;
  maxDepthReached: number;
  errors: string[];
}

const PROJECT_BUNDLE_MARKERS = new Set([
  '.git',
  'package.json',
  'cargo.toml',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'cmakelists.txt',
  'makefile',
]);

const PORTABLE_SUPPORT_EXTS = new Set([
  '.dll',
  '.sys',
  '.so',
  '.dylib',
  '.ini',
  '.cfg',
  '.conf',
  '.json',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.dat',
  '.bin',
  '.img',
  '.iso',
  '.efi',
  '.pak',
  '.lib',
]);

/**
 * Detects subfolders that are self-contained portable apps (like Ventoy) or
 * project/repository directories whose contents must not be split apart.
 */
function computeProtectedBundleFolders(files: File[]): Map<string, string> {
  const folderFiles = new Map<string, { names: string[]; exts: string[]; hasSubdir: boolean }>();

  for (const f of files) {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    const parts = rel.split('/').filter(Boolean);
    if (parts.length <= 2) continue; // root-level file, not inside a subfolder

    // Mark every ancestor subfolder beneath the uploaded root.
    for (let i = 1; i < parts.length - 1; i++) {
      const folderKey = parts.slice(1, i + 1).join('/');
      let info = folderFiles.get(folderKey);
      if (!info) {
        info = { names: [], exts: [], hasSubdir: false };
        folderFiles.set(folderKey, info);
      }
      if (i < parts.length - 2) {
        info.hasSubdir = true;
      } else {
        const lower = f.name.toLowerCase();
        const ext = lower.includes('.') ? '.' + lower.split('.').pop()! : '';
        info.names.push(lower);
        info.exts.push(ext);
      }
    }
  }

  const reasons = new Map<string, string>();
  for (const [folderKey, info] of folderFiles.entries()) {
    const isProject = info.names.some(
      (n) => PROJECT_BUNDLE_MARKERS.has(n) || n.endsWith('.sln') || n.endsWith('.csproj'),
    );
    if (isProject) {
      reasons.set(folderKey, 'Kept together (project/repository folder)');
      continue;
    }
    const hasExe = info.exts.some((e) => e === '.exe' || e === '.msi');
    const hasSupport = info.exts.some((e) => PORTABLE_SUPPORT_EXTS.has(e));
    if (hasExe && (hasSupport || info.hasSubdir)) {
      reasons.set(folderKey, 'Kept together (portable app / multi-file bundle)');
    }
  }

  return reasons;
}

export function isArchiveFilename(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return (
    lower.endsWith('.zip') ||
    lower.endsWith('.7z') ||
    lower.endsWith('.tar.gz') ||
    lower.endsWith('.tgz')
  );
}

export interface SortedTreeItem {
  name: string;
  zipped: boolean;
  batchId: string;
  sha256?: string;
}

export interface OllamaConfig {
  endpoint: string;
  model: string;
}

export interface AppSettings {
  geminiApiKey: string;
  geminiModel: string;
  enableGoogleSearch: boolean;
  archiveFormat: ArchiveFormat;
  includeSubfolders: boolean;
  subfolderMode: SubfolderMode;
}

export interface GeminiClassifyOptions {
  apiKey?: string;
  model?: string;
  useGoogleSearch?: boolean;
}

export interface ServerConfigStatus {
  geminiConfigured: boolean;
  defaultModel: string;
}

export interface RawAiClassificationItem {
  fileId?: unknown;
  destination?: unknown;
  reason?: unknown;
  confidence?: unknown;
}

interface TauriInternals {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export const STORAGE_KEYS = {
  rules: 'sortforge_rules_v1',
  moveLogs: 'sortforge_move_logs_v1',
  sortedTree: 'sortforge_sorted_tree_v1',
  recentFolders: 'sortforge_recent_folders_v1',
  ollamaConfig: 'sortforge_ollama_config_v1',
  settings: 'sortforge_settings_v1',
} as const;

export const DEFAULT_APP_SETTINGS: AppSettings = {
  geminiApiKey: '',
  geminiModel: 'gemini-helium',
  enableGoogleSearch: true,
  archiveFormat: 'zip',
  includeSubfolders: true,
  subfolderMode: 'keep-together',
};

export const COMMON_WINDOWS_FOLDERS = [
  { label: 'Downloads', path: 'C:\\Users\\Alex\\Downloads' },
  { label: 'Desktop', path: 'C:\\Users\\Alex\\Desktop' },
  { label: 'Documents', path: 'C:\\Users\\Alex\\Documents' },
] as const;

export const DEFAULT_OLLAMA_CONFIG: OllamaConfig = {
  endpoint: 'http://localhost:11434',
  model: 'llama3.2',
};

export const DEFAULT_RULES: SortingRule[] = [
  // Document Rules
  {
    id: 'r-fin',
    kind: 'document',
    category: 'Finance',
    keywords: ['tax', '1040', 'invoice', 'budget', 'rent', 'ach', 'receipt'],
    enabled: true,
  },
  {
    id: 'r-work',
    kind: 'document',
    category: 'Work',
    keywords: ['roadmap', 'okr', 'sprint', 'consulting', 'meeting', 'proposal'],
    enabled: true,
  },
  {
    id: 'r-per',
    kind: 'document',
    category: 'Personal',
    keywords: ['medical', 'insurance', 'health', 'copay', 'passport', 'lease'],
    enabled: true,
  },
  {
    id: 'r-ref',
    kind: 'document',
    category: 'Reference',
    keywords: ['cheatsheet', 'tokio', 'rust', 'guide', 'manual', 'docs'],
    enabled: true,
  },
  {
    id: 'r-legal',
    kind: 'document',
    category: 'Legal',
    keywords: ['contract', 'nda', 'agreement', 'terms', 'policy', 'license', 'deed'],
    enabled: true,
  },
  {
    id: 'r-sheet',
    kind: 'document',
    category: 'Spreadsheets',
    keywords: ['.xlsx', '.xls', '.csv', '.ods', 'spreadsheet', 'workbook'],
    enabled: true,
  },
  {
    id: 'r-slides',
    kind: 'document',
    category: 'Presentations',
    keywords: ['.pptx', '.ppt', '.key', '.odp', 'slides', 'deck', 'presentation'],
    enabled: true,
  },
  {
    id: 'r-edu',
    kind: 'document',
    category: 'Education',
    keywords: ['syllabus', 'lecture', 'homework', 'essay', 'thesis', 'exam', 'transcript'],
    enabled: true,
  },
  // Media & Creative Rules
  {
    id: 'r-img',
    kind: 'document',
    category: 'Images',
    keywords: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.heic', '.raw', 'screenshot'],
    enabled: true,
  },
  {
    id: 'r-vid',
    kind: 'document',
    category: 'Videos',
    keywords: ['.mp4', '.mkv', '.mov', '.avi', '.webm', 'recording'],
    enabled: true,
  },
  {
    id: 'r-aud',
    kind: 'document',
    category: 'Audio',
    keywords: ['.mp3', '.wav', '.flac', '.m4a', '.ogg', '.aac', 'podcast'],
    enabled: true,
  },
  // Archives & Developer Files
  {
    id: 'r-arch',
    kind: 'document',
    category: 'Archives',
    keywords: ['.zip', '.7z', '.rar', '.tar', '.gz', '.iso', 'backup'],
    enabled: true,
  },
  {
    id: 'r-code',
    kind: 'document',
    category: 'Code',
    keywords: ['.ts', '.tsx', '.js', '.py', '.rs', '.go', '.java', '.sql', '.json', '.yaml', '.toml'],
    enabled: true,
  },
  // Executable Rules
  {
    id: 'r-sec',
    kind: 'executable',
    category: 'Security',
    keywords: ['malwarebytes', 'bitwarden', 'password', 'antivirus', 'defender', '1password'],
    enabled: true,
  },
  {
    id: 'r-priv',
    kind: 'executable',
    category: 'Privacy',
    keywords: ['wireguard', 'vpn', 'tor', 'proton', 'mullvad', 'privacy'],
    enabled: true,
  },
  {
    id: 'r-game',
    kind: 'executable',
    category: 'Games',
    keywords: ['steam', 'valve', 'epic', 'gog', 'battle.net', 'game'],
    enabled: true,
  },
  {
    id: 'r-prod',
    kind: 'executable',
    category: 'Productivity',
    keywords: ['notion', 'obsidian', 'slack', 'zoom', 'office', 'vscode'],
    enabled: true,
  },
  {
    id: 'r-util',
    kind: 'executable',
    category: 'Utilities',
    keywords: ['7-zip', '7z', 'winrar', 'rufus', 'powertoys', 'driver'],
    enabled: true,
  },
  {
    id: 'r-dev',
    kind: 'executable',
    category: 'DevTools',
    keywords: ['git', 'docker', 'node', 'python', 'rustup', 'postman', 'terminal', 'cursor', 'jetbrains'],
    enabled: true,
  },
  {
    id: 'r-browser',
    kind: 'executable',
    category: 'Browsers',
    keywords: ['chrome', 'firefox', 'brave', 'edge', 'opera', 'vivaldi', 'browser'],
    enabled: true,
  },
];

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.json',
  '.log',
  '.xml',
  '.yaml',
  '.yml',
  '.ini',
  '.cfg',
  '.ts',
  '.tsx',
  '.js',
  '.py',
  '.rs',
  '.html',
  '.css',
]);

const PARTIAL_DOWNLOAD_EXTS = new Set(['.crdownload', '.part', '.tmp', '.opdownload', '.download']);
const SYSTEM_PROTECTED_NAMES = new Set(['desktop.ini', 'thumbs.db', '.ds_store', 'ntuser.dat']);

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.__TAURI_INTERNALS__?.invoke === 'function'
  );
}

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime() || !window.__TAURI_INTERNALS__) {
    throw new Error(`Tauri runtime unavailable for command "${cmd}".`);
  }
  return window.__TAURI_INTERNALS__.invoke<T>(cmd, args);
}

/**
 * Parses human-readable size strings ("18.2 MB", "842 KB") into bytes.
 */
export function parseSizeToBytes(sizeLabel: string): number {
  const match = sizeLabel.trim().match(/^([\d.]+)\s*(B|KB|MB|GB)$/i);
  if (!match) return 0;
  const val = parseFloat(match[1]);
  const unit = match[2].toUpperCase();
  if (unit === 'GB') return Math.round(val * 1024 * 1024 * 1024);
  if (unit === 'MB') return Math.round(val * 1024 * 1024);
  if (unit === 'KB') return Math.round(val * 1024);
  return Math.round(val);
}

/**
 * Formats byte count into compact KB / MB / GB string.
 */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 KB';
  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;
  if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GB`;
  if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / kb))} KB`;
}

/**
 * Detects partial downloads, Windows shortcuts, hidden dotfiles, or system files
 * that should be protected from accidental sorting.
 */
export function detectProtectedReason(fileName: string): string | null {
  const lower = fileName.trim().toLowerCase();
  if (!lower) return 'Invalid filename';

  if (SYSTEM_PROTECTED_NAMES.has(lower)) {
    return 'Protected Windows system file';
  }
  if (lower.startsWith('.')) {
    return 'Hidden dotfile';
  }
  if (lower.endsWith('.lnk')) {
    return 'Windows shortcut (.lnk)';
  }
  for (const ext of PARTIAL_DOWNLOAD_EXTS) {
    if (lower.endsWith(ext)) {
      return `Active/partial download (${ext})`;
    }
  }
  return null;
}

/**
 * Computes a real SHA-256 hex digest in browsers / Node WebCrypto.
 */
async function computeBrowserSha256(file: File): Promise<string | undefined> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
    // Cap hashing to 50MB in browser preview so large local binaries stay instant
    const slice = file.size > 50 * 1024 * 1024 ? file.slice(0, 50 * 1024 * 1024) : file;
    const buffer = await slice.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

/**
 * Normalizes AI confidence level to High | Medium | Low.
 */
function normalizeConfidence(raw: unknown): ConfidenceLevel {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'high') return 'High';
    if (lower === 'low') return 'Low';
    if (lower === 'medium') return 'Medium';
  }
  return 'Medium';
}

/**
 * Validates and normalizes AI classification items (Gemini or Ollama) so
 * destinations always follow `<Documents|Executables>/<Subcategory>` without
 * path traversal.
 */
export function normalizeAiClassifications(
  rawItems: RawAiClassificationItem[],
  files: ScannedFile[],
  providerLabel: 'Gemini AI' | 'Ollama' = 'Gemini AI',
): AiClassificationMap {
  const fileMap = new Map(files.map((f) => [f.id, f]));
  const result: AiClassificationMap = {};

  for (const entry of rawItems) {
    if (typeof entry.fileId !== 'string' || !fileMap.has(entry.fileId)) {
      continue;
    }
    const file = fileMap.get(entry.fileId)!;
    const expectedPrefix = file.type === 'executable' ? 'Executables' : 'Documents';
    const rawDest = typeof entry.destination === 'string' ? entry.destination.trim() : '';

    const parts = rawDest
      .replace(/\\/g, '/')
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s && s !== '.' && s !== '..');

    let category = parts.length > 1 ? parts[parts.length - 1] : parts[0] || '';
    category = category.replace(/[^a-zA-Z0-9 _-]/g, '').trim();
    if (!category || category.toLowerCase() === expectedPrefix.toLowerCase()) {
      category = file.type === 'executable' ? 'Utilities' : 'Reference';
    }

    const rawReason =
      typeof entry.reason === 'string' && entry.reason.trim().length > 0
        ? entry.reason.trim()
        : `Classified into ${category}`;

    const lowerPrefix = providerLabel.toLowerCase().split(' ')[0];
    const reason = rawReason.toLowerCase().startsWith(lowerPrefix)
      ? rawReason
      : `${providerLabel}: ${rawReason}`;

    result[file.id] = {
      destination: `${expectedPrefix}/${category}`,
      reason,
      confidence: normalizeConfidence(entry.confidence),
    };
  }

  return result;
}

/** Backwards-compatible alias for Gemini classification normalization. */
export function normalizeGeminiClassifications(
  rawItems: RawAiClassificationItem[],
  files: ScannedFile[],
): AiClassificationMap {
  return normalizeAiClassifications(rawItems, files, 'Gemini AI');
}

/**
 * Computes pre-flight summary stats for the Dry-Run Preview bar.
 */
export function computePreFlightSummary(
  plan: DryRunItem[],
  options: { zipSubfolders: boolean; zipIndividualExe: boolean; archiveFormat?: ArchiveFormat },
): PreFlightSummary {
  let queuedFiles = 0;
  let queuedBytes = 0;
  let conflictCount = 0;
  let duplicateCount = 0;
  let protectedCount = 0;
  let excludedCount = 0;
  let estimatedZipSavingsBytes = 0;

  for (const item of plan) {
    const bytes = item.sizeBytes ?? parseSizeToBytes(item.size);
    if (item.isDuplicate) duplicateCount += 1;
    if (item.status === 'Protected') {
      protectedCount += 1;
      continue;
    }
    if (item.excluded) {
      excludedCount += 1;
      continue;
    }
    if (item.status === 'Rename' || item.status === 'Skip' || item.status === 'Overwrite') {
      conflictCount += 1;
    }
    if (item.status !== 'Skip') {
      queuedFiles += 1;
      queuedBytes += bytes;

      // Realistic compression savings estimates scaled by chosen archive format
      const fmt = getArchiveFormatOption(options.archiveFormat);
      if (options.zipSubfolders) {
        const ratio = item.type === 'executable' ? fmt.exeSavingsRatio : fmt.docSavingsRatio;
        estimatedZipSavingsBytes += Math.round(bytes * ratio);
      } else if (options.zipIndividualExe && item.type === 'executable') {
        estimatedZipSavingsBytes += Math.round(bytes * fmt.exeSavingsRatio);
      }
    }
  }

  return {
    totalFiles: plan.length,
    queuedFiles,
    queuedBytes,
    conflictCount,
    duplicateCount,
    protectedCount,
    excludedCount,
    estimatedZipSavingsBytes,
  };
}

/**
 * Validates and parses an imported SortingRule[] JSON string.
 */
export function importRulesJson(jsonText: string): SortingRule[] {
  const parsed: unknown = JSON.parse(jsonText);
  if (!Array.isArray(parsed)) {
    throw new Error('Rules JSON must be an array of sorting rules.');
  }

  const validRules: SortingRule[] = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const raw = parsed[i] as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') continue;
    const category = typeof raw.category === 'string' ? raw.category.trim() : '';
    const kind: FileKind = raw.kind === 'executable' ? 'executable' : 'document';
    const keywords = Array.isArray(raw.keywords)
      ? raw.keywords.map((k) => String(k).trim()).filter(Boolean)
      : [];
    if (!category || keywords.length === 0) continue;

    validRules.push({
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `r-import-${Date.now()}-${i}`,
      kind,
      category,
      keywords,
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    });
  }

  if (validRules.length === 0) {
    throw new Error('No valid rules found in imported JSON.');
  }
  return validRules;
}

export function exportRulesJson(rules: SortingRule[]): string {
  return JSON.stringify(rules, null, 2);
}

/** Safe localStorage helpers for browser persistence. */
function readLocalStorage<T>(key: string, fallback: T): T {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocalStorage(key: string, value: unknown): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

const SIMULATED_WATCH_INCOMING: Omit<ScannedFile, 'id'>[] = [
  {
    name: 'Q1_Contractor_NDA_Agreement.pdf',
    ext: '.pdf',
    size: '318 KB',
    sizeBytes: 318 * 1024,
    sha256: 'c4e91f882a0b4e7d2c19b5f0a112233445566778899aabbccddeeff001122334',
    currentPath: 'C:\\Users\\Alex\\Downloads',
    type: 'document',
    snippet: 'Mutual Non-Disclosure Agreement and consulting deliverables contract for Q1 engineering engagement.',
    peMetadata: null,
    protectedReason: null,
  },
  {
    name: 'Obsidian-1.7.7.exe',
    ext: '.exe',
    size: '78.4 MB',
    sizeBytes: Math.round(78.4 * 1024 * 1024),
    sha256: 'b17a9c408e2d1f3a9e8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f',
    currentPath: 'C:\\Users\\Alex\\Downloads',
    type: 'executable',
    snippet: null,
    peMetadata: {
      FileDescription: 'Obsidian Knowledge Base Setup',
      ProductName: 'Obsidian',
      CompanyName: 'Dynalist Inc.',
      FileVersion: '1.7.7',
      signature: { signed: true, signer: 'Dynalist Inc.', verified: true },
    },
    protectedReason: null,
  },
  {
    name: 'Rufus-4.6-Portable.exe',
    ext: '.exe',
    size: '1.5 MB',
    sizeBytes: Math.round(1.5 * 1024 * 1024),
    sha256: 'd88e2b114c5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b',
    currentPath: 'C:\\Users\\Alex\\Downloads',
    type: 'executable',
    snippet: null,
    peMetadata: {
      FileDescription: 'Rufus Bootable USB Drive Utility',
      ProductName: 'Rufus',
      CompanyName: 'Akeo Consulting',
      FileVersion: '4.6.2208',
      signature: { signed: true, signer: 'Akeo Consulting', verified: true },
    },
    protectedReason: null,
  },
];

let simulatedWatchCursor = 0;

export const fileEngine = {
  /**
   * Picks a native folder using Tauri v2 dialog plugin when on desktop; returns
   * null in browser preview so the UI falls back to the HTML directory input.
   */
  async pickNativeFolder(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invokeTauri<string | null>('pick_folder');
  },

  /**
   * Lists common Windows folders (`Downloads`, `Desktop`, `Documents`) from
   * Tauri on desktop, or returns default presets in browser preview.
   */
  async listCommonWindowsFolders(): Promise<{ label: string; path: string }[]> {
    if (isTauriRuntime()) {
      try {
        return await invokeTauri<{ label: string; path: string }[]>(
          'list_common_windows_folders',
        );
      } catch {
        return [...COMMON_WINDOWS_FOLDERS];
      }
    }
    return [...COMMON_WINDOWS_FOLDERS];
  },

  /**
   * Scans a native Windows folder when running inside Tauri v2:
   * `invoke<ScannedFile[]>('scan_folder', { path })`
   */
  async openFolder(path: string): Promise<void> {
    if (!isTauriRuntime()) {
      throw new Error('Opening folders in Explorer requires the SortForge desktop app.');
    }
    await invokeTauri('open_folder', { path });
  },

  async scanFolder(path: string, includeSubfolders = false): Promise<ScannedFile[]> {
    if (isTauriRuntime()) {
      return invokeTauri<ScannedFile[]>(
        includeSubfolders ? 'scan_folder_recursive' : 'scan_folder',
        { path },
      );
    }
    return this.loadSampleWindowsFolder(path);
  },

  /**
   * Loads a realistic sample Windows folder with snippets, PE metadata,
   * Authenticode signatures, SHA-256 hashes (including 1 duplicate), and 1
   * protected partial download.
   */
  async loadSampleWindowsFolder(basePath = 'C:\\Users\\Alex\\Downloads'): Promise<ScannedFile[]> {
    return [
      {
        id: 'f-01',
        name: 'Q4_2026_Tax_Return_Draft.pdf',
        ext: '.pdf',
        size: '1.4 MB',
        sizeBytes: Math.round(1.4 * 1024 * 1024),
        sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b801',
        currentPath: basePath,
        type: 'document',
        snippet:
          'Form 1040 U.S. Individual Income Tax Return — Total taxable income, W-2 wages, and quarterly estimated payments.',
        peMetadata: null,
        protectedReason: null,
      },
      {
        id: 'f-02',
        name: 'WireGuard-Setup-0.5.3.exe',
        ext: '.exe',
        size: '18.2 MB',
        sizeBytes: Math.round(18.2 * 1024 * 1024),
        sha256: '4a7f9c1284e1b092c8a3d5f7e9012b34c5d6e7f8091a2b3c4d5e6f7a8b9c0d02',
        currentPath: basePath,
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: 'WireGuard VPN Installer',
          ProductName: 'WireGuard',
          CompanyName: 'WireGuard LLC',
          FileVersion: '0.5.3.0',
          signature: { signed: true, signer: 'WireGuard Development LLC', verified: true },
        },
        protectedReason: null,
      },
      {
        id: 'f-03',
        name: 'Product_Roadmap_2027.docx',
        ext: '.docx',
        size: '842 KB',
        sizeBytes: 842 * 1024,
        sha256: '9c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c03',
        currentPath: basePath,
        type: 'document',
        snippet:
          'Q1-Q4 Engineering OKRs, sprint velocity targets, enterprise SSO rollout, and stakeholder review milestones.',
        peMetadata: null,
        protectedReason: null,
      },
      {
        id: 'f-04',
        name: 'Bitwarden-Installer-2026.11.exe',
        ext: '.exe',
        size: '94.6 MB',
        sizeBytes: Math.round(94.6 * 1024 * 1024),
        sha256: '1f2e3d4c5b6a798807162534435261708998a7b6c5d4e3f2a1b0c9d8e7f6a504',
        currentPath: basePath,
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: 'Bitwarden Password Manager Setup',
          ProductName: 'Bitwarden',
          CompanyName: 'Bitwarden Inc.',
          FileVersion: '2026.11.1',
          signature: { signed: true, signer: 'Bitwarden Inc.', verified: true },
        },
        protectedReason: null,
      },
      {
        id: 'f-05',
        name: 'Home_Budget_Spreadsheet_Notes.txt',
        ext: '.txt',
        size: '12 KB',
        sizeBytes: 12 * 1024,
        sha256: '5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a05',
        currentPath: basePath,
        type: 'document',
        snippet:
          'Monthly rent, utilities, grocery receipts, and high-yield savings transfer schedule.',
        peMetadata: null,
        protectedReason: null,
      },
      {
        id: 'f-06',
        name: 'SteamSetup.exe',
        ext: '.exe',
        size: '2.3 MB',
        sizeBytes: Math.round(2.3 * 1024 * 1024),
        sha256: '6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b06',
        currentPath: basePath,
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: 'Steam Client Bootstrapper',
          ProductName: 'Steam',
          CompanyName: 'Valve Corporation',
          FileVersion: '2.10.91.91',
          signature: { signed: true, signer: 'Valve Corp.', verified: true },
        },
        protectedReason: null,
      },
      {
        id: 'f-07',
        name: 'Rust_Async_Patterns_CheatSheet.md',
        ext: '.md',
        size: '28 KB',
        sizeBytes: 28 * 1024,
        sha256: '7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c07',
        currentPath: basePath,
        type: 'document',
        snippet:
          '# Tokio Runtime Reference — spawn, select!, channels, and Pin/Unpin lifetime notes.',
        peMetadata: null,
        protectedReason: null,
      },
      {
        id: 'f-08',
        name: '7z2408-x64.exe',
        ext: '.exe',
        size: '1.6 MB',
        sizeBytes: Math.round(1.6 * 1024 * 1024),
        sha256: '8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d08',
        currentPath: basePath,
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: '7-Zip Installer',
          ProductName: '7-Zip',
          CompanyName: 'Igor Pavlov',
          FileVersion: '24.08',
          signature: { signed: false, signer: null, verified: false },
        },
        protectedReason: null,
      },
      {
        id: 'f-09',
        name: 'Medical_Insurance_Card_Scan.pdf',
        ext: '.pdf',
        size: '410 KB',
        sizeBytes: 410 * 1024,
        sha256: '9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e09',
        currentPath: basePath,
        type: 'document',
        snippet:
          'Member ID, copay schedule, primary care physician contact, and family health plan summary.',
        peMetadata: null,
        protectedReason: null,
      },
      {
        id: 'f-10',
        name: 'Notion_Setup_3.14.0.exe',
        ext: '.exe',
        size: '112.4 MB',
        sizeBytes: Math.round(112.4 * 1024 * 1024),
        sha256: '0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f10',
        currentPath: basePath,
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: 'Notion Desktop App Installer',
          ProductName: 'Notion',
          CompanyName: 'Notion Labs, Inc.',
          FileVersion: '3.14.0',
          signature: { signed: true, signer: 'Notion Labs, Incorporated', verified: true },
        },
        protectedReason: null,
      },
      {
        id: 'f-11',
        name: 'Invoice_8842_Acme_Corp.pdf',
        ext: '.pdf',
        size: '215 KB',
        sizeBytes: 215 * 1024,
        sha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff11',
        currentPath: basePath,
        type: 'document',
        snippet:
          'Net-30 Invoice for consulting services rendered. Total due: $4,250.00. ACH routing details attached.',
        peMetadata: null,
        protectedReason: null,
      },
      {
        id: 'f-12',
        name: 'Malwarebytes-Setup-5.2.exe',
        ext: '.exe',
        size: '4.1 MB',
        sizeBytes: Math.round(4.1 * 1024 * 1024),
        sha256: '2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b12',
        currentPath: basePath,
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: 'Malwarebytes Anti-Malware Installer',
          ProductName: 'Malwarebytes',
          CompanyName: 'Malwarebytes Inc.',
          FileVersion: '5.2.1.148',
          signature: { signed: true, signer: 'Malwarebytes Inc.', verified: true },
        },
        protectedReason: null,
      },
      {
        id: 'f-13',
        name: 'Invoice_8842_Acme_Corp (1).pdf',
        ext: '.pdf',
        size: '215 KB',
        sizeBytes: 215 * 1024,
        sha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff11',
        currentPath: basePath,
        type: 'document',
        snippet:
          'Net-30 Invoice for consulting services rendered. Total due: $4,250.00. ACH routing details attached.',
        peMetadata: null,
        protectedReason: null,
      },
      {
        id: 'f-14',
        name: 'Ubuntu-24.04-Desktop.iso.crdownload',
        ext: '.crdownload',
        size: '614.0 MB',
        sizeBytes: Math.round(614 * 1024 * 1024),
        sha256: 'ff112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
        currentPath: basePath,
        type: 'document',
        snippet: 'Active browser partial download — automatically protected from sorting.',
        peMetadata: null,
        protectedReason: detectProtectedReason('Ubuntu-24.04-Desktop.iso.crdownload'),
      },
    ];
  },

  /**
   * Simulates scanning a user-selected directory via browser file input,
   * extracting real UTF-8 snippets, SHA-256 hashes, and protected-file flags.
   */
  async scanBrowserFileList(
    fileList: FileList | File[] | null,
    basePath = 'C:\\Users\\Alex\\SelectedFolder',
    includeSubfolders = true,
  ): Promise<ScannedFile[]> {
    const rawArr = Array.from(fileList || []).filter((f) => {
      if (includeSubfolders) return true;
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || '';
      return rel.split('/').filter(Boolean).length <= 2;
    });
    const bundleReasons = includeSubfolders
      ? computeProtectedBundleFolders(rawArr)
      : new Map<string, string>();
    const arr = rawArr.slice(0, 120);
    return Promise.all(
      arr.map(async (f, idx): Promise<ScannedFile> => {
        const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || '';
        const parts = rel.split('/').filter(Boolean);
        // Preserve nested subfolder path relative to the uploaded root folder.
        const subParts = parts.length > 2 ? parts.slice(1, -1) : [];
        const fileParentPath =
          subParts.length > 0 ? `${basePath}\\${subParts.join('\\')}` : basePath;
        const ext = f.name.includes('.')
          ? '.' + f.name.split('.').pop()!.toLowerCase()
          : '';
        const isExe = ext === '.exe' || ext === '.msi';
        let protectedReason = detectProtectedReason(f.name);
        if (!protectedReason && subParts.length > 0) {
          for (let i = 1; i <= subParts.length; i++) {
            const ancestorKey = subParts.slice(0, i).join('/');
            const reason = bundleReasons.get(ancestorKey);
            if (reason) {
              protectedReason = reason;
              break;
            }
          }
        }
        const sha256 = await computeBrowserSha256(f);

        let snippet: string | null = null;
        if (!isExe) {
          if (TEXT_EXTENSIONS.has(ext) && typeof f.slice === 'function') {
            try {
              const text = (await f.slice(0, 600).text()).replace(/\s+/g, ' ').trim();
              snippet =
                text.slice(0, 220) ||
                `Local text file detected (${ext}). Ready for content analysis.`;
            } catch {
              snippet = `Local file detected (${ext || 'unknown'}). Ready for content analysis.`;
            }
          } else {
            snippet = `Local file detected (${ext || 'unknown'}). Ready for content analysis.`;
          }
        }

        const baseName = f.name.replace(/\.[^/.]+$/, '');
        return {
          id: `u-${idx}-${f.name}`,
          name: f.name,
          ext,
          size: formatBytes(f.size),
          sizeBytes: f.size,
          sha256,
          currentPath: fileParentPath,
          type: isExe ? 'executable' : 'document',
          snippet,
          peMetadata: isExe
            ? {
                FileDescription: `${baseName} Installer`,
                ProductName: baseName,
                CompanyName: 'Unknown Publisher (Browser Scan)',
                FileVersion: '1.0.0',
                signature: { signed: false, signer: null, verified: false },
              }
            : null,
          protectedReason,
        };
      }),
    );
  },

  /**
   * Generates a realistic incoming file for Watch Folder browser simulation.
   */
  createSimulatedIncomingFile(basePath: string): ScannedFile {
    const template = SIMULATED_WATCH_INCOMING[simulatedWatchCursor % SIMULATED_WATCH_INCOMING.length];
    simulatedWatchCursor += 1;
    return {
      ...template,
      id: `watch-${Date.now()}-${simulatedWatchCursor}`,
      currentPath: basePath,
    };
  },

  /**
   * Starts or stops the native Rust `notify` folder watcher when in Tauri v2.
   */
  async startWatchFolder(path: string): Promise<void> {
    if (isTauriRuntime()) {
      await invokeTauri('start_watch_folder', { path });
    }
  },

  async stopWatchFolder(): Promise<void> {
    if (isTauriRuntime()) {
      await invokeTauri('stop_watch_folder');
    }
  },

  /**
   * Calls the server-side Gemini API (`/api/classify`) to classify all files
   * based on filename, text snippet, and Windows PE metadata, returning
   * destination, concise reason, and confidence level.
   */
  async classifyFilesWithGemini(
    files: ScannedFile[],
    rules: SortingRule[],
    signal?: AbortSignal,
    options?: GeminiClassifyOptions,
  ): Promise<AiClassificationMap> {
    if (files.length === 0) return {};

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const apiKey = options?.apiKey?.trim();
    if (apiKey) {
      headers['x-gemini-api-key'] = apiKey;
    }

    const response = await fetch('/api/classify', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: options?.model?.trim() || DEFAULT_APP_SETTINGS.geminiModel,
        useGoogleSearch: options?.useGoogleSearch ?? DEFAULT_APP_SETTINGS.enableGoogleSearch,
        files: files.map((f) => ({
          id: f.id,
          name: f.name,
          ext: f.ext,
          type: f.type,
          snippet: f.snippet,
          peMetadata: f.peMetadata,
        })),
        rules: rules
          .filter((r) => r.enabled)
          .map((r) => ({
            kind: r.kind,
            category: r.category,
            keywords: r.keywords,
          })),
      }),
      signal,
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const errorMessage =
        typeof payload?.error === 'string' && payload.error.trim().length > 0
          ? payload.error
          : `Gemini classification failed (HTTP ${response.status}).`;
      throw new Error(errorMessage);
    }

    const rawItems: RawAiClassificationItem[] = Array.isArray(payload?.classifications)
      ? payload.classifications
      : [];
    return normalizeAiClassifications(rawItems, files, 'Gemini AI');
  },

  /**
   * Calls a real local Ollama server (`<endpoint>/api/chat` with JSON format)
   * to classify files completely offline.
   */
  async classifyFilesWithOllama(
    files: ScannedFile[],
    rules: SortingRule[],
    config: OllamaConfig = DEFAULT_OLLAMA_CONFIG,
    signal?: AbortSignal,
  ): Promise<AiClassificationMap> {
    if (files.length === 0) return {};

    const baseUrl = config.endpoint.trim().replace(/\/+$/, '') || DEFAULT_OLLAMA_CONFIG.endpoint;
    const model = config.model.trim() || DEFAULT_OLLAMA_CONFIG.model;

    const docCategories = rules
      .filter((r) => r.enabled && r.kind === 'document')
      .map((r) => `${r.category} (${r.keywords.join(', ')})`);
    const exeCategories = rules
      .filter((r) => r.enabled && r.kind === 'executable')
      .map((r) => `${r.category} (${r.keywords.join(', ')})`);

    const systemPrompt = [
      'You are SortForge, an offline Windows file classifier. Return JSON only: {"classifications":[{"fileId":"...","destination":"Documents/<Category>|Executables/<Category>","reason":"4-8 words citing signal","confidence":"High|Medium|Low"}]}.',
      '- Reuse enabled categories first; invent a 1-word category only if none fit.',
      '- Match document -> "Documents/..." and executable -> "Executables/...".',
      '- Confidence: High (snippet/PE confirmed), Medium (filename/ext), Low (ambiguous). Include every fileId.',
    ].join('\n');

    const userPrompt = JSON.stringify({
      enabledCategories: { Documents: docCategories, Executables: exeCategories },
      files: files.map((f) => ({
        id: f.id,
        name: f.name,
        type: f.type,
        snippet: f.snippet,
        peMetadata: f.peMetadata,
      })),
    });

    let response: Response;
    try {
      response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          format: 'json',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal,
      });
    } catch {
      throw new Error(
        `Could not reach local Ollama at ${baseUrl}. Start Ollama with OLLAMA_ORIGINS=* or switch to Rules/Gemini.`,
      );
    }

    if (!response.ok) {
      throw new Error(`Ollama returned HTTP ${response.status} for model "${model}".`);
    }

    const data = await response.json().catch(() => ({}));
    const content = data?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('Ollama returned an empty classification response.');
    }

    let parsed: { classifications?: RawAiClassificationItem[] };
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error('Ollama response was not valid JSON.');
    }

    const rawItems = Array.isArray(parsed?.classifications) ? parsed.classifications : [];
    return normalizeAiClassifications(rawItems, files, 'Ollama');
  },

  /**
   * Classifies a single file using local keyword rules, or applies a live
   * Gemini / Ollama classification result when available.
   */
  classifyFile(
    file: ScannedFile,
    rules: SortingRule[],
    aiMode: AiMode,
    aiOverrides?: AiClassificationMap,
  ): ClassificationResult {
    if ((aiMode === 'gemini' || aiMode === 'ollama') && aiOverrides?.[file.id]) {
      return aiOverrides[file.id];
    }

    const haystack = [
      file.name,
      file.snippet || '',
      file.peMetadata?.FileDescription || '',
      file.peMetadata?.ProductName || '',
      file.peMetadata?.CompanyName || '',
    ]
      .join(' ')
      .toLowerCase();

    const matchingRules = rules.filter((r) => r.enabled && r.kind === file.type);

    const fileExt = file.ext.toLowerCase();
    for (const rule of matchingRules) {
      const matchedKeywords = rule.keywords.filter((kw) => {
        const cleaned = kw.toLowerCase().trim();
        if (!cleaned) return false;
        // Entries starting with '.' match the exact file extension (avoiding .js matching .json).
        if (cleaned.startsWith('.')) {
          return fileExt === cleaned;
        }
        return haystack.includes(cleaned);
      });
      if (matchedKeywords.length > 0) {
        const prefix = file.type === 'executable' ? 'Executables' : 'Documents';
        const extMatched = matchedKeywords.some((k) => k.trim().startsWith('.'));
        const confidence: ConfidenceLevel =
          matchedKeywords.length >= 2 || extMatched || Boolean(file.peMetadata?.ProductName)
            ? 'High'
            : 'Medium';
        return {
          destination: `${prefix}/${rule.category}`,
          reason: extMatched
            ? `File extension match (${rule.category})`
            : `Keyword match (${rule.category})`,
          confidence,
        };
      }
    }

    // Fallback category
    return {
      destination: file.type === 'executable' ? 'Executables/Utilities' : 'Documents/Reference',
      reason: 'Default fallback rule',
      confidence: 'Low',
    };
  },

  /**
   * Builds the Dry-Run plan, detecting SHA-256 duplicates, protected files,
   * manual destination overrides, and filename conflicts.
   */
  buildDryRunPlan(
    files: ScannedFile[],
    rules: SortingRule[],
    aiMode: AiMode,
    conflictMode: ConflictMode,
    excludedIds: Set<string>,
    existingTreePaths: Set<string>,
    aiOverrides?: AiClassificationMap,
    manualOverrides?: ManualOverrideMap,
    existingTreeHashes?: Map<string, string>,
  ): DryRunItem[] {
    const seenTargets = new Set(existingTreePaths);
    const seenHashes = new Map<string, string>(existingTreeHashes ? existingTreeHashes : []);

    return files.map((file) => {
      const protectedReason = file.protectedReason ?? detectProtectedReason(file.name);
      const manualDest = manualOverrides?.[file.id];
      const baseClassification = this.classifyFile(file, rules, aiMode, aiOverrides);

      const destination = manualDest || baseClassification.destination;
      const reason = manualDest ? 'Manual category override' : baseClassification.reason;
      const confidence: ConfidenceLevel = manualDest ? 'High' : baseClassification.confidence;

      let isDuplicate = false;
      let duplicateOf: string | null = null;
      if (file.sha256) {
        const firstMatch = seenHashes.get(file.sha256);
        if (firstMatch) {
          isDuplicate = true;
          duplicateOf = firstMatch;
        } else {
          seenHashes.set(file.sha256, file.name);
        }
      }

      const targetFullPath = `${destination}/${file.name}`;
      const isExcluded = Boolean(protectedReason) || excludedIds.has(file.id);

      let status: DryRunStatus = 'Move';
      let finalName = file.name;

      if (protectedReason) {
        status = 'Protected';
      } else if (isExcluded) {
        status = 'Excluded';
      } else if (seenTargets.has(targetFullPath)) {
        if (conflictMode === 'Skip') {
          status = 'Skip';
        } else if (conflictMode === 'Rename') {
          status = 'Rename';
          const dotIdx = file.name.lastIndexOf('.');
          const base = dotIdx !== -1 ? file.name.slice(0, dotIdx) : file.name;
          const ext = dotIdx !== -1 ? file.name.slice(dotIdx) : '';
          finalName = `${base}_copy${ext}`;
        } else {
          status = 'Overwrite';
        }
      }

      if (!protectedReason && !isExcluded && status !== 'Skip') {
        seenTargets.add(`${destination}/${finalName}`);
      }

      return {
        ...file,
        protectedReason,
        destination,
        finalName,
        reason,
        confidence,
        manualOverride: Boolean(manualDest),
        isDuplicate,
        duplicateOf,
        status,
        excluded: isExcluded,
      };
    });
  },

  /**
   * Executes the sort batch, simulating file moves & zipping in browser mode
   * or invoking Tauri v2's `execute_sort_batch` Rust command on desktop.
   */
  executeBatch(plan: DryRunItem[], options: ExecuteBatchOptions): BatchLog {
    const { zipSubfolders, zipIndividualExe, baseDir } = options;
    const fmt = getArchiveFormatOption(options.archiveFormat);
    const batchId = `batch-${Date.now()}`;
    const timestamp = new Date().toISOString();
    const operations: BatchOperation[] = [];

    for (const item of plan) {
      if (item.excluded || item.status === 'Skip' || item.status === 'Protected') continue;

      const shouldZipFile = zipIndividualExe && item.type === 'executable';
      const outputFileName = shouldZipFile ? `${item.finalName}${fmt.ext}` : item.finalName;
      const destFolder = zipSubfolders ? `${item.destination}${fmt.ext}` : item.destination;

      operations.push({
        fileId: item.id,
        originalName: item.name,
        sourcePath: `${baseDir}\\${item.name}`,
        destinationFolder: destFolder,
        destinationPath: `${baseDir}\\${destFolder.replace(/\//g, '\\')}\\${outputFileName}`,
        action: item.status.toUpperCase(),
        zipped: shouldZipFile || zipSubfolders,
        sha256: item.sha256,
      });
    }

    return {
      batchId,
      timestamp,
      totalMoved: operations.length,
      zipSubfolders,
      zipIndividualExe,
      archiveFormat: fmt.id,
      operations,
    };
  },

  async executeBatchAsync(
    plan: DryRunItem[],
    options: ExecuteBatchOptions,
  ): Promise<BatchLog> {
    if (isTauriRuntime()) {
      return invokeTauri<BatchLog>('execute_sort_batch', { plan, options });
    }
    return this.executeBatch(plan, options);
  },

  undoBatch(lastBatch: BatchLog): UndoBatchResult {
    return {
      undoneBatchId: lastBatch.batchId,
      revertedCount: lastBatch.operations.length,
      timestamp: new Date().toISOString(),
    };
  },

  async undoNestedArchives(
    folderPath: string,
    removeArchives: boolean,
  ): Promise<UnzipRecursiveResult> {
    if (!isTauriRuntime()) {
      throw new Error('Recursive archive extraction requires the SortForge desktop app.');
    }
    return invokeTauri<UnzipRecursiveResult>('undo_nested_archives', {
      folderPath,
      removeArchives,
    });
  },

  async undoBatchAsync(
    lastBatch: BatchLog,
    baseDir?: string,
  ): Promise<UndoBatchResult> {
    if (isTauriRuntime()) {
      return invokeTauri<UndoBatchResult>('undo_batch', {
        batchLog: lastBatch,
        logFilePath: baseDir ? `${baseDir}\\sortforge_move_log.json` : null,
      });
    }
    return this.undoBatch(lastBatch);
  },

  // --- Persistence helpers (Tauri JSON files or browser localStorage) ---

  async loadPersistedRules(): Promise<SortingRule[]> {
    if (isTauriRuntime()) {
      try {
        const loaded = await invokeTauri<SortingRule[]>('load_rules');
        if (Array.isArray(loaded) && loaded.length > 0) return loaded;
      } catch {
        // Fallback to defaults
      }
    }
    return readLocalStorage<SortingRule[]>(STORAGE_KEYS.rules, DEFAULT_RULES);
  },

  async savePersistedRules(rules: SortingRule[]): Promise<void> {
    writeLocalStorage(STORAGE_KEYS.rules, rules);
    if (isTauriRuntime()) {
      try {
        await invokeTauri('save_rules', { rules });
      } catch {
        // Ignore if desktop storage unavailable
      }
    }
  },

  async loadMoveLogs(baseDir: string): Promise<BatchLog[]> {
    if (isTauriRuntime()) {
      try {
        return await invokeTauri<BatchLog[]>('load_move_logs', { baseDir });
      } catch {
        return [];
      }
    }
    return readLocalStorage<BatchLog[]>(STORAGE_KEYS.moveLogs, []);
  },

  saveMoveLogsLocal(logs: BatchLog[]): void {
    writeLocalStorage(STORAGE_KEYS.moveLogs, logs);
  },

  loadSortedTreeLocal(): Record<string, SortedTreeItem[]> {
    return readLocalStorage<Record<string, SortedTreeItem[]>>(STORAGE_KEYS.sortedTree, {});
  },

  saveSortedTreeLocal(tree: Record<string, SortedTreeItem[]>): void {
    writeLocalStorage(STORAGE_KEYS.sortedTree, tree);
  },

  loadRecentFolders(): string[] {
    return readLocalStorage<string[]>(STORAGE_KEYS.recentFolders, [
      'C:\\Users\\Alex\\Downloads',
    ]);
  },

  saveRecentFolders(folders: string[]): void {
    writeLocalStorage(STORAGE_KEYS.recentFolders, folders.slice(0, 8));
  },

  async fetchServerConfigStatus(): Promise<ServerConfigStatus | null> {
    try {
      const response = await fetch('/api/config/status');
      if (!response.ok) return null;
      const data = await response.json();
      return {
        geminiConfigured: Boolean(data?.geminiConfigured),
        defaultModel:
          typeof data?.defaultModel === 'string' && data.defaultModel.trim()
            ? data.defaultModel
            : DEFAULT_APP_SETTINGS.geminiModel,
      };
    } catch {
      return null;
    }
  },

  async testGeminiConnection(options?: {
    apiKey?: string;
    model?: string;
  }): Promise<{ ok: boolean; model?: string; error?: string }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const apiKey = options?.apiKey?.trim();
    if (apiKey) {
      headers['x-gemini-api-key'] = apiKey;
    }
    try {
      const response = await fetch('/api/config/test-gemini', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: options?.model?.trim() || DEFAULT_APP_SETTINGS.geminiModel,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          ok: false,
          error:
            typeof payload?.error === 'string'
              ? payload.error
              : `Connection test failed (HTTP ${response.status}).`,
        };
      }
      return { ok: true, model: payload?.model };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to reach the SortForge server.',
      };
    }
  },

  loadOllamaConfig(): OllamaConfig {
    return readLocalStorage<OllamaConfig>(STORAGE_KEYS.ollamaConfig, DEFAULT_OLLAMA_CONFIG);
  },

  saveOllamaConfig(config: OllamaConfig): void {
    writeLocalStorage(STORAGE_KEYS.ollamaConfig, config);
  },

  loadSettings(): AppSettings {
    const stored = readLocalStorage<Partial<AppSettings>>(STORAGE_KEYS.settings, {});
    const validFormat = ARCHIVE_FORMAT_OPTIONS.some((o) => o.id === stored.archiveFormat)
      ? (stored.archiveFormat as ArchiveFormat)
      : DEFAULT_APP_SETTINGS.archiveFormat;
    return {
      geminiApiKey: typeof stored.geminiApiKey === 'string' ? stored.geminiApiKey : '',
      geminiModel:
        typeof stored.geminiModel === 'string' && stored.geminiModel.trim()
          ? stored.geminiModel
          : DEFAULT_APP_SETTINGS.geminiModel,
      enableGoogleSearch:
        typeof stored.enableGoogleSearch === 'boolean'
          ? stored.enableGoogleSearch
          : DEFAULT_APP_SETTINGS.enableGoogleSearch,
      archiveFormat: validFormat,
      includeSubfolders:
        typeof stored.includeSubfolders === 'boolean'
          ? stored.includeSubfolders
          : DEFAULT_APP_SETTINGS.includeSubfolders,
      subfolderMode:
        stored.subfolderMode === 'keep-together' ||
        stored.subfolderMode === 'root-only' ||
        stored.subfolderMode === 'flatten'
          ? stored.subfolderMode
          : stored.includeSubfolders === false
            ? 'root-only'
            : DEFAULT_APP_SETTINGS.subfolderMode,
    };
  },

  saveSettings(settings: AppSettings): void {
    writeLocalStorage(STORAGE_KEYS.settings, settings);
  },

  clearRecentFolders(): void {
    writeLocalStorage(STORAGE_KEYS.recentFolders, []);
  },
};
