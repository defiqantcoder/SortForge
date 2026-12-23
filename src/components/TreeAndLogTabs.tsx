import React, { useMemo } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Check,
  Copy,
  Terminal,
  FolderOpen,
  ExternalLink,
} from 'lucide-react';
import type { BatchLog, SortedTreeItem } from '../services/fileEngine';
import { getCategoryIcon } from './categoryUtils';

interface TreeTabProps {
  baseDir: string;
  sortedTree: Record<string, SortedTreeItem[]>;
  expandedFolders: Record<string, boolean>;
  onToggleFolder: (folder: string, currentlyOpen: boolean) => void;
  onOpenFolder?: (relativeFolder: string) => void;
}

interface TreeNode {
  name: string;
  fullPath: string;
  files: SortedTreeItem[];
  children: Map<string, TreeNode>;
  totalFiles: number;
}

function buildFolderTree(sortedTree: Record<string, SortedTreeItem[]>): TreeNode[] {
  const rootChildren = new Map<string, TreeNode>();

  for (const [folderPath, items] of Object.entries(sortedTree)) {
    const parts = folderPath.replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.length === 0) continue;

    let currentMap = rootChildren;
    let currentPath = '';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      let node = currentMap.get(part);
      if (!node) {
        node = {
          name: part,
          fullPath: currentPath,
          files: [],
          children: new Map(),
          totalFiles: 0,
        };
        currentMap.set(part, node);
      }
      if (i === parts.length - 1) {
        node.files.push(...items);
      }
      currentMap = node.children;
    }
  }

  const computeTotals = (node: TreeNode): number => {
    let total = node.files.length;
    for (const child of node.children.values()) {
      total += computeTotals(child);
    }
    node.totalFiles = total;
    return total;
  };

  const nodes = Array.from(rootChildren.values()).sort((a, b) => a.name.localeCompare(b.name));
  nodes.forEach(computeTotals);
  return nodes;
}

export const TreeTab: React.FC<TreeTabProps> = ({
  baseDir,
  sortedTree,
  expandedFolders,
  onToggleFolder,
  onOpenFolder,
}) => {
  const rootNodes = useMemo(() => buildFolderTree(sortedTree), [sortedTree]);

  const renderNode = (node: TreeNode, depth: number): React.ReactNode => {
    const isOpen = expandedFolders[node.fullPath] !== false;
    const childNodes = Array.from(node.children.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    const hasChildren = childNodes.length > 0;

    return (
      <div
        key={node.fullPath}
        className={
          depth === 0
            ? 'border border-slate-800 rounded-xl bg-slate-900/50 overflow-hidden'
            : 'border-t border-slate-800/70'
        }
      >
        <div
          className="flex items-center justify-between hover:bg-slate-800/60 transition pr-3"
          style={{ paddingLeft: `${depth * 20 + 12}px` }}
        >
          <button
            type="button"
            onClick={() => onToggleFolder(node.fullPath, isOpen)}
            aria-expanded={isOpen}
            className="flex-1 py-2.5 flex items-center gap-2 text-xs font-mono text-slate-200 text-left cursor-pointer min-w-0"
          >
            {isOpen ? (
              <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            )}
            {getCategoryIcon(node.fullPath)}
            <span className="truncate">{node.name}</span>
            {hasChildren && (
              <span className="text-[10px] text-slate-500 font-sans shrink-0">
                ({childNodes.length} subfolder{childNodes.length !== 1 ? 's' : ''})
              </span>
            )}
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-400">
              {node.totalFiles} file{node.totalFiles !== 1 ? 's' : ''}
            </span>
            {onOpenFolder && (
              <button
                type="button"
                onClick={() => onOpenFolder(node.fullPath)}
                title={`Open ${node.fullPath}`}
                aria-label={`Open folder ${node.fullPath}`}
                className="p-1 rounded text-slate-400 hover:text-cyan-300 hover:bg-slate-700/60 transition cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {isOpen && (
          <div>
            {childNodes.map((child) => renderNode(child, depth + 1))}
            {node.files.length > 0 && (
              <div className="border-t border-slate-800/60 divide-y divide-slate-800/50">
                {node.files.map((it, idx) => (
                  <div
                    key={`${it.batchId}-${idx}`}
                    className="pr-4 py-2 flex items-center justify-between text-xs"
                    style={{ paddingLeft: `${(depth + 1) * 20 + 28}px` }}
                  >
                    <span className="text-slate-300 font-mono truncate">{it.name}</span>
                    {it.zipped && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-mono">
                        ARCHIVED
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex-1 p-4 overflow-auto space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-white">Virtual Folder Tree</h2>
          <p className="text-xs text-slate-400">
            Expand parent folders and subfolders inside{' '}
            <span className="font-mono text-slate-300">{baseDir}</span>.
          </p>
        </div>
        {onOpenFolder && (
          <button
            type="button"
            onClick={() => onOpenFolder('')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
            Open Root Folder
          </button>
        )}
      </div>

      {rootNodes.length === 0 ? (
        <div className="border border-dashed border-slate-800 rounded-2xl p-10 text-center text-xs text-slate-500">
          No files have been sorted yet. Go to{' '}
          <strong className="text-slate-300">Dry-Run Preview</strong> and click{' '}
          <strong className="text-emerald-400">Execute Sort</strong>.
        </div>
      ) : (
        <div className="space-y-3">{rootNodes.map((node) => renderNode(node, 0))}</div>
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
