import React from 'react';
import { ChevronDown, ChevronRight, Check, Copy, Terminal } from 'lucide-react';
import type { BatchLog, SortedTreeItem } from '../services/fileEngine';
import { getCategoryIcon } from './categoryUtils';

interface TreeTabProps {
  baseDir: string;
  sortedTree: Record<string, SortedTreeItem[]>;
  expandedFolders: Record<string, boolean>;
  onToggleFolder: (folder: string, currentlyOpen: boolean) => void;
}

export const TreeTab: React.FC<TreeTabProps> = ({
  baseDir,
  sortedTree,
  expandedFolders,
  onToggleFolder,
}) => {
  return (
    <div className="flex-1 p-4 overflow-auto space-y-4">
      <div>
        <h2 className="text-base font-semibold text-white">Virtual Folder Tree</h2>
        <p className="text-xs text-slate-400">
          Live preview of organized subfolders inside{' '}
          <span className="font-mono text-slate-300">{baseDir}</span>.
        </p>
      </div>

      {Object.keys(sortedTree).length === 0 ? (
        <div className="border border-dashed border-slate-800 rounded-2xl p-10 text-center text-xs text-slate-500">
          No files have been sorted yet. Go to{' '}
          <strong className="text-slate-300">Dry-Run Preview</strong> and click{' '}
          <strong className="text-emerald-400">Execute Sort</strong>.
        </div>
      ) : (
        <div className="space-y-3">
          {Object.entries(sortedTree)
            .sort()
            .map(([folder, items]) => {
              const isOpen = expandedFolders[folder] !== false;
              return (
                <div
                  key={folder}
                  className="border border-slate-800 rounded-xl bg-slate-900/50 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => onToggleFolder(folder, isOpen)}
                    aria-expanded={isOpen}
                    className="w-full px-4 py-2.5 flex items-center justify-between hover:bg-slate-800/60 transition cursor-pointer"
                  >
                    <div className="flex items-center gap-2 text-xs font-mono text-slate-200">
                      {isOpen ? (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      )}
                      {getCategoryIcon(folder)}
                      <span>{folder}</span>
                    </div>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-400">
                      {items.length} file{items.length !== 1 ? 's' : ''}
                    </span>
                  </button>
                  {isOpen && (
                    <div className="border-t border-slate-800 divide-y divide-slate-800/50">
                      {items.map((it, idx) => (
                        <div
                          key={`${it.batchId}-${idx}`}
                          className="px-10 py-2 flex items-center justify-between text-xs"
                        >
                          <span className="text-slate-300 font-mono truncate">{it.name}</span>
                          {it.zipped && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-mono">
                              ZIPPED
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      )}
    </div>
  );
};

interface LogTabProps {
  moveLogs: BatchLog[];
  copiedLog: boolean;
  onCopyLog: () => void;
}

export const LogTab: React.FC<LogTabProps> = ({ moveLogs, copiedLog, onCopyLog }) => {
  return (
    <div className="flex-1 p-4 flex flex-col gap-3 overflow-hidden">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-white">Inspectable JSON Move Log</h2>
          <p className="text-xs text-slate-400">
            Persisted across sessions for safe multi-batch undo via{' '}
            <span className="font-mono text-slate-300">sortforge_move_log.json</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={onCopyLog}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
        >
          {copiedLog ? (
            <Check className="w-3.5 h-3.5 text-emerald-400" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
          {copiedLog ? 'Copied' : 'Copy JSON'}
        </button>
      </div>

      <div className="flex-1 rounded-xl border border-slate-800 bg-slate-900/90 p-4 overflow-auto">
        <div className="flex items-center gap-2 text-[11px] font-mono text-slate-500 mb-2">
          <Terminal className="w-3.5 h-3.5" />
          sortforge_move_log.json ({moveLogs.length} batch{moveLogs.length !== 1 ? 'es' : ''})
        </div>
        <pre className="text-xs font-mono text-emerald-300/90 leading-relaxed whitespace-pre-wrap">
          {moveLogs.length > 0
            ? JSON.stringify(moveLogs, null, 2)
            : '// No batches executed yet.\n// Execute a sort batch to inspect the persisted undo transaction log here.'}
        </pre>
      </div>
    </div>
  );
};
