import React, { useRef, useState } from 'react';
import { Plus, Trash2, Download, Upload, RotateCcw } from 'lucide-react';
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

  return (
    <div className="flex-1 p-4 overflow-auto space-y-5">
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        onChange={handleImportFile}
        className="hidden"
      />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">Customizable Keyword Rules</h2>
          <p className="text-xs text-slate-400">
            Rules persist automatically. Add, toggle, or import/export presets for documents and
            `.exe` PE metadata.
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
        className="p-4 rounded-xl bg-slate-900 border border-slate-800 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
      >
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
            <option value="document">Document</option>
            <option value="executable">Executable (.exe)</option>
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
            placeholder="e.g. Media or Legal"
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-500"
          />
        </div>
        <div>
          <label htmlFor="rule-keywords" className="block text-[11px] text-slate-400 mb-1">
            Keywords (comma-separated)
          </label>
          <input
            id="rule-keywords"
            type="text"
            value={newRuleKeywords}
            onChange={(e) => setNewRuleKeywords(e.target.value)}
            placeholder="e.g. nda, contract, legal"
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
      </form>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {rules.map((rule) => (
          <div
            key={rule.id}
            className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 flex items-start justify-between gap-3"
          >
            <div className="space-y-1.5">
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
                <span className="text-xs font-semibold text-slate-200">{rule.category}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {rule.keywords.map((kw, i) => (
                  <span
                    key={i}
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400"
                  >
                    {kw}
                  </span>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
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
    </div>
  );
};
