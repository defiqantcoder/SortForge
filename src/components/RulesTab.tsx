import React, { useMemo, useRef, useState } from 'react';
import {
  Plus,
  Trash2,
  Download,
  Upload,
  RotateCcw,
  Search,
  FileText,
  Image as ImageIcon,
  Code2,
  AppWindow,
} from 'lucide-react';
import {
  exportRulesJson,
  importRulesJson,
  type FileKind,
  type SortingRule,
} from '../services/fileEngine';

interface RulesTabProps {
  rules: SortingRule[];
  onAddRule: (kind: FileKind, category: string, keywords: string[]) => void;
  onToggleRule: (id: string) => void;
  onDeleteRule: (id: string) => void;
  onImportRules: (imported: SortingRule[]) => void;
  onResetDefaults: () => void;
  onNotify: (message: string, tone?: 'success' | 'warn') => void;
}

type SectionId = 'documents' | 'media' | 'dev' | 'executables';

const MEDIA_CATEGORIES = new Set(['images', 'videos', 'audio', 'photos', 'music', 'media']);
const DEV_ARCHIVE_CATEGORIES = new Set([
  'archives',
  'code',
  'developer',
  'scripts',
  'data',
  'backups',
  'configs',
]);

function classifyRuleSection(rule: SortingRule): SectionId {
  if (rule.kind === 'executable') return 'executables';
  const cat = rule.category.trim().toLowerCase();
  if (MEDIA_CATEGORIES.has(cat)) return 'media';
  if (DEV_ARCHIVE_CATEGORIES.has(cat)) return 'dev';
  return 'documents';
}

const SECTION_META: {
  id: SectionId;
  label: string;
  description: string;
  icon: React.FC<{ className?: string }>;
  accent: string;
}[] = [
  {
    id: 'documents',
    label: 'Documents & Office',
    description: 'PDFs, DOCX, spreadsheets, slides, legal, finance, and school files',
    icon: FileText,
    accent: 'text-indigo-400',
  },
  {
    id: 'media',
    label: 'Media & Creative',
    description: 'Images, screenshots, video recordings, and audio files',
    icon: ImageIcon,
    accent: 'text-pink-400',
  },
  {
    id: 'dev',
    label: 'Archives & Code',
    description: 'ZIP/7z/TAR backups, source code, scripts, and config files',
    icon: Code2,
    accent: 'text-emerald-400',
  },
  {
    id: 'executables',
    label: 'Executables & Apps',
    description: 'Installers & .exe files matched by PE metadata, publisher, or name',
    icon: AppWindow,
    accent: 'text-cyan-400',
  },
];

const QUICK_PRESETS: { label: string; kind: FileKind; category: string; keywords: string[] }[] = [
  {
    label: 'Design',
    kind: 'document',
    category: 'Design',
    keywords: ['.psd', '.ai', '.fig', '.sketch', '.xd', 'mockup'],
  },
  {
    label: 'Ebooks',
    kind: 'document',
    category: 'Ebooks',
    keywords: ['.epub', '.mobi', '.azw3', 'ebook', 'chapter'],
  },
  {
    label: 'Fonts',
    kind: 'document',
    category: 'Fonts',
    keywords: ['.ttf', '.otf', '.woff', '.woff2'],
  },
  {
    label: '3D / CAD',
    kind: 'document',
    category: 'CAD',
    keywords: ['.stl', '.obj', '.step', '.dwg', '.dxf', '.blend'],
  },
  {
    label: 'System Tools',
    kind: 'executable',
    category: 'System',
    keywords: ['hwinfo', 'cpuz', 'gpuz', 'wiztree', 'everything', 'sysinternals'],
  },
];

