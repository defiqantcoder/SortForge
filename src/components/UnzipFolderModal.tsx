import React, { useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  FolderArchive,
  X,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Layers,
  Trash2,
} from 'lucide-react';
import {
  fileEngine,
  isArchiveFilename,
  isTauriRuntime,
  type UnzipRecursiveResult,
} from '../services/fileEngine';

interface UnzipFolderModalProps {
  open: boolean;
  onClose: () => void;
  defaultFolder: string;
  onCompleted: (folderPath: string, result: UnzipRecursiveResult) => void;
  onNotify: (message: string, tone?: 'success' | 'warn') => void;
}

interface DetectedArchive {
  relativePath: string;
  sizeBytes: number;
  folderDepth: number;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const UnzipFolderModal: React.FC<UnzipFolderModalProps> = ({
  open,
  onClose,
  defaultFolder,
  onCompleted,
  onNotify,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFolder, setSelectedFolder] = useState(defaultFolder);
  const [removeArchives, setRemoveArchives] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const [detected, setDetected] = useState<DetectedArchive[]>([]);
  const [result, setResult] = useState<UnzipRecursiveResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSelectedFolder(defaultFolder);
    setResult(null);
    setError(null);
    setDetected([]);
  }, [open, defaultFolder]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const isDesktop = isTauriRuntime();

  const handlePickFolder = async () => {
    setError(null);
    setResult(null);
    if (isDesktop) {
      const picked = await fileEngine.pickNativeFolder();
      if (picked) setSelectedFolder(picked);
    } else {
      inputRef.current?.click();
    }
  };

  const handleBrowserFolderSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (fileList.length === 0) return;

    const firstRel = (fileList[0] as File & { webkitRelativePath?: string }).webkitRelativePath;
    const rootName = firstRel ? firstRel.split('/')[0] : 'Uploaded Folder';
    setSelectedFolder(rootName);

    const archives: DetectedArchive[] = fileList
      .filter((f) => isArchiveFilename(f.name))
      .map((f) => {
        const rel =
          (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
        const segments = rel.split('/').filter(Boolean);
        return {
          relativePath: rel,
          sizeBytes: f.size,
          folderDepth: Math.max(1, segments.length - 1),
        };
      })
      .sort((a, b) => a.folderDepth - b.folderDepth || a.relativePath.localeCompare(b.relativePath));

    setDetected(archives);
    setResult(null);
    setError(null);
    onNotify(
      `Found ${archives.length} archive${archives.length !== 1 ? 's' : ''} in "${rootName}".`,
      archives.length > 0 ? 'success' : 'warn',
    );
  };

  const handleUnwind = async () => {
    if (!isDesktop) {
      setError(
        'Browser preview can scan and list uploaded archives, but writing extracted files to disk requires the SortForge desktop app.',
      );
      return;
    }
    if (!selectedFolder.trim()) {
      setError('Select a folder containing nested archives first.');
      return;
    }

    setIsRunning(true);
    setError(null);
    setResult(null);
    try {
      const res = await fileEngine.undoNestedArchives(selectedFolder.trim(), removeArchives);
      setResult(res);
      onCompleted(selectedFolder.trim(), res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to extract nested archives.';
      setError(msg);
      onNotify(msg, 'warn');
    } finally {
      setIsRunning(false);
    }
  };

  const folderInputProps = {
    webkitdirectory: 'true',
    directory: '',
  } as React.InputHTMLAttributes<HTMLInputElement>;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        onChange={handleBrowserFolderSelected}
        className="hidden"
        {...folderInputProps}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="unzip-modal-title"
        className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-2xl bg-slate-900 border border-slate-700/90 shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center">
              <FolderArchive className="w-4 h-4 text-cyan-400" />
            </div>
            <div>
              <h2 id="unzip-modal-title" className="text-sm font-semibold text-white">
                Undo Layered Zips &amp; Archives
              </h2>
              <p className="text-[11px] text-slate-400">
                Upload a folder to recursively unwind nested .zip, .7z, and .tar.gz layers
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close undo zips dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-slate-300">
              Target Folder
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={selectedFolder}
                onChange={(e) => setSelectedFolder(e.target.value)}
                placeholder="C:\Users\Alex\Downloads"
                className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:border-cyan-500"
              />
              <button
                type="button"
                onClick={handlePickFolder}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer shrink-0"
              >
                <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
                {isDesktop ? 'Browse' : 'Upload Folder'}
              </button>
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-950/60 border border-slate-800 text-xs text-slate-300 cursor-pointer">
            <span className="flex items-center gap-2">
              <Trash2 className="w-3.5 h-3.5 text-amber-400" />
              <span>Remove archive files after extracting each layer</span>
            </span>
            <input
              type="checkbox"
              checked={removeArchives}
              onChange={(e) => setRemoveArchives(e.target.checked)}
              className="accent-cyan-500 w-4 h-4 rounded"
            />
          </label>

          {/* Safety Info */}
          <div className="flex items-start gap-2 text-[11px] text-slate-400 bg-slate-950/40 border border-slate-800/80 rounded-lg px-3 py-2">
            <Layers className="w-3.5 h-3.5 text-indigo-400 shrink-0 mt-0.5" />
            <span>
              Safely extracts nested archives up to 16 layers deep with zip-slip path protection,
              collision renaming (never overwrites existing files), and a 2 GiB safety limit.
            </span>
          </div>

          {/* Browser Preview: Detected Archives */}
          {detected.length > 0 && (
            <div className="rounded-xl bg-slate-950/60 border border-slate-800 overflow-hidden">
              <div className="px-3 py-2 border-b border-slate-800 text-[11px] font-medium text-slate-300 flex items-center justify-between">
                <span>Detected Archives</span>
                <span className="font-mono text-cyan-300">{detected.length}</span>
              </div>
              <div className="max-h-48 overflow-y-auto divide-y divide-slate-800/60">
                {detected.map((item) => (
                  <div
                    key={item.relativePath}
                    className="px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="font-mono text-slate-300 truncate">{item.relativePath}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 font-mono text-[10px]">
                        L{item.folderDepth}
                      </span>
                      <span className="font-mono text-slate-500 w-14 text-right">
                        {formatBytes(item.sizeBytes)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Result Summary */}
          {result && (
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3.5 space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  Unwound {result.archivesProcessed} archive
                  {result.archivesProcessed !== 1 ? 's' : ''} across {result.maxDepthReached} layer
                  {result.maxDepthReached !== 1 ? 's' : ''}.
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 text-[11px] font-mono text-slate-300">
                <div className="bg-slate-950/60 rounded-lg px-2.5 py-1.5">
                  Restored: <strong className="text-white">{result.restoredFiles}</strong>
                </div>
                <div className="bg-slate-950/60 rounded-lg px-2.5 py-1.5">
                  Removed: <strong className="text-white">{result.archivesRemoved}</strong>
                </div>
                <div className="bg-slate-950/60 rounded-lg px-2.5 py-1.5">
                  Warnings: <strong className="text-amber-300">{result.errors.length}</strong>
                </div>
              </div>
              {result.errors.length > 0 && (
                <ul className="text-[11px] text-amber-300 space-y-0.5 list-disc list-inside max-h-24 overflow-auto">
                  {result.errors.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-800 bg-slate-900/90 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handleUnwind}
            disabled={isRunning}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-cyan-600 hover:bg-cyan-500 disabled:opacity-60 text-white transition cursor-pointer"
          >
            {isRunning ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FolderArchive className="w-3.5 h-3.5" />
            )}
            {isRunning ? 'Extracting...' : 'Unwind All Layers'}
          </button>
        </div>
      </div>
    </div>
  );
};
