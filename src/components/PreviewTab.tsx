import React, { useState, useMemo } from 'react';
import {
  FolderOpen,
  FileText,
  FileCode,
  Search,
  ShieldCheck,
  ShieldAlert,
  Copy,
  Lock,
  RotateCcw,
  Pencil,
  Archive,
  AlertTriangle,
  HardDrive,
} from 'lucide-react';
import {
  formatBytes,
  type AiMode,
  type DryRunItem,
  type PreFlightSummary,
  type SortingRule,
} from '../services/fileEngine';
import {
  getCategoryIcon,
  renderConfidenceBadge,
  renderStatusBadge,
} from './categoryUtils';

export type PreviewFilter =
  | 'all'
  | 'documents'
  | 'executables'
  | 'conflicts'
  | 'duplicates'
  | 'protected'
  | 'excluded';

interface PreviewTabProps {
  filesCount: number;
  dryRunPlan: DryRunItem[];
  rules: SortingRule[];
  summary: PreFlightSummary;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  aiMode: AiMode;
  isClassifyingAi: boolean;
  zipSubfolders: boolean;
  zipIndividualExe: boolean;
  onToggleExclude: (id: string) => void;
  onToggleSelectAll: (ids: string[], select: boolean) => void;
  onSetManualOverride: (fileId: string, destination: string | null) => void;
  onLoadSample: () => void;
}