export const RulesTab: React.FC<RulesTabProps> = ({
  rules,
  onAddRule,
  onToggleRule,
  onDeleteRule,
  onImportRules,
  onResetDefaults,
  onNotify,
}) => {
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [newRuleKind, setNewRuleKind] = useState<FileKind>('document');
  const [newRuleCategory, setNewRuleCategory] = useState('');
  const [newRuleKeywords, setNewRuleKeywords] = useState('');
  const [sectionFilter, setSectionFilter] = useState<SectionId | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!newRuleCategory.trim() || !newRuleKeywords.trim()) return;
    const keywords = newRuleKeywords
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    if (keywords.length === 0) return;

    onAddRule(newRuleKind, newRuleCategory.trim(), keywords);
    setNewRuleCategory('');
    setNewRuleKeywords('');
  };

  const handleAddPreset = (preset: (typeof QUICK_PRESETS)[number]) => {
    const exists = rules.some(
      (r) =>
        r.kind === preset.kind &&
        r.category.trim().toLowerCase() === preset.category.toLowerCase(),
    );
    if (exists) {
      onNotify(`Rule "${preset.category}" already exists.`, 'warn');
      return;
    }
    onAddRule(preset.kind, preset.category, preset.keywords);
  };

  const handleExport = () => {
    const json = exportRulesJson(rules);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sortforge_rules.json';
    a.click();
    URL.revokeObjectURL(url);
    onNotify(`Exported ${rules.length} sorting rules to sortforge_rules.json.`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const imported = importRulesJson(text);
      onImportRules(imported);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Failed to import sorting rules JSON.',
        'warn',
      );
    }
  };

  const filteredRules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rules.filter((rule) => {
      if (sectionFilter !== 'all' && classifyRuleSection(rule) !== sectionFilter) {
        return false;
      }
      if (!q) return true;
      return (
        rule.category.toLowerCase().includes(q) ||
        rule.kind.toLowerCase().includes(q) ||
        rule.keywords.some((kw) => kw.toLowerCase().includes(q))
      );
    });
  }, [rules, sectionFilter, searchQuery]);

  const grouped = useMemo(() => {
    const map: Record<SectionId, SortingRule[]> = {
      documents: [],
      media: [],
      dev: [],
      executables: [],
    };
    for (const rule of filteredRules) {
      map[classifyRuleSection(rule)].push(rule);
    }
    return map;
  }, [filteredRules]);

  const handleToggleSection = (sectionRules: SortingRule[], enable: boolean) => {
    for (const rule of sectionRules) {
      if (rule.enabled !== enable) {
        onToggleRule(rule.id);
      }
    }
  };

  return (
    <div className="flex-1 p-4 overflow-auto space-y-5">
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        onChange={handleImportFile}
        className="hidden"
      />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">Customizable Sorting Rules</h2>
          <p className="text-xs text-slate-400">
            Match by keyword, snippet, PE metadata, or exact extension (prefix with{' '}
            <code className="text-cyan-300">.</code> like{' '}
            <code className="text-cyan-300">.xlsx</code> or{' '}
            <code className="text-cyan-300">.mp4</code>).
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5 text-cyan-400" />
            Import JSON
          </button>
          <button
            type="button"
            onClick={handleExport}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-indigo-400" />
            Export JSON
          </button>
          <button
            type="button"
            onClick={onResetDefaults}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border border-slate-800 transition cursor-pointer"
            title="Reset to default rules"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset
          </button>
        </div>
      </div>

      {/* Add Rule Form */}
      <form
        onSubmit={handleSubmit}
        className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-3"
      >
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div>
            <label htmlFor="rule-type" className="block text-[11px] text-slate-400 mb-1">
              Type
            </label>
            <select
              id="rule-type"
              value={newRuleKind}
              onChange={(e) => setNewRuleKind(e.target.value as FileKind)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
            >
              <option value="document">Document / File</option>
              <option value="executable">Executable (.exe / .msi)</option>
            </select>
          </div>
          <div>
            <label htmlFor="rule-category" className="block text-[11px] text-slate-400 mb-1">
              Subcategory
            </label>
            <input
              id="rule-category"
              type="text"
              value={newRuleCategory}
              onChange={(e) => setNewRuleCategory(e.target.value)}
              placeholder="e.g. Photos, Design, Legal"
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-500"
            />
          </div>
          <div>
            <label htmlFor="rule-keywords" className="block text-[11px] text-slate-400 mb-1">
              Extensions / Keywords (comma-separated)
            </label>
            <input
              id="rule-keywords"
              type="text"
              value={newRuleKeywords}
              onChange={(e) => setNewRuleKeywords(e.target.value)}
              placeholder="e.g. .psd, .fig, mockup"
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-500"
            />
          </div>
          <button
            type="submit"
            className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Rule
          </button>
        </div>

        {/* Quick Preset Chips */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-800/80">
          <span className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold mr-1">
            Quick Add:
          </span>
          {QUICK_PRESETS.map((preset) => (
            <button
              key={preset.category}
              type="button"
              onClick={() => handleAddPreset(preset)}
              className="text-[11px] px-2 py-0.5 rounded-md bg-slate-800/80 hover:bg-indigo-500/20 text-slate-300 hover:text-indigo-200 border border-slate-700/80 transition cursor-pointer"
            >
              + {preset.label}
            </button>
          ))}
        </div>
      </form>

      {/* Search & Section Filter Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setSectionFilter('all')}
            className={`text-[11px] px-2.5 py-1 rounded-lg font-medium border transition cursor-pointer ${
              sectionFilter === 'all'
                ? 'bg-indigo-600 text-white border-indigo-500'
                : 'bg-slate-900 text-slate-400 hover:text-slate-200 border-slate-800'
            }`}
          >
            All ({rules.length})
          </button>
          {SECTION_META.map((sec) => {
            const count = rules.filter((r) => classifyRuleSection(r) === sec.id).length;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => setSectionFilter(sec.id)}
                className={`text-[11px] px-2.5 py-1 rounded-lg font-medium border transition cursor-pointer ${
                  sectionFilter === sec.id
                    ? 'bg-indigo-600 text-white border-indigo-500'
                    : 'bg-slate-900 text-slate-400 hover:text-slate-200 border-slate-800'
                }`}
              >
                {sec.label} ({count})
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:w-64">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search categories or .ext..."
            className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
          />
        </div>
      </div>

      {/* Grouped Rule Sections */}
      <div className="space-y-5">
        {SECTION_META.map((sec) => {
          const secRules = grouped[sec.id];
          if (secRules.length === 0) return null;
          const Icon = sec.icon;
          const allEnabled = secRules.every((r) => r.enabled);
          const enabledCount = secRules.filter((r) => r.enabled).length;

          return (
            <section key={sec.id} className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 pb-1.5">
                <div className="flex items-center gap-2 min-w-0">
                  <Icon className={`w-4 h-4 shrink-0 ${sec.accent}`} />
                  <h3 className="text-xs font-semibold text-slate-100 uppercase tracking-wider">
                    {sec.label}
                  </h3>
                  <span className="text-[10px] font-mono text-slate-500">
                    {enabledCount}/{secRules.length} active
                  </span>
                  <span className="hidden lg:inline text-[11px] text-slate-500 truncate">
                    — {sec.description}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleToggleSection(secRules, !allEnabled)}
                  className="text-[11px] text-slate-400 hover:text-indigo-300 transition cursor-pointer shrink-0"
                >
                  {allEnabled ? 'Disable all' : 'Enable all'}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {secRules.map((rule) => (
                  <div
                    key={rule.id}
                    className={`p-3.5 rounded-xl border flex items-start justify-between gap-3 transition ${
                      rule.enabled
                        ? 'bg-slate-900/60 border-slate-800'
                        : 'bg-slate-950/40 border-slate-800/50 opacity-65'
                    }`}
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded ${
                            rule.kind === 'executable'
                              ? 'bg-cyan-500/15 text-cyan-300'
                              : 'bg-indigo-500/15 text-indigo-300'
                          }`}
                        >
                          {rule.kind}
                        </span>
                        <span className="text-xs font-semibold text-slate-200 truncate">
                          {rule.category}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {rule.keywords.map((kw, i) => {
                          const isExt = kw.trim().startsWith('.');
                          return (
                            <span
                              key={i}
                              className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                                isExt
                                  ? 'bg-cyan-500/10 text-cyan-300 border border-cyan-500/20'
                                  : 'bg-slate-800 text-slate-400'
                              }`}
                            >
                              {kw}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <input
                        type="checkbox"
                        aria-label={`Toggle ${rule.category} rule`}
                        checked={rule.enabled}
                        onChange={() => onToggleRule(rule.id)}
                        className="accent-indigo-500 w-4 h-4 cursor-pointer"
                      />
                      <button
                        type="button"
                        onClick={() => onDeleteRule(rule.id)}
                        className="text-slate-500 hover:text-rose-400 transition cursor-pointer"
                        title="Delete rule"
                        aria-label={`Delete ${rule.category} rule`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          );
        })}

        {filteredRules.length === 0 && (
          <div className="p-8 text-center rounded-xl border border-dashed border-slate-800 text-xs text-slate-500">
            No sorting rules match your filter.
          </div>
        )}
      </div>
    </div>
  );
};
