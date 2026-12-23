import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  FolderOpen,
  Sparkles,
  Play,
  Undo2,
  Archive,
  Sliders,
  ListTree,
  Table,
  FileJson,
  CheckCircle2,
  AlertTriangle,
  HardDrive,
  RefreshCw,
  Loader2,
  ChevronDown,
  Radio,
  Plus,
  Settings,
  FolderArchive,
} from 'lucide-react';
import {
  ARCHIVE_FORMAT_OPTIONS,
  COMMON_WINDOWS_FOLDERS,
  DEFAULT_RULES,
  computePreFlightSummary,
  fileEngine,
  isTauriRuntime,
  type AiClassificationMap,
  type AiMode,
  type AppSettings,
  type ArchiveFormat,
  type BatchLog,
  type ConflictMode,
  type FileKind,
  type ManualOverrideMap,
  type OllamaConfig,
  type ScannedFile,
  type SortedTreeItem,
  type SortingRule,
  type WatchModeBehavior,
} from './services/fileEngine';
import { PreviewTab } from './components/PreviewTab';
import { RulesTab } from './components/RulesTab';
import { LogTab, TreeTab } from './components/TreeAndLogTabs';
import { SettingsModal } from './components/SettingsModal';
import { UnzipFolderModal } from './components/UnzipFolderModal';

type ActiveTab = 'preview' | 'tree' | 'rules' | 'log';

interface ToastState {
  message: string;
  tone: 'success' | 'warn';
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const movedFileCacheRef = useRef<Map<string, ScannedFile>>(new Map());
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const folderMenuRef = useRef<HTMLDivElement | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>('preview');
  const [baseDir, setBaseDir] = useState('C:\\Users\\Alex\\Downloads');
  const [commonFolders, setCommonFolders] = useState<{ label: string; path: string }[]>([
    ...COMMON_WINDOWS_FOLDERS,
  ]);
  const [recentFolders, setRecentFolders] = useState<string[]>(() =>
    fileEngine.loadRecentFolders(),
  );
  const [folderMenuOpen, setFolderMenuOpen] = useState(false);