export const PreviewTab: React.FC<PreviewTabProps> = ({
  filesCount,
  dryRunPlan,
  rules,
  summary,
  searchQuery,
  onSearchChange,
  aiMode,
  isClassifyingAi,
  zipSubfolders,
  zipIndividualExe,
  onToggleExclude,
  onToggleSelectAll,
  onSetManualOverride,
  onLoadSample,
}) => {
  const [activeFilter, setActiveFilter] = useState<PreviewFilter>('all');
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [customCategoryDraft, setCustomCategoryDraft] = useState('');

  const availableDestinations = useMemo(() => {
    const docCats = new Set<string>(['Finance', 'Work', 'Personal', 'Reference']);
    const exeCats = new Set<string>(['Security', 'Privacy', 'Games', 'Productivity', 'Utilities']);
    rules.forEach((r) => {
      if (r.kind === 'document') docCats.add(r.category);
      else exeCats.add(r.category);
    });
    return {
      document: Array.from(docCats)
        .sort()
        .map((c) => `Documents/${c}`),
      executable: Array.from(exeCats)
        .sort()
        .map((c) => `Executables/${c}`),
    };
  }, [rules]);

  const filterCounts = useMemo(() => {
    return {
      all: dryRunPlan.length,
      documents: dryRunPlan.filter((i) => i.type === 'document').length,
      executables: dryRunPlan.filter((i) => i.type === 'executable').length,
      conflicts: dryRunPlan.filter(
        (i) => i.status === 'Rename' || i.status === 'Skip' || i.status === 'Overwrite',
      ).length,
      duplicates: dryRunPlan.filter((i) => i.isDuplicate).length,
      protected: dryRunPlan.filter((i) => i.status === 'Protected').length,
      excluded: dryRunPlan.filter((i) => i.status === 'Excluded').length,
    };
  }, [dryRunPlan]);

  const filteredPlan = useMemo(() => {
    let list = dryRunPlan;
    if (activeFilter === 'documents') list = list.filter((i) => i.type === 'document');
    else if (activeFilter === 'executables') list = list.filter((i) => i.type === 'executable');
    else if (activeFilter === 'conflicts')
      list = list.filter(
        (i) => i.status === 'Rename' || i.status === 'Skip' || i.status === 'Overwrite',
      );
    else if (activeFilter === 'duplicates') list = list.filter((i) => i.isDuplicate);
    else if (activeFilter === 'protected') list = list.filter((i) => i.status === 'Protected');
    else if (activeFilter === 'excluded') list = list.filter((i) => i.status === 'Excluded');

    if (!searchQuery.trim()) return list;
    const q = searchQuery.toLowerCase();
    return list.filter(
      (f) =>
        f.name.toLowerCase().includes(q) ||
        f.destination.toLowerCase().includes(q) ||
        (f.snippet && f.snippet.toLowerCase().includes(q)) ||
        (f.peMetadata?.ProductName && f.peMetadata.ProductName.toLowerCase().includes(q)) ||
        (f.peMetadata?.CompanyName && f.peMetadata.CompanyName.toLowerCase().includes(q)) ||
        (f.peMetadata?.signature?.signer &&
          f.peMetadata.signature.signer.toLowerCase().includes(q)),
    );
  }, [dryRunPlan, activeFilter, searchQuery]);

  const selectableVisible = useMemo(
    () => filteredPlan.filter((i) => i.status !== 'Protected'),
    [filteredPlan],
  );
  const allVisibleSelected =
    selectableVisible.length > 0 && selectableVisible.every((i) => !i.excluded);

  const handleSelectChange = (item: DryRunItem, value: string) => {
    if (value === '__custom__') {
      setCustomCategoryDraft('');
      return;
    }
    onSetManualOverride(item.id, value);
    setEditingRowId(null);
  };

  const handleCustomApply = (item: DryRunItem) => {
    const clean = customCategoryDraft.replace(/[^a-zA-Z0-9 _-]/g, '').trim();
    if (!clean) return;
    const prefix = item.type === 'executable' ? 'Executables' : 'Documents';
    onSetManualOverride(item.id, `${prefix}/${clean}`);
    setEditingRowId(null);
    setCustomCategoryDraft('');
  };

  const zipActive = zipSubfolders || zipIndividualExe;

  return (
    <div className="flex-1 flex flex-col p-4 overflow-hidden gap-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">Dry-Run Preview</h2>
          <p className="text-xs text-slate-400">
            Review detected snippets, Windows PE &amp; Authenticode signatures, duplicates, and
            click any folder to override before executing.
          </p>
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            aria-label="Filter files or metadata"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter files or metadata..."
            className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
          />
        </div>
      </div>

      {filesCount === 0 ? (
        <div className="flex-1 border border-dashed border-slate-800 rounded-2xl flex flex-col items-center justify-center p-8 text-center">
          <div className="w-12 h-12 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center mb-3">
            <FolderOpen className="w-6 h-6 text-indigo-400" />
          </div>
          <h3 className="text-sm font-medium text-slate-200">No folder loaded</h3>
          <p className="text-xs text-slate-500 max-w-sm mt-1 mb-4">
            Click <strong className="text-slate-300">Load Sample Windows Folder</strong> to inspect
            realistic PDFs, DOCX, Markdown, `.exe` installers with PE &amp; Authenticode metadata,
            SHA-256 duplicates, and protected downloads.
          </p>
          <button
            onClick={onLoadSample}
            className="px-4 py-2 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
          >
            Load Sample Windows Folder
          </button>
        </div>
      ) : (
        <>
          {/* Pre-flight Summary Stats Bar */}
          <div
            data-testid="preflight-summary"
            className="grid grid-cols-2 sm:grid-cols-4 gap-2"
          >
            <div className="px-3 py-2 rounded-lg bg-slate-900/70 border border-slate-800 flex items-center justify-between">
              <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-indigo-400" />
                Queued
              </span>
              <span className="text-xs font-mono font-medium text-slate-200">
                {summary.queuedFiles}/{summary.totalFiles} ({formatBytes(summary.queuedBytes)})
              </span>
            </div>

            <div className="px-3 py-2 rounded-lg bg-slate-900/70 border border-slate-800 flex items-center justify-between">
              <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
                <Copy className="w-3.5 h-3.5 text-amber-400" />
                Duplicates
              </span>
              <span
                className={`text-xs font-mono font-medium ${summary.duplicateCount > 0 ? 'text-amber-300' : 'text-slate-400'}`}
              >
                {summary.duplicateCount} SHA-256
              </span>
            </div>

            <div className="px-3 py-2 rounded-lg bg-slate-900/70 border border-slate-800 flex items-center justify-between">
              <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-cyan-400" />
                Conflicts / Guard
              </span>
              <span className="text-xs font-mono font-medium text-slate-200">
                {summary.conflictCount} / {summary.protectedCount}
              </span>
            </div>

            <div className="px-3 py-2 rounded-lg bg-slate-900/70 border border-slate-800 flex items-center justify-between">
              <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
                <Archive className="w-3.5 h-3.5 text-emerald-400" />
                Zip Savings
              </span>
              <span
                className={`text-xs font-mono font-medium ${zipActive ? 'text-emerald-300' : 'text-slate-500'}`}
              >
                {zipActive ? `~${formatBytes(summary.estimatedZipSavingsBytes)}` : 'Zip off'}
              </span>
            </div>
          </div>

          {/* Quick Filter Chips */}
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="File filters">
            {(
              [
                { id: 'all', label: 'All', count: filterCounts.all },
                { id: 'documents', label: 'Documents', count: filterCounts.documents },
                { id: 'executables', label: 'Executables', count: filterCounts.executables },
                { id: 'duplicates', label: 'Duplicates', count: filterCounts.duplicates },
                { id: 'conflicts', label: 'Conflicts', count: filterCounts.conflicts },
                { id: 'protected', label: 'Protected', count: filterCounts.protected },
                { id: 'excluded', label: 'Excluded', count: filterCounts.excluded },
              ] as const
            ).map((chip) => {
              const active = activeFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setActiveFilter(chip.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                    active
                      ? 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40'
                      : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200 hover:border-slate-700'
                  }`}
                >
                  <span>{chip.label}</span>
                  <span
                    className={`font-mono text-[10px] px-1 rounded ${
                      active ? 'bg-indigo-500/30 text-indigo-100' : 'bg-slate-800 text-slate-500'
                    }`}
                  >
                    {chip.count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Dry-Run Table */}
          <div className="flex-1 border border-slate-800 rounded-xl bg-slate-900/40 overflow-auto">
            <table className="w-full text-left border-collapse min-w-[820px]">
              <thead className="sticky top-0 bg-slate-900 border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400 z-10">
                <tr>
                  <th className="py-2.5 px-3 w-12 text-center">
                    <input
                      type="checkbox"
                      aria-label="Select or deselect all visible files"
                      checked={allVisibleSelected}
                      disabled={selectableVisible.length === 0}
                      onChange={() =>
                        onToggleSelectAll(
                          selectableVisible.map((i) => i.id),
                          !allVisibleSelected,
                        )
                      }
                      className="accent-indigo-500 w-4 h-4 rounded cursor-pointer"
                    />
                  </th>
                  <th className="py-2.5 px-3">File</th>
                  <th className="py-2.5 px-3">Detected Metadata / Snippet</th>
                  <th className="py-2.5 px-3">Destination Folder</th>
                  <th className="py-2.5 px-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-xs">
                {filteredPlan.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-xs text-slate-500">
                      No files match the current filter or search query.
                    </td>
                  </tr>
                ) : (
                  filteredPlan.map((item) => {
                    const isProtected = item.status === 'Protected';
                    const isEditing = editingRowId === item.id;
                    const destOptions =
                      item.type === 'executable'
                        ? availableDestinations.executable
                        : availableDestinations.document;

                    return (
                      <tr
                        key={item.id}
                        className={`hover:bg-slate-800/40 transition ${item.excluded ? 'opacity-50' : ''}`}
                      >
                        <td className="py-3 px-3 text-center">
                          <input
                            type="checkbox"
                            aria-label={`Include ${item.name}`}
                            checked={!item.excluded}
                            disabled={isProtected}
                            onChange={() => onToggleExclude(item.id)}
                            className={`accent-indigo-500 w-4 h-4 rounded ${isProtected ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'}`}
                          />
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex items-start gap-2.5">
                            {item.type === 'executable' ? (
                              <FileCode className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                            ) : (
                              <FileText className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                            )}
                            <div className="space-y-1">
                              <div className="font-medium text-slate-200">{item.name}</div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-slate-500">
                                <span>{item.size}</span>
                                {item.isDuplicate && (
                                  <span
                                    className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px]"
                                    title={`Exact SHA-256 duplicate of ${item.duplicateOf}`}
                                  >
                                    <Copy className="w-2.5 h-2.5" />
                                    Duplicate
                                  </span>
                                )}
                                {isProtected && item.protectedReason && (
                                  <span
                                    className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-amber-500/10 text-amber-300 border border-amber-500/30 text-[10px]"
                                    title={item.protectedReason}
                                  >
                                    <Lock className="w-2.5 h-2.5" />
                                    {item.protectedReason}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 max-w-xs">
                          {item.peMetadata ? (
                            <div className="space-y-1">
                              <div className="flex flex-wrap gap-1">
                                <span className="px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/20 text-[10px] font-mono">
                                  Product: {item.peMetadata.ProductName}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 text-[10px] font-mono">
                                  {item.peMetadata.CompanyName}
                                </span>
                                {item.peMetadata.signature?.signed ? (
                                  <span
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25 text-[10px] font-mono"
                                    title={`Authenticode Signed by ${item.peMetadata.signature.signer || item.peMetadata.CompanyName}`}
                                  >
                                    <ShieldCheck className="w-3 h-3" />
                                    Signed
                                  </span>
                                ) : (
                                  <span
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25 text-[10px] font-mono"
                                    title="No Authenticode digital signature detected"
                                  >
                                    <ShieldAlert className="w-3 h-3" />
                                    Unsigned
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-400 truncate">
                                {item.peMetadata.FileDescription}
                              </p>
                            </div>
                          ) : (
                            <p className="text-[11px] text-slate-400 line-clamp-2">
                              {item.snippet}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          {isEditing ? (
                            <div className="space-y-1.5 max-w-[230px]">
                              <select
                                aria-label={`Override destination for ${item.name}`}
                                value={
                                  destOptions.includes(item.destination)
                                    ? item.destination
                                    : '__custom__'
                                }
                                onChange={(e) => handleSelectChange(item, e.target.value)}
                                className="w-full bg-slate-950 border border-indigo-500 rounded-md px-2 py-1 text-[11px] font-mono text-slate-200 focus:outline-none"
                              >
                                {destOptions.map((dest) => (
                                  <option key={dest} value={dest}>
                                    {dest}
                                  </option>
                                ))}
                                <option value="__custom__">Custom folder...</option>
                              </select>
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  aria-label={`Custom category for ${item.name}`}
                                  value={customCategoryDraft}
                                  onChange={(e) => setCustomCategoryDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      handleCustomApply(item);
                                    } else if (e.key === 'Escape') {
                                      setEditingRowId(null);
                                    }
                                  }}
                                  placeholder="Custom category..."
                                  className="flex-1 min-w-0 bg-slate-950 border border-slate-700 rounded px-2 py-0.5 text-[11px] text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleCustomApply(item)}
                                  className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-[10px] font-medium text-white cursor-pointer"
                                >
                                  Set
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingRowId(null)}
                                  className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-400 hover:text-slate-200 cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isProtected}
                                  onClick={() => {
                                    setEditingRowId(item.id);
                                    setCustomCategoryDraft('');
                                  }}
                                  title="Click to manually override destination folder"
                                  aria-label={`Edit destination for ${item.name}`}
                                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-slate-900 border font-mono text-[11px] text-slate-200 transition ${
                                    item.manualOverride
                                      ? 'border-indigo-500/60 bg-indigo-500/10'
                                      : 'border-slate-700/80 hover:border-indigo-500/50'
                                  } ${isProtected ? 'cursor-not-allowed' : 'cursor-pointer'}`}
                                >
                                  {getCategoryIcon(item.destination)}
                                  <span>
                                    {item.destination}
                                    {zipSubfolders ? '.zip' : ''}
                                  </span>
                                  {!isProtected && (
                                    <Pencil className="w-2.5 h-2.5 text-slate-500 ml-0.5" />
                                  )}
                                </button>
                                {item.manualOverride && (
                                  <button
                                    type="button"
                                    onClick={() => onSetManualOverride(item.id, null)}
                                    title="Reset manual destination override"
                                    aria-label={`Reset destination override for ${item.name}`}
                                    className="p-1 rounded text-slate-400 hover:text-amber-300 transition cursor-pointer"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 text-[10px] text-slate-500 mt-1">
                                {!isProtected && renderConfidenceBadge(item.confidence)}
                                <span className="truncate max-w-[240px]">
                                  {(aiMode === 'gemini' || aiMode === 'ollama') &&
                                  isClassifyingAi &&
                                  !item.manualOverride
                                    ? `Analyzing with ${aiMode === 'gemini' ? 'Gemini AI' : 'Ollama'}...`
                                    : item.reason}
                                </span>
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right">{renderStatusBadge(item.status)}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