  const [files, setFiles] = useState<ScannedFile[]>([]);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const [manualOverrides, setManualOverrides] = useState<ManualOverrideMap>({});
  const [rules, setRules] = useState<SortingRule[]>(DEFAULT_RULES);
  const [rulesLoaded, setRulesLoaded] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Settings & Safety Controls
  const [aiMode, setAiMode] = useState<AiMode>('off');
  const [ollamaConfig, setOllamaConfig] = useState<OllamaConfig>(() =>
    fileEngine.loadOllamaConfig(),
  );
  const [appSettings, setAppSettings] = useState<AppSettings>(() =>
    fileEngine.loadSettings(),
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [unzipOpen, setUnzipOpen] = useState(false);
  const [conflictMode, setConflictMode] = useState<ConflictMode>('Rename');
  const [zipSubfolders, setZipSubfolders] = useState(false);
  const [zipIndividualExe, setZipIndividualExe] = useState(false);

  // Watch Folder / Auto-Sort State
  const [watchEnabled, setWatchEnabled] = useState(false);
  const [watchBehavior, setWatchBehavior] = useState<WatchModeBehavior>('queue');

  // Live AI Classification State (Gemini + Ollama)
  const [aiOverrides, setAiOverrides] = useState<AiClassificationMap>({});
  const [isClassifyingAi, setIsClassifyingAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiRunCounter, setAiRunCounter] = useState(0);

  // Virtual Folder Tree & Persistent Multi-Batch Undo Log
  const [sortedTree, setSortedTree] = useState<Record<string, SortedTreeItem[]>>(() =>
    fileEngine.loadSortedTreeLocal(),
  );
  const [moveLogs, setMoveLogs] = useState<BatchLog[]>([]);
  const [logsLoaded, setLogsLoaded] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({
    Documents: true,
    Executables: true,
  });

  // UI Feedback
  const [toast, setToast] = useState<ToastState | null>(null);
  const [copiedLog, setCopiedLog] = useState(false);

  const showToast = useCallback((message: string, tone: 'success' | 'warn' = 'success') => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToast({ message, tone });
    toastTimerRef.current = setTimeout(() => setToast(null), 3500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Close folder quick-switcher menu on outside click
  useEffect(() => {
    if (!folderMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (folderMenuRef.current && !folderMenuRef.current.contains(e.target as Node)) {
        setFolderMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [folderMenuOpen]);

  // Load persisted rules, common Windows folders, and move logs on startup
  useEffect(() => {
    let active = true;
    (async () => {
      const [loadedRules, folders, loadedLogs] = await Promise.all([
        fileEngine.loadPersistedRules(),
        fileEngine.listCommonWindowsFolders(),
        fileEngine.loadMoveLogs(baseDir),
      ]);
      if (!active) return;
      setRules(loadedRules);
      setRulesLoaded(true);
      setCommonFolders(folders);
      setMoveLogs(loadedLogs);
      setLogsLoaded(true);
    })();
    return () => {
      active = false;
    };
  }, [baseDir]);

  // Persist sorting rules whenever changed
  useEffect(() => {
    if (!rulesLoaded) return;
    fileEngine.savePersistedRules(rules);
  }, [rules, rulesLoaded]);

  // Persist move logs & sorted tree in browser mode
  useEffect(() => {
    if (!logsLoaded) return;
    fileEngine.saveMoveLogsLocal(moveLogs);
  }, [moveLogs, logsLoaded]);

  useEffect(() => {
    fileEngine.saveSortedTreeLocal(sortedTree);
  }, [sortedTree]);

  // Persist Ollama & app settings
  useEffect(() => {
    fileEngine.saveOllamaConfig(ollamaConfig);
  }, [ollamaConfig]);

  useEffect(() => {
    fileEngine.saveSettings(appSettings);
  }, [appSettings]);

  // Start/stop native Tauri folder watcher when watchEnabled changes
  useEffect(() => {
    if (!watchEnabled) {
      fileEngine.stopWatchFolder().catch(() => {});
      return;
    }
    fileEngine.startWatchFolder(baseDir).catch(() => {});
    return () => {
      fileEngine.stopWatchFolder().catch(() => {});
    };
  }, [watchEnabled, baseDir]);

  // Trigger live Gemini or local Ollama classification when active with loaded files
  useEffect(() => {
    if (aiMode === 'off') {
      setIsClassifyingAi(false);
      setAiError(null);
      return;
    }

    if (files.length === 0) {
      setAiOverrides({});
      setIsClassifyingAi(false);
      setAiError(null);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    const runAiClassification = async () => {
      setIsClassifyingAi(true);
      setAiError(null);
      try {
        const classifications =
          aiMode === 'gemini'
            ? await fileEngine.classifyFilesWithGemini(files, rules, controller.signal, {
                apiKey: appSettings.geminiApiKey,
                model: appSettings.geminiModel,
                useGoogleSearch: appSettings.enableGoogleSearch,
              })
            : await fileEngine.classifyFilesWithOllama(
                files,
                rules,
                ollamaConfig,
                controller.signal,
              );
        if (!cancelled) {
          setAiOverrides(classifications);
          const count = Object.keys(classifications).length;
          const label =
            aiMode === 'gemini'
              ? `Gemini (${appSettings.geminiModel})`
              : `Ollama (${ollamaConfig.model})`;
          showToast(
            `${label} classified ${count} file${count !== 1 ? 's' : ''} with confidence scores.`,
          );
        }
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        const message =
          err instanceof Error
            ? err.message
            : `Failed to classify files with ${aiMode === 'gemini' ? 'Gemini' : 'Ollama'}.`;
        setAiError(message);
        setAiOverrides({});
        showToast(message, 'warn');
      } finally {
        if (!cancelled) {
          setIsClassifyingAi(false);
        }
      }
    };

    runAiClassification();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [aiMode, files, rules, ollamaConfig, appSettings, aiRunCounter, showToast]);

  const recordRecentFolder = useCallback((folderPath: string) => {
    setRecentFolders((prev) => {
      const next = [folderPath, ...prev.filter((p) => p !== folderPath)].slice(0, 8);
      fileEngine.saveRecentFolders(next);
      return next;
    });
  }, []);

  const handleSelectFolderPath = async (folderPath: string) => {
    setBaseDir(folderPath);
    setFolderMenuOpen(false);
    recordRecentFolder(folderPath);
    const scanned = await fileEngine.scanFolder(folderPath);
    setFiles(scanned);
    setExcludedIds(new Set());
    setManualOverrides({});
    setAiOverrides({});
    showToast(`Loaded ${scanned.length} files from ${folderPath}.`);
  };

  // Load sample realistic Windows folder
  const handleLoadSample = async () => {
    const sample = await fileEngine.loadSampleWindowsFolder(baseDir);
    setFiles(sample);
    setExcludedIds(new Set());
    setManualOverrides({});
    setAiOverrides({});
    showToast(
      `Loaded ${sample.length} sample files (PE & Authenticode signatures, SHA-256 hashes, safeguards).`,
    );
  };

  // Pick folder (Tauri native dialog or browser folder input)
  const handlePickFolder = async () => {
    if (isTauriRuntime()) {
      const selected = await fileEngine.pickNativeFolder();
      if (selected) {
        await handleSelectFolderPath(selected);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  // Handle native browser folder picker
  const handleFolderChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return;
    const firstRelPath = (e.target.files[0] as File & { webkitRelativePath?: string })
      .webkitRelativePath;
    const folderName = firstRelPath?.split('/')[0];
    const nextPath = folderName ? `C:\\Users\\Alex\\${folderName}` : 'C:\\Users\\Alex\\SelectedFolder';
    setBaseDir(nextPath);
    recordRecentFolder(nextPath);
    const scanned = await fileEngine.scanBrowserFileList(e.target.files, nextPath);
    setFiles(scanned);
    setExcludedIds(new Set());
    setManualOverrides({});
    setAiOverrides({});
    showToast(`Scanned ${scanned.length} files with SHA-256 hashing & snippet analysis.`);
  };

  // Compute existing paths & hashes in the virtual tree for conflict & duplicate detection
  const { existingTreePaths, existingTreeHashes } = useMemo(() => {
    const paths = new Set<string>();
    const hashes = new Map<string, string>();
    Object.entries(sortedTree).forEach(([folder, items]) => {
      items.forEach((it) => {
        paths.add(`${folder}/${it.name}`);
        if (it.sha256 && !hashes.has(it.sha256)) {
          hashes.set(it.sha256, `${folder}/${it.name}`);
        }
      });
    });
    return { existingTreePaths: paths, existingTreeHashes: hashes };
  }, [sortedTree]);

  // Build dry-run plan
  const dryRunPlan = useMemo(() => {
    return fileEngine.buildDryRunPlan(
      files,
      rules,
      aiMode,
      conflictMode,
      excludedIds,
      existingTreePaths,
      aiOverrides,
      manualOverrides,
      existingTreeHashes,
    );
  }, [
    files,
    rules,
    aiMode,
    conflictMode,
    excludedIds,
    existingTreePaths,
    aiOverrides,
    manualOverrides,
    existingTreeHashes,
  ]);

  const preFlightSummary = useMemo(
    () =>
      computePreFlightSummary(dryRunPlan, {
        zipSubfolders,
        zipIndividualExe,
        archiveFormat: appSettings.archiveFormat,
      }),
    [dryRunPlan, zipSubfolders, zipIndividualExe, appSettings.archiveFormat],
  );

  const activeMoveCount = preFlightSummary.queuedFiles;

  const toggleExclude = (id: string) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSelectAll = (ids: string[], select: boolean) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => {
        if (select) next.delete(id);
        else next.add(id);
      });
      return next;
    });
  };

  const handleSetManualOverride = (fileId: string, destination: string | null) => {
    setManualOverrides((prev) => {
      const next = { ...prev };
      if (!destination) {
        delete next[fileId];
      } else {
        next[fileId] = destination;
      }
      return next;
    });
  };

  const commitBatchToTreeAndLogs = useCallback(
    (batchLog: BatchLog, movedSourceFiles: ScannedFile[]) => {
      movedSourceFiles.forEach((f) => {
        movedFileCacheRef.current.set(f.id, f);
      });

      setSortedTree((prev) => {
        const next: Record<string, SortedTreeItem[]> = { ...prev };
        batchLog.operations.forEach((op) => {
          const folder = op.destinationFolder;
          if (!next[folder]) next[folder] = [];
          const finalFileName = op.destinationPath.split('\\').pop() || op.originalName;
          next[folder] = [
            ...next[folder],
            {
              name: finalFileName,
              zipped: op.zipped,
              batchId: batchLog.batchId,
              sha256: op.sha256,
            },
          ];
        });
        return next;
      });

      setMoveLogs((prev) => [batchLog, ...prev]);
    },
    [],
  );

  const handleExecuteSort = async () => {
    if (activeMoveCount === 0) {
      showToast('No files queued to move. Load a folder or uncheck exclusions.', 'warn');
      return;
    }

    const batchLog = await fileEngine.executeBatchAsync(dryRunPlan, {
      zipSubfolders,
      zipIndividualExe,
      baseDir,
      archiveFormat: appSettings.archiveFormat,
    });

    const movedIds = new Set(batchLog.operations.map((o) => o.fileId));
    const movedFiles = files.filter((f) => movedIds.has(f.id));
    commitBatchToTreeAndLogs(batchLog, movedFiles);

    setFiles((prev) => prev.filter((f) => !movedIds.has(f.id)));
    setExcludedIds(new Set());
    setManualOverrides((prev) => {
      const next = { ...prev };
      movedIds.forEach((id) => delete next[id]);
      return next;
    });

    showToast(`Executed ${batchLog.totalMoved} file operations. Undo log persisted.`);
    setActiveTab('tree');
  };

  // Simulate an incoming file arrival while Watch Folder is active in browser preview
  const handleSimulateIncomingWatchFile = async () => {
    const incoming = fileEngine.createSimulatedIncomingFile(baseDir);

    if (watchBehavior === 'auto') {
      const singlePlan = fileEngine.buildDryRunPlan(
        [incoming],
        rules,
        aiMode,
        conflictMode,
        new Set(),
        existingTreePaths,
        aiOverrides,
        undefined,
        existingTreeHashes,
      );
      const batchLog = await fileEngine.executeBatchAsync(singlePlan, {
        zipSubfolders,
        zipIndividualExe,
        baseDir,
        archiveFormat: appSettings.archiveFormat,
      });
      commitBatchToTreeAndLogs(batchLog, [incoming]);
      showToast(
        `Watch Auto-Sort: moved "${incoming.name}" → ${singlePlan[0]?.destination || 'sorted folder'}.`,
      );
    } else {
      setFiles((prev) => [incoming, ...prev]);
      showToast(`Watch Folder detected "${incoming.name}" — queued in Dry-Run Preview.`);
    }
  };

  const handleUndoLastBatch = async () => {
    if (moveLogs.length === 0) {
      showToast('No previous batch available to undo.', 'warn');
      return;
    }

    const [latest, ...rest] = moveLogs;
    await fileEngine.undoBatchAsync(latest, baseDir);

    const sample = await fileEngine.loadSampleWindowsFolder(baseDir);
    const sampleMap = new Map(sample.map((s) => [s.id, s]));

    const restored: ScannedFile[] = latest.operations.map((op) => {
      const cached = movedFileCacheRef.current.get(op.fileId);
      if (cached) return cached;
      const fromSample = sampleMap.get(op.fileId);
      if (fromSample) return fromSample;
      return {
        id: op.fileId,
        name: op.originalName,
        ext: op.originalName.includes('.') ? '.' + op.originalName.split('.').pop() : '',
        size: 'Restored',
        sha256: op.sha256,
        currentPath: baseDir,
        type: op.originalName.toLowerCase().endsWith('.exe') ? 'executable' : 'document',
        snippet: 'Restored from persisted undo batch log.',
        peMetadata: null,
        protectedReason: null,
      };
    });

    setFiles((prev) => [...restored, ...prev]);

    setSortedTree((prev) => {
      const next: Record<string, SortedTreeItem[]> = {};
      Object.entries(prev).forEach(([folder, items]) => {
        const remaining = items.filter((it) => it.batchId !== latest.batchId);
        if (remaining.length > 0) next[folder] = remaining;
      });
      return next;
    });

    setMoveLogs(rest);
    showToast(`Undid batch ${latest.batchId.slice(-6)} (${latest.totalMoved} files restored).`);
    setActiveTab('preview');
  };

  const handleAddRule = (kind: FileKind, category: string, keywords: string[]) => {
    const rule: SortingRule = {
      id: `r-custom-${Date.now()}`,
      kind,
      category,
      keywords,
      enabled: true,
    };
    setRules((prev) => [rule, ...prev]);
    showToast(`Added rule "${rule.category}" (${rule.kind}).`);
  };

  const handleToggleRule = (id: string) => {
    setRules((prev) => prev.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)));
  };

  const handleDeleteRule = (id: string) => {
    setRules((prev) => prev.filter((r) => r.id !== id));
  };

  const handleImportRules = (imported: SortingRule[]) => {
    setRules(imported);
    showToast(`Imported ${imported.length} sorting rules.`);
  };

  const handleResetDefaultRules = () => {
    setRules(DEFAULT_RULES);
    showToast('Reset sorting rules to defaults.');
  };

  const handleCopyLog = () => {
    navigator.clipboard.writeText(JSON.stringify(moveLogs, null, 2));
    setCopiedLog(true);
    setTimeout(() => setCopiedLog(false), 1800);
  };

  const folderInputProps = {
    webkitdirectory: 'true',
    directory: '',
  } as React.InputHTMLAttributes<HTMLInputElement>;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-indigo-500/30">
      {/* Hidden Folder Input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={handleFolderChange}
        className="hidden"
        {...folderInputProps}
      />

      {/* Top Window Bar */}
      <header className="h-14 border-b border-slate-800/80 bg-slate-900/90 backdrop-blur px-4 flex items-center justify-between gap-4 shrink-0 relative z-30">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-cyan-500 flex items-center justify-center shadow-lg shadow-indigo-500/20">
            <HardDrive className="w-4 h-4 text-white" />
          </div>
          <div ref={folderMenuRef} className="relative">
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight text-white">SortForge</h1>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-indigo-300 border border-slate-700">
                TAURI READY
              </span>
            </div>
            <button
              type="button"
              onClick={() => setFolderMenuOpen((o) => !o)}
              aria-expanded={folderMenuOpen}
              aria-label="Switch active or recent Windows folder"
              className="flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-slate-200 transition cursor-pointer max-w-[230px] sm:max-w-xs"
            >
              <span className="truncate">{baseDir}</span>
              <ChevronDown className="w-3 h-3 shrink-0" />
            </button>

            {folderMenuOpen && (
              <div className="absolute left-0 mt-1.5 w-72 rounded-xl bg-slate-900 border border-slate-700/90 shadow-xl p-2 space-y-2 z-50">
                <div>
                  <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                    Windows Quick Folders
                  </div>
                  {commonFolders.map((cf) => (
                    <button
                      key={cf.path}
                      type="button"
                      onClick={() => handleSelectFolderPath(cf.path)}
                      className={`w-full text-left px-2 py-1.5 rounded-lg text-xs flex items-center justify-between transition cursor-pointer ${
                        baseDir === cf.path
                          ? 'bg-indigo-500/15 text-indigo-300'
                          : 'text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      <span className="font-medium">{cf.label}</span>
                      <span className="text-[10px] font-mono text-slate-500 truncate max-w-[165px]">
                        {cf.path}
                      </span>
                    </button>
                  ))}
                </div>
                {recentFolders.length > 0 && (
                  <div className="border-t border-slate-800 pt-1.5">
                    <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                      Recent Folders
                    </div>
                    {recentFolders.map((rf) => (
                      <button
                        key={rf}
                        type="button"
                        onClick={() => handleSelectFolderPath(rf)}
                        className="w-full text-left px-2 py-1.5 rounded-lg text-[11px] font-mono text-slate-400 hover:text-slate-200 hover:bg-slate-800 truncate transition cursor-pointer"
                      >
                        {rf}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handlePickFolder}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
            <span className="hidden sm:inline">Pick Folder</span>
          </button>

          <button
            type="button"
            onClick={() => setUnzipOpen(true)}
            aria-label="Undo layered zips and archives"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
          >
            <FolderArchive className="w-3.5 h-3.5 text-cyan-400" />
            <span className="hidden sm:inline">Undo Zips</span>
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Open Settings"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5 text-slate-300" />
            <span className="hidden sm:inline">Settings</span>
          </button>

          <button
            type="button"
            onClick={handleLoadSample}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm shadow-indigo-500/25 transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Load Sample Windows Folder</span>
            <span className="sm:hidden">Sample</span>
          </button>
        </div>
      </header>

      {/* Main Body */}
      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
        {/* Left Sidebar */}
        <aside className="w-full lg:w-72 border-b lg:border-b-0 lg:border-r border-slate-800/80 bg-slate-900/50 p-4 flex flex-col justify-between gap-5 shrink-0">
          <div className="space-y-4">
            {/* Navigation */}
            <nav className="grid grid-cols-2 lg:grid-cols-1 gap-1.5" aria-label="Workspace Views">
              {(
                [
                  { id: 'preview', label: 'Dry-Run Preview', icon: Table, badge: files.length },
                  {
                    id: 'tree',
                    label: 'Virtual Folder Tree',
                    icon: ListTree,
                    badge: Object.values(sortedTree).reduce((a, b) => a + b.length, 0),
                  },
                  {
                    id: 'rules',
                    label: 'Sorting Rules',
                    icon: Sliders,
                    badge: rules.filter((r) => r.enabled).length,
                  },
                  { id: 'log', label: 'Move Log (JSON)', icon: FileJson, badge: moveLogs.length },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                      active
                        ? 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/30'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 border border-transparent'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Icon className="w-4 h-4" />
                      {tab.label}
                    </span>
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${active ? 'bg-indigo-500/25 text-indigo-200' : 'bg-slate-800 text-slate-400'}`}
                    >
                      {tab.badge}
                    </span>
                  </button>
                );
              })}
            </nav>

            {/* AI Classification Toggle */}
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                  AI Content Classifier
                </div>
                {aiMode !== 'off' && files.length > 0 && !isClassifyingAi && (
                  <button
                    type="button"
                    onClick={() => setAiRunCounter((c) => c + 1)}
                    className="text-[10px] font-medium text-indigo-400 hover:text-indigo-300 transition cursor-pointer"
                  >
                    {aiError ? 'Retry' : 'Re-run'}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'off', label: 'Rules' },
                    { id: 'gemini', label: 'Gemini' },
                    { id: 'ollama', label: 'Ollama' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setAiMode(opt.id)}
                    className={`py-1.5 rounded-md text-[11px] font-medium transition cursor-pointer ${
                      aiMode === opt.id
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {aiMode === 'ollama' && (
                <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                  <input
                    type="text"
                    aria-label="Ollama endpoint URL"
                    value={ollamaConfig.endpoint}
                    onChange={(e) =>
                      setOllamaConfig((c) => ({ ...c, endpoint: e.target.value }))
                    }
                    placeholder="http://localhost:11434"
                    className="bg-slate-950 border border-slate-800 rounded px-2 py-1 text-[10px] font-mono text-slate-300 focus:outline-none focus:border-indigo-500"
                  />
                  <input
                    type="text"
                    aria-label="Ollama model name"
                    value={ollamaConfig.model}
                    onChange={(e) =>
                      setOllamaConfig((c) => ({ ...c, model: e.target.value }))
                    }
                    placeholder="llama3.2"
                    className="bg-slate-950 border border-slate-800 rounded px-2 py-1 text-[10px] font-mono text-slate-300 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              )}

              <div className="text-[11px] text-slate-500 leading-relaxed">
                {aiMode === 'off' && 'Deterministic keyword & PE metadata matching.'}
                {aiMode !== 'off' && isClassifyingAi && (
                  <span className="inline-flex items-center gap-1.5 text-indigo-300">
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                    Classifying via{' '}
                    {aiMode === 'gemini'
                      ? `Gemini (${appSettings.geminiModel})`
                      : `Ollama (${ollamaConfig.model})`}
                    ...
                  </span>
                )}
                {aiMode !== 'off' && !isClassifyingAi && aiError && (
                  <span className="text-amber-300">{aiError}</span>
                )}
                {aiMode === 'gemini' && !isClassifyingAi && !aiError && (
                  <span>
                    Live Gemini ({appSettings.geminiModel}) filename, snippet &amp; PE metadata
                    classification enabled.
                  </span>
                )}
                {aiMode === 'ollama' && !isClassifyingAi && !aiError && (
                  <span>
                    Local Ollama ({ollamaConfig.model}) offline JSON classification enabled.
                  </span>
                )}
              </div>
            </div>

            {/* Zipping & Safety Controls */}
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
                <Archive className="w-3.5 h-3.5 text-cyan-400" />
                Zipping &amp; Safety Controls
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Conflict Handling</span>
                <select
                  value={conflictMode}
                  onChange={(e) => setConflictMode(e.target.value as ConflictMode)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  <option value="Rename">Rename (_copy)</option>
                  <option value="Skip">Skip Existing</option>
                  <option value="Overwrite">Overwrite</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Compression Format</span>
                <select
                  value={appSettings.archiveFormat}
                  onChange={(e) =>
                    setAppSettings((s) => ({
                      ...s,
                      archiveFormat: e.target.value as ArchiveFormat,
                    }))
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  {ARCHIVE_FORMAT_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer pt-0.5">
                <span>Zip sorted subfolders</span>
                <input
                  type="checkbox"
                  checked={zipSubfolders}
                  onChange={(e) => setZipSubfolders(e.target.checked)}
                  className="accent-indigo-500 w-4 h-4 rounded"
                />
              </label>

              <label className="flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer">
                <span>Zip individual .exe files</span>
                <input
                  type="checkbox"
                  checked={zipIndividualExe}
                  onChange={(e) => setZipIndividualExe(e.target.checked)}
                  className="accent-indigo-500 w-4 h-4 rounded"
                />
              </label>
            </div>

            {/* Watch Folder / Auto-Sort */}
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
                  <Radio
                    className={`w-3.5 h-3.5 ${watchEnabled ? 'text-emerald-400' : 'text-slate-500'}`}
                  />
                  Watch Folder
                </div>
                <input
                  type="checkbox"
                  aria-label="Enable Watch Folder mode"
                  checked={watchEnabled}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setWatchEnabled(next);
                    showToast(
                      next
                        ? `Watching ${baseDir} (${watchBehavior === 'auto' ? 'Auto-sort' : 'Queue for approval'}).`
                        : 'Folder watcher stopped.',
                    );
                  }}
                  className="accent-emerald-500 w-4 h-4 rounded cursor-pointer"
                />
              </div>

              {watchEnabled && (
                <div className="space-y-2">
                  <select
                    aria-label="Watch folder behavior"
                    value={watchBehavior}
                    onChange={(e) => setWatchBehavior(e.target.value as WatchModeBehavior)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-200 focus:outline-none focus:border-emerald-500"
                  >
                    <option value="queue">Queue new files for approval</option>
                    <option value="auto">Auto-sort immediately</option>
                  </select>

                  {!isTauriRuntime() && (
                    <button
                      type="button"
                      onClick={handleSimulateIncomingWatchFile}
                      className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 transition cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      Simulate Incoming File
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Primary Actions */}
          <div className="space-y-2 pt-2 border-t border-slate-800/80">
            <button
              type="button"
              onClick={handleExecuteSort}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-900/30 transition cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Execute Sort ({activeMoveCount})
            </button>

            <button
              type="button"
              onClick={handleUndoLastBatch}
              disabled={moveLogs.length === 0}
              className={`w-full flex items-center justify-center gap-2 py-2 px-4 rounded-xl text-xs font-medium border transition ${
                moveLogs.length > 0
                  ? 'bg-slate-800 hover:bg-slate-700 text-amber-300 border-slate-700 cursor-pointer'
                  : 'bg-slate-900 text-slate-600 border-slate-800 cursor-not-allowed'
              }`}
            >
              <Undo2 className="w-3.5 h-3.5" />
              Undo Last Batch{moveLogs.length > 1 ? ` (${moveLogs.length})` : ''}
            </button>
          </div>
        </aside>

        {/* Main Content Workspace */}
        <main className="flex-1 flex flex-col overflow-hidden bg-slate-950">
          {/* Toast Banner */}
          {toast && (
            <div
              role="status"
              className={`mx-4 mt-4 px-3.5 py-2.5 rounded-lg border text-xs flex items-center gap-2 ${
                toast.tone === 'warn'
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              }`}
            >
              {toast.tone === 'warn' ? (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span>{toast.message}</span>
            </div>
          )}

          {activeTab === 'preview' && (
            <PreviewTab
              filesCount={files.length}
              dryRunPlan={dryRunPlan}
              rules={rules}
              summary={preFlightSummary}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              aiMode={aiMode}
              isClassifyingAi={isClassifyingAi}
              zipSubfolders={zipSubfolders}
              zipIndividualExe={zipIndividualExe}
              onToggleExclude={toggleExclude}
              onToggleSelectAll={handleToggleSelectAll}
              onSetManualOverride={handleSetManualOverride}
              onLoadSample={handleLoadSample}
            />
          )}

          {activeTab === 'tree' && (
            <TreeTab
              baseDir={baseDir}
              sortedTree={sortedTree}
              expandedFolders={expandedFolders}
              onToggleFolder={(folder, currentlyOpen) =>
                setExpandedFolders((p) => ({ ...p, [folder]: !currentlyOpen }))
              }
              onOpenFolder={async (relativeFolder) => {
                const target = relativeFolder
                  ? `${baseDir.replace(/[\\/]+$/, '')}\\${relativeFolder.replace(/\//g, '\\')}`
                  : baseDir;
                if (!isTauriRuntime()) {
                  showToast(`Desktop app opens ${target} in File Explorer.`, 'warn');
                  return;
                }
                try {
                  await fileEngine.openFolder(target);
                } catch (err) {
                  showToast(
                    err instanceof Error ? err.message : `Failed to open ${target}.`,
                    'warn',
                  );
                }
              }}
            />
          )}

          {activeTab === 'rules' && (
            <RulesTab
              rules={rules}
              onAddRule={handleAddRule}
              onToggleRule={handleToggleRule}
              onDeleteRule={handleDeleteRule}
              onImportRules={handleImportRules}
              onResetDefaults={handleResetDefaultRules}
              onNotify={showToast}
            />
          )}

          {activeTab === 'log' && (
            <LogTab moveLogs={moveLogs} copiedLog={copiedLog} onCopyLog={handleCopyLog} />
          )}
        </main>
      </div>

      {/* Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        appSettings={appSettings}
        onUpdateAppSettings={setAppSettings}
        aiMode={aiMode}
        onChangeAiMode={setAiMode}
        ollamaConfig={ollamaConfig}
        onUpdateOllamaConfig={setOllamaConfig}
        conflictMode={conflictMode}
        onChangeConflictMode={setConflictMode}
        zipSubfolders={zipSubfolders}
        onChangeZipSubfolders={setZipSubfolders}
        zipIndividualExe={zipIndividualExe}
        onChangeZipIndividualExe={setZipIndividualExe}
        watchEnabled={watchEnabled}
        onChangeWatchEnabled={setWatchEnabled}
        watchBehavior={watchBehavior}
        onChangeWatchBehavior={setWatchBehavior}
        recentFolderCount={recentFolders.length}
        onClearRecentFolders={() => {
          fileEngine.clearRecentFolders();
          setRecentFolders([]);
          showToast('Cleared recent folders list.');
        }}
        onResetRules={handleResetDefaultRules}
        onNotify={showToast}
      />

      {/* Undo Layered Zips Modal */}
      <UnzipFolderModal
        open={unzipOpen}
        onClose={() => setUnzipOpen(false)}
        defaultFolder={baseDir}
        onCompleted={async (folderPath, res) => {
          showToast(
            `Restored ${res.restoredFiles} file${res.restoredFiles !== 1 ? 's' : ''} from ${res.archivesProcessed} archive${res.archivesProcessed !== 1 ? 's' : ''} (${res.maxDepthReached} layer${res.maxDepthReached !== 1 ? 's' : ''}).`,
          );
          if (isTauriRuntime()) {
            try {
              const rescanned = await fileEngine.scanFolder(folderPath);
              setBaseDir(folderPath);
              setFiles(rescanned);
              recordRecentFolder(folderPath);
            } catch {
              // Ignore scan error after extraction
            }
          }
        }}
        onNotify={showToast}
      />
    </div>
  );
}
