import React, { useState, useMemo, useRef } from 'react';
import {
  FolderOpen,
  FileText,
  FileCode,
  Shield,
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
  Search,
  ChevronRight,
  ChevronDown,
  Plus,
  Trash2,
  Copy,
  Check,
  Terminal,
  HardDrive,
  Lock,
  Gamepad2,
  Wrench,
  Briefcase,
  DollarSign,
  User,
  BookOpen,
  RefreshCw,
} from 'lucide-react';

// ============================================================================
// ISOLATED SERVICE MODULE: src/services/fileEngine.ts
// ----------------------------------------------------------------------------
// All filesystem scanning, PE metadata extraction, zipping, moving, and undo
// logging are isolated here. To migrate to Tauri, replace each mock function
// body with `await invoke('command_name', { ... })`.
// ============================================================================
const fileEngine = {
  /**
   * Simulates scanning a Windows folder via Tauri:
   * `return invoke<ScannedFile[]>('scan_folder', { path });`
   */
  async loadSampleWindowsFolder() {
    return [
      {
        id: 'f-01',
        name: 'Q4_2026_Tax_Return_Draft.pdf',
        ext: '.pdf',
        size: '1.4 MB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'document',
        snippet: 'Form 1040 U.S. Individual Income Tax Return — Total taxable income, W-2 wages, and quarterly estimated payments.',
        peMetadata: null,
      },
      {
        id: 'f-02',
        name: 'WireGuard-Setup-0.5.3.exe',
        ext: '.exe',
        size: '18.2 MB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: 'WireGuard VPN Installer',
          ProductName: 'WireGuard',
          CompanyName: 'WireGuard LLC',
          FileVersion: '0.5.3.0',
        },
      },
      {
        id: 'f-03',
        name: 'Product_Roadmap_2027.docx',
        ext: '.docx',
        size: '842 KB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'document',
        snippet: 'Q1-Q4 Engineering OKRs, sprint velocity targets, enterprise SSO rollout, and stakeholder review milestones.',
        peMetadata: null,
      },
      {
        id: 'f-04',
        name: 'Bitwarden-Installer-2026.11.exe',
        ext: '.exe',
        size: '94.6 MB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: 'Bitwarden Password Manager Setup',
          ProductName: 'Bitwarden',
          CompanyName: 'Bitwarden Inc.',
          FileVersion: '2026.11.1',
        },
      },
      {
        id: 'f-05',
        name: 'Home_Budget_Spreadsheet_Notes.txt',
        ext: '.txt',
        size: '12 KB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'document',
        snippet: 'Monthly rent, utilities, grocery receipts, and high-yield savings transfer schedule.',
        peMetadata: null,
      },
      {
        id: 'f-06',
        name: 'SteamSetup.exe',
        ext: '.exe',
        size: '2.3 MB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: 'Steam Client Bootstrapper',
          ProductName: 'Steam',
          CompanyName: 'Valve Corporation',
          FileVersion: '2.10.91.91',
        },
      },
      {
        id: 'f-07',
        name: 'Rust_Async_Patterns_CheatSheet.md',
        ext: '.md',
        size: '28 KB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'document',
        snippet: '# Tokio Runtime Reference — spawn, select!, channels, and Pin/Unpin lifetime notes.',
        peMetadata: null,
      },
      {
        id: 'f-08',
        name: '7z2408-x64.exe',
        ext: '.exe',
        size: '1.6 MB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: '7-Zip Installer',
          ProductName: '7-Zip',
          CompanyName: 'Igor Pavlov',
          FileVersion: '24.08',
        },
      },
      {
        id: 'f-09',
        name: 'Medical_Insurance_Card_Scan.pdf',
        ext: '.pdf',
        size: '410 KB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'document',
        snippet: 'Member ID, copay schedule, primary care physician contact, and family health plan summary.',
        peMetadata: null,
      },
      {
        id: 'f-10',
        name: 'Notion_Setup_3.14.0.exe',
        ext: '.exe',
        size: '112.4 MB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: 'Notion Desktop App Installer',
          ProductName: 'Notion',
          CompanyName: 'Notion Labs, Inc.',
          FileVersion: '3.14.0',
        },
      },
      {
        id: 'f-11',
        name: 'Invoice_8842_Acme_Corp.pdf',
        ext: '.pdf',
        size: '215 KB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'document',
        snippet: 'Net-30 Invoice for consulting services rendered. Total due: $4,250.00. ACH routing details attached.',
        peMetadata: null,
      },
      {
        id: 'f-12',
        name: 'Malwarebytes-Setup-5.2.exe',
        ext: '.exe',
        size: '4.1 MB',
        currentPath: 'C:\\Users\\Alex\\Downloads',
        type: 'executable',
        snippet: null,
        peMetadata: {
          FileDescription: 'Malwarebytes Anti-Malware Installer',
          ProductName: 'Malwarebytes',
          CompanyName: 'Malwarebytes Inc.',
          FileVersion: '5.2.1.148',
        },
      },
    ];
  },

  /**
   * Simulates scanning a user-selected directory via browser file input.
   * In Tauri, pass the native folder path to `invoke('scan_folder', { path })`.
   */
  async scanBrowserFileList(fileList) {
    const arr = Array.from(fileList || []);
    return arr.slice(0, 40).map((f, idx) => {
      const ext = f.name.includes('.') ? '.' + f.name.split('.').pop().toLowerCase() : '';
      const isExe = ext === '.exe' || ext === '.msi';
      const kb = Math.max(1, Math.round(f.size / 1024));
      return {
        id: `u-${idx}-${f.name}`,
        name: f.name,
        ext,
        size: kb > 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`,
        currentPath: 'C:\\Users\\Alex\\SelectedFolder',
        type: isExe ? 'executable' : 'document',
        snippet: isExe ? null : `Local file detected (${ext || 'unknown'}). Ready for content analysis.`,
        peMetadata: isExe
          ? {
              FileDescription: `${f.name.replace(/\.[^/.]+$/, '')} Installer`,
              ProductName: f.name.replace(/\.[^/.]+$/, ''),
              CompanyName: 'Unknown Publisher (Mock PE)',
              FileVersion: '1.0.0',
            }
          : null,
      };
    });
  },

  /**
   * Classifies a single file using local keyword rules and optional AI mode.
   * In Tauri, this can call a Rust command or local Ollama/Gemini endpoint.
   */
  classifyFile(file, rules, aiMode) {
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

    for (const rule of matchingRules) {
      if (rule.keywords.some((kw) => haystack.includes(kw.toLowerCase().trim()))) {
        const prefix = file.type === 'executable' ? 'Executables' : 'Documents';
        return {
          destination: `${prefix}/${rule.category}`,
          reason: aiMode !== 'off' ? `${aiMode === 'gemini' ? 'Gemini AI' : 'Ollama'} + Rule "${rule.category}"` : `Keyword match (${rule.category})`,
        };
      }
    }

    // Fallback category
    return {
      destination: file.type === 'executable' ? 'Executables/Utilities' : 'Documents/Reference',
      reason: aiMode !== 'off' ? `${aiMode === 'gemini' ? 'Gemini AI' : 'Ollama'} fallback classification` : 'Default fallback rule',
    };
  },

  /**
   * Builds the Dry-Run plan, detecting conflicts against existing files in target folders.
   */
  buildDryRunPlan(files, rules, aiMode, conflictMode, excludedIds, existingTreePaths) {
    const seenTargets = new Set(existingTreePaths);

    return files.map((file) => {
      const { destination, reason } = this.classifyFile(file, rules, aiMode);
      const targetFullPath = `${destination}/${file.name}`;
      const isExcluded = excludedIds.has(file.id);

      let status = 'Move';
      let finalName = file.name;

      if (isExcluded) {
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

      if (!isExcluded && status !== 'Skip') {
        seenTargets.add(`${destination}/${finalName}`);
      }

      return {
        ...file,
        destination,
        finalName,
        reason,
        status,
        excluded: isExcluded,
      };
    });
  },

  /**
   * Executes the sort batch, simulating file moves & zipping.
   * In Tauri: `return invoke<BatchLog>('execute_sort_batch', { plan, options });`
   */
  executeBatch(plan, { zipSubfolders, zipIndividualExe, baseDir }) {
    const batchId = `batch-${Date.now()}`;
    const timestamp = new Date().toISOString();
    const operations = [];

    for (const item of plan) {
      if (item.excluded || item.status === 'Skip') continue;

      const shouldZipFile = zipIndividualExe && item.type === 'executable';
      const outputFileName = shouldZipFile ? `${item.finalName}.zip` : item.finalName;
      const destFolder = zipSubfolders ? `${item.destination}.zip` : item.destination;

      operations.push({
        fileId: item.id,
        originalName: item.name,
        sourcePath: `${baseDir}\\${item.name}`,
        destinationFolder: destFolder,
        destinationPath: `${baseDir}\\${destFolder.replace(/\//g, '\\')}\\${outputFileName}`,
        action: item.status.toUpperCase(),
        zipped: shouldZipFile || zipSubfolders,
      });
    }

    return {
      batchId,
      timestamp,
      totalMoved: operations.length,
      zipSubfolders,
      zipIndividualExe,
      operations,
    };
  },

  /**
   * Simulates undoing the last batch using the JSON move log.
   * In Tauri: `return invoke('undo_batch', { batchLog });`
   */
  undoBatch(lastBatch) {
    return {
      undoneBatchId: lastBatch.batchId,
      revertedCount: lastBatch.operations.length,
      timestamp: new Date().toISOString(),
    };
  },
};

// ============================================================================
// DEFAULT SORTING RULES
// ============================================================================
const DEFAULT_RULES = [
  // Document Rules
  { id: 'r-fin', kind: 'document', category: 'Finance', keywords: ['tax', '1040', 'invoice', 'budget', 'rent', 'ach', 'receipt'], enabled: true },
  { id: 'r-work', kind: 'document', category: 'Work', keywords: ['roadmap', 'okr', 'sprint', 'consulting', 'meeting', 'proposal'], enabled: true },
  { id: 'r-per', kind: 'document', category: 'Personal', keywords: ['medical', 'insurance', 'health', 'copay', 'passport', 'lease'], enabled: true },
  { id: 'r-ref', kind: 'document', category: 'Reference', keywords: ['cheatsheet', 'tokio', 'rust', 'guide', 'manual', 'docs'], enabled: true },
  // Executable Rules
  { id: 'r-sec', kind: 'executable', category: 'Security', keywords: ['malwarebytes', 'bitwarden', 'password', 'antivirus', 'defender', '1password'], enabled: true },
  { id: 'r-priv', kind: 'executable', category: 'Privacy', keywords: ['wireguard', 'vpn', 'tor', 'proton', 'mullvad', 'privacy'], enabled: true },
  { id: 'r-game', kind: 'executable', category: 'Games', keywords: ['steam', 'valve', 'epic', 'gog', 'battle.net', 'game'], enabled: true },
  { id: 'r-prod', kind: 'executable', category: 'Productivity', keywords: ['notion', 'obsidian', 'slack', 'zoom', 'office', 'vscode'], enabled: true },
  { id: 'r-util', kind: 'executable', category: 'Utilities', keywords: ['7-zip', '7z', 'winrar', 'rufus', 'powertoys', 'driver'], enabled: true },
];

// ============================================================================
// MAIN APP COMPONENT
// ============================================================================
export default function App() {
  const fileInputRef = useRef(null);

  const [activeTab, setActiveTab] = useState('preview'); // preview | tree | rules | log
  const [baseDir] = useState('C:\\Users\\Alex\\Downloads');
  const [files, setFiles] = useState([]);
  const [excludedIds, setExcludedIds] = useState(new Set());
  const [rules, setRules] = useState(DEFAULT_RULES);
  const [searchQuery, setSearchQuery] = useState('');

  // Settings & Safety Controls
  const [aiMode, setAiMode] = useState('off'); // off | gemini | ollama
  const [conflictMode, setConflictMode] = useState('Rename'); // Rename | Skip | Overwrite
  const [zipSubfolders, setZipSubfolders] = useState(false);
  const [zipIndividualExe, setZipIndividualExe] = useState(false);

  // Virtual Folder Tree & Undo Log
  const [sortedTree, setSortedTree] = useState({});
  const [moveLogs, setMoveLogs] = useState([]);
  const [expandedFolders, setExpandedFolders] = useState({
    Documents: true,
    Executables: true,
  });

  // UI Feedback
  const [toast, setToast] = useState(null);
  const [copiedLog, setCopiedLog] = useState(false);

  // New Rule Form
  const [newRuleKind, setNewRuleKind] = useState('document');
  const [newRuleCategory, setNewRuleCategory] = useState('');
  const [newRuleKeywords, setNewRuleKeywords] = useState('');

  const showToast = (message, tone = 'success') => {
    setToast({ message, tone });
    setTimeout(() => setToast(null), 3200);
  };

  // Load sample realistic Windows folder
  const handleLoadSample = async () => {
    const sample = await fileEngine.loadSampleWindowsFolder();
    setFiles(sample);
    setExcludedIds(new Set());
    showToast(`Loaded ${sample.length} sample files with PE metadata & snippets.`);
  };

  // Handle native browser folder picker
  const handleFolderChange = async (e) => {
    if (!e.target.files?.length) return;
    const scanned = await fileEngine.scanBrowserFileList(e.target.files);
    setFiles(scanned);
    setExcludedIds(new Set());
    showToast(`Scanned ${scanned.length} files from selected folder.`);
  };

  // Compute existing paths in the virtual tree for conflict detection
  const existingTreePaths = useMemo(() => {
    const paths = new Set();
    Object.entries(sortedTree).forEach(([folder, items]) => {
      items.forEach((it) => paths.add(`${folder}/${it.name}`));
    });
    return paths;
  }, [sortedTree]);

  // Build dry-run plan
  const dryRunPlan = useMemo(() => {
    return fileEngine.buildDryRunPlan(
      files,
      rules,
      aiMode,
      conflictMode,
      excludedIds,
      existingTreePaths
    );
  }, [files, rules, aiMode, conflictMode, excludedIds, existingTreePaths]);

  const filteredPlan = useMemo(() => {
    if (!searchQuery.trim()) return dryRunPlan;
    const q = searchQuery.toLowerCase();
    return dryRunPlan.filter(
      (f) =>
        f.name.toLowerCase().includes(q) ||
        f.destination.toLowerCase().includes(q) ||
        (f.snippet && f.snippet.toLowerCase().includes(q)) ||
        (f.peMetadata?.ProductName && f.peMetadata.ProductName.toLowerCase().includes(q)) ||
        (f.peMetadata?.CompanyName && f.peMetadata.CompanyName.toLowerCase().includes(q))
    );
  }, [dryRunPlan, searchQuery]);

  const activeMoveCount = dryRunPlan.filter((i) => !i.excluded && i.status !== 'Skip').length;

  const toggleExclude = (id) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExecuteSort = () => {
    if (activeMoveCount === 0) {
      showToast('No files queued to move. Load a folder or uncheck exclusions.', 'warn');
      return;
    }

    const batchLog = fileEngine.executeBatch(dryRunPlan, {
      zipSubfolders,
      zipIndividualExe,
      baseDir,
    });

    // Update virtual folder tree
    setSortedTree((prev) => {
      const next = { ...prev };
      batchLog.operations.forEach((op) => {
        const folder = op.destinationFolder;
        if (!next[folder]) next[folder] = [];
        const finalFileName = op.destinationPath.split('\\').pop();
        next[folder] = [
          ...next[folder],
          { name: finalFileName, zipped: op.zipped, batchId: batchLog.batchId },
        ];
      });
      return next;
    });

    // Save undo log
    setMoveLogs((prev) => [batchLog, ...prev]);

    // Remove moved files from incoming queue
    const movedIds = new Set(batchLog.operations.map((o) => o.fileId));
    setFiles((prev) => prev.filter((f) => !movedIds.has(f.id)));
    setExcludedIds(new Set());

    showToast(`Executed ${batchLog.totalMoved} file operations. Undo log recorded.`);
    setActiveTab('tree');
  };

  const handleUndoLastBatch = async () => {
    if (moveLogs.length === 0) {
      showToast('No previous batch available to undo.', 'warn');
      return;
    }

    const [latest, ...rest] = moveLogs;
    fileEngine.undoBatch(latest);

    // Restore files back to incoming queue by reloading matching sample entries or creating stubs
    const sample = await fileEngine.loadSampleWindowsFolder();
    const sampleMap = new Map(sample.map((s) => [s.id, s]));

    const restored = latest.operations.map((op) => {
      if (sampleMap.has(op.fileId)) return sampleMap.get(op.fileId);
      return {
        id: op.fileId,
        name: op.originalName,
        ext: op.originalName.includes('.') ? '.' + op.originalName.split('.').pop() : '',
        size: 'Restored',
        currentPath: baseDir,
        type: op.originalName.toLowerCase().endsWith('.exe') ? 'executable' : 'document',
        snippet: 'Restored from undo batch log.',
        peMetadata: null,
      };
    });

    setFiles((prev) => [...restored, ...prev]);

    // Remove items belonging to latest batch from virtual folder tree
    setSortedTree((prev) => {
      const next = {};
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

  const handleAddRule = (e) => {
    e.preventDefault();
    if (!newRuleCategory.trim() || !newRuleKeywords.trim()) return;
    const rule = {
      id: `r-custom-${Date.now()}`,
      kind: newRuleKind,
      category: newRuleCategory.trim(),
      keywords: newRuleKeywords.split(',').map((k) => k.trim()).filter(Boolean),
      enabled: true,
    };
    setRules((prev) => [rule, ...prev]);
    setNewRuleCategory('');
    setNewRuleKeywords('');
    showToast(`Added rule "${rule.category}" (${rule.kind}).`);
  };

  const handleCopyLog = () => {
    navigator.clipboard.writeText(JSON.stringify(moveLogs, null, 2));
    setCopiedLog(true);
    setTimeout(() => setCopiedLog(false), 1800);
  };

  const getCategoryIcon = (dest) => {
    if (dest.includes('Security')) return <Shield className="w-3.5 h-3.5 text-emerald-400" />;
    if (dest.includes('Privacy')) return <Lock className="w-3.5 h-3.5 text-cyan-400" />;
    if (dest.includes('Games')) return <Gamepad2 className="w-3.5 h-3.5 text-purple-400" />;
    if (dest.includes('Productivity')) return <Briefcase className="w-3.5 h-3.5 text-blue-400" />;
    if (dest.includes('Utilities')) return <Wrench className="w-3.5 h-3.5 text-amber-400" />;
    if (dest.includes('Finance')) return <DollarSign className="w-3.5 h-3.5 text-emerald-400" />;
    if (dest.includes('Work')) return <Briefcase className="w-3.5 h-3.5 text-indigo-400" />;
    if (dest.includes('Personal')) return <User className="w-3.5 h-3.5 text-pink-400" />;
    return <BookOpen className="w-3.5 h-3.5 text-slate-300" />;
  };

  const statusBadge = (status) => {
    const styles = {
      Move: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      Rename: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      Skip: 'bg-slate-500/20 text-slate-300 border-slate-500/30',
      Overwrite: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      Excluded: 'bg-slate-800 text-slate-500 border-slate-700',
    };
    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium border ${styles[status] || styles.Move}`}>
        {status}
      </span>
    );
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-indigo-500/30">
      {/* Hidden Folder Input */}
      <input
        ref={fileInputRef}
        type="file"
        webkitdirectory="true"
        directory=""
        multiple
        onChange={handleFolderChange}
        className="hidden"
      />

      {/* Top Window Bar */}
      <header className="h-14 border-b border-slate-800/80 bg-slate-900/90 backdrop-blur px-4 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-cyan-500 flex items-center justify-center shadow-lg shadow-indigo-500/20">
            <HardDrive className="w-4 h-4 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight text-white">SortForge</h1>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-indigo-300 border border-slate-700">
                TAURI READY
              </span>
            </div>
            <p className="text-[11px] font-mono text-slate-400 truncate max-w-[220px] sm:max-w-xs">
              {baseDir}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
            <span className="hidden sm:inline">Pick Folder</span>
          </button>

          <button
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
        <aside className="w-full lg:w-72 border-b lg:border-b-0 lg:border-r border-slate-800/80 bg-slate-900/50 p-4 flex flex-col justify-between gap-6 shrink-0">
          <div className="space-y-6">
            {/* Navigation */}
            <nav className="grid grid-cols-2 lg:grid-cols-1 gap-1.5">
              {[
                { id: 'preview', label: 'Dry-Run Preview', icon: Table, badge: files.length },
                { id: 'tree', label: 'Virtual Folder Tree', icon: ListTree, badge: Object.values(sortedTree).reduce((a, b) => a + b.length, 0) },
                { id: 'rules', label: 'Sorting Rules', icon: Sliders, badge: rules.filter((r) => r.enabled).length },
                { id: 'log', label: 'Move Log (JSON)', icon: FileJson, badge: moveLogs.length },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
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
                    <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${active ? 'bg-indigo-500/25 text-indigo-200' : 'bg-slate-800 text-slate-400'}`}>
                      {tab.badge}
                    </span>
                  </button>
                );
              })}
            </nav>

            {/* AI Classification Toggle */}
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
                <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                AI Content Classifier
              </div>
              <div className="grid grid-cols-3 gap-1">
                {[
                  { id: 'off', label: 'Rules' },
                  { id: 'gemini', label: 'Gemini' },
                  { id: 'ollama', label: 'Ollama' },
                ].map((opt) => (
                  <button
                    key={opt.id}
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
              <p className="text-[11px] text-slate-500 leading-relaxed">
                {aiMode === 'off' && 'Deterministic keyword & PE metadata matching.'}
                {aiMode === 'gemini' && 'Mock Gemini 2.5 Flash snippet + PE reasoning enabled.'}
                {aiMode === 'ollama' && 'Mock local Ollama (llama3.2) offline classification enabled.'}
              </p>
            </div>

            {/* Zipping & Safety Controls */}
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
                <Archive className="w-3.5 h-3.5 text-cyan-400" />
                Zipping & Safety Controls
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Conflict Handling</span>
                <select
                  value={conflictMode}
                  onChange={(e) => setConflictMode(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  <option value="Rename">Rename (_copy)</option>
                  <option value="Skip">Skip Existing</option>
                  <option value="Overwrite">Overwrite</option>
                </select>
              </label>

              <label className="flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer pt-1">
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
          </div>

          {/* Primary Actions */}
          <div className="space-y-2 pt-2 border-t border-slate-800/80">
            <button
              onClick={handleExecuteSort}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-900/30 transition cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Execute Sort ({activeMoveCount})
            </button>

            <button
              onClick={handleUndoLastBatch}
              disabled={moveLogs.length === 0}
              className={`w-full flex items-center justify-center gap-2 py-2 px-4 rounded-xl text-xs font-medium border transition ${
                moveLogs.length > 0
                  ? 'bg-slate-800 hover:bg-slate-700 text-amber-300 border-slate-700 cursor-pointer'
                  : 'bg-slate-900 text-slate-600 border-slate-800 cursor-not-allowed'
              }`}
            >
              <Undo2 className="w-3.5 h-3.5" />
              Undo Last Batch
            </button>
          </div>
        </aside>

        {/* Main Content Workspace */}
        <main className="flex-1 flex flex-col overflow-hidden bg-slate-950">
          {/* Toast Banner */}
          {toast && (
            <div
              className={`mx-4 mt-4 px-3.5 py-2.5 rounded-lg border text-xs flex items-center gap-2 ${
                toast.tone === 'warn'
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              }`}
            >
              {toast.tone === 'warn' ? <AlertTriangle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
              <span>{toast.message}</span>
            </div>
          )}

          {/* TAB 1: DRY-RUN PREVIEW TABLE */}
          {activeTab === 'preview' && (
            <div className="flex-1 flex flex-col p-4 overflow-hidden gap-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-white">Dry-Run Preview</h2>
                  <p className="text-xs text-slate-400">
                    Review detected content snippets, Windows PE metadata, and target folders before executing.
                  </p>
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter files or metadata..."
                    className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {files.length === 0 ? (
                <div className="flex-1 border border-dashed border-slate-800 rounded-2xl flex flex-col items-center justify-center p-8 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center mb-3">
                    <FolderOpen className="w-6 h-6 text-indigo-400" />
                  </div>
                  <h3 className="text-sm font-medium text-slate-200">No folder loaded</h3>
                  <p className="text-xs text-slate-500 max-w-sm mt-1 mb-4">
                    Click <strong className="text-slate-300">Load Sample Windows Folder</strong> to inspect realistic PDFs, DOCX, Markdown, and `.exe` installers with PE metadata.
                  </p>
                  <button
                    onClick={handleLoadSample}
                    className="px-4 py-2 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
                  >
                    Load Sample Windows Folder
                  </button>
                </div>
              ) : (
                <div className="flex-1 border border-slate-800 rounded-xl bg-slate-900/40 overflow-auto">
                  <table className="w-full text-left border-collapse min-w-[760px]">
                    <thead className="sticky top-0 bg-slate-900 border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="py-2.5 px-3 w-10 text-center">Keep</th>
                        <th className="py-2.5 px-3">File</th>
                        <th className="py-2.5 px-3">Detected Metadata / Snippet</th>
                        <th className="py-2.5 px-3">Destination Folder</th>
                        <th className="py-2.5 px-3 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 text-xs">
                      {filteredPlan.map((item) => (
                        <tr
                          key={item.id}
                          className={`hover:bg-slate-800/40 transition ${item.excluded ? 'opacity-45' : ''}`}
                        >
                          <td className="py-3 px-3 text-center">
                            <input
                              type="checkbox"
                              checked={!item.excluded}
                              onChange={() => toggleExclude(item.id)}
                              className="accent-indigo-500 w-4 h-4 rounded cursor-pointer"
                            />
                          </td>
                          <td className="py-3 px-3">
                            <div className="flex items-center gap-2.5">
                              {item.type === 'executable' ? (
                                <FileCode className="w-4 h-4 text-cyan-400 shrink-0" />
                              ) : (
                                <FileText className="w-4 h-4 text-indigo-400 shrink-0" />
                              )}
                              <div>
                                <div className="font-medium text-slate-200">{item.name}</div>
                                <div className="text-[11px] font-mono text-slate-500">{item.size}</div>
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
                                </div>
                                <p className="text-[11px] text-slate-400 truncate">
                                  {item.peMetadata.FileDescription}
                                </p>
                              </div>
                            ) : (
                              <p className="text-[11px] text-slate-400 line-clamp-2">{item.snippet}</p>
                            )}
                          </td>
                          <td className="py-3 px-3">
                            <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-slate-900 border border-slate-700/80 font-mono text-[11px] text-slate-200">
                              {getCategoryIcon(item.destination)}
                              <span>
                                {item.destination}
                                {zipSubfolders ? '.zip' : ''}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500 mt-0.5">{item.reason}</div>
                          </td>
                          <td className="py-3 px-3 text-right">
                            {statusBadge(item.status)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: VIRTUAL FOLDER TREE */}
          {activeTab === 'tree' && (
            <div className="flex-1 p-4 overflow-auto space-y-4">
              <div>
                <h2 className="text-base font-semibold text-white">Virtual Folder Tree</h2>
                <p className="text-xs text-slate-400">
                  Live preview of organized subfolders inside <span className="font-mono text-slate-300">{baseDir}</span>.
                </p>
              </div>

              {Object.keys(sortedTree).length === 0 ? (
                <div className="border border-dashed border-slate-800 rounded-2xl p-10 text-center text-xs text-slate-500">
                  No files have been sorted yet. Go to <strong className="text-slate-300">Dry-Run Preview</strong> and click <strong className="text-emerald-400">Execute Sort</strong>.
                </div>
              ) : (
                <div className="space-y-3">
                  {Object.entries(sortedTree).sort().map(([folder, items]) => {
                    const isOpen = expandedFolders[folder] !== false;
                    return (
                      <div key={folder} className="border border-slate-800 rounded-xl bg-slate-900/50 overflow-hidden">
                        <button
                          onClick={() => setExpandedFolders((p) => ({ ...p, [folder]: !isOpen }))}
                          className="w-full px-4 py-2.5 flex items-center justify-between hover:bg-slate-800/60 transition cursor-pointer"
                        >
                          <div className="flex items-center gap-2 text-xs font-mono text-slate-200">
                            {isOpen ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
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
                              <div key={idx} className="px-10 py-2 flex items-center justify-between text-xs">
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
          )}

          {/* TAB 3: SORTING RULES EDITOR */}
          {activeTab === 'rules' && (
            <div className="flex-1 p-4 overflow-auto space-y-5">
              <div>
                <h2 className="text-base font-semibold text-white">Customizable Keyword Rules</h2>
                <p className="text-xs text-slate-400">
                  Add or toggle rules used to classify documents and `.exe` PE metadata.
                </p>
              </div>

              {/* Add Rule Form */}
              <form onSubmit={handleAddRule} className="p-4 rounded-xl bg-slate-900 border border-slate-800 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Type</label>
                  <select
                    value={newRuleKind}
                    onChange={(e) => setNewRuleKind(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="document">Document</option>
                    <option value="executable">Executable (.exe)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Subcategory</label>
                  <input
                    type="text"
                    value={newRuleCategory}
                    onChange={(e) => setNewRuleCategory(e.target.value)}
                    placeholder="e.g. Media or Legal"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Keywords (comma-separated)</label>
                  <input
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
                  <div key={rule.id} className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 flex items-start justify-between gap-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        <span className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded ${
                          rule.kind === 'executable'
                            ? 'bg-cyan-500/15 text-cyan-300'
                            : 'bg-indigo-500/15 text-indigo-300'
                        }`}>
                          {rule.kind}
                        </span>
                        <span className="text-xs font-semibold text-slate-200">{rule.category}</span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {rule.keywords.map((kw, i) => (
                          <span key={i} className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                            {kw}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={() =>
                          setRules((prev) =>
                            prev.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r))
                          )
                        }
                        className="accent-indigo-500 w-4 h-4 cursor-pointer"
                      />
                      <button
                        onClick={() => setRules((prev) => prev.filter((r) => r.id !== rule.id))}
                        className="text-slate-500 hover:text-rose-400 transition cursor-pointer"
                        title="Delete rule"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 4: INSPECTABLE JSON MOVE LOG */}
          {activeTab === 'log' && (
            <div className="flex-1 p-4 flex flex-col gap-3 overflow-hidden">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-white">Inspectable JSON Move Log</h2>
                  <p className="text-xs text-slate-400">
                    Powers safe one-click undo. Ready to persist via Tauri <span className="font-mono text-slate-300">fs::write</span>.
                  </p>
                </div>
                <button
                  onClick={handleCopyLog}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
                >
                  {copiedLog ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedLog ? 'Copied' : 'Copy JSON'}
                </button>
              </div>

              <div className="flex-1 rounded-xl border border-slate-800 bg-slate-900/90 p-4 overflow-auto">
                <div className="flex items-center gap-2 text-[11px] font-mono text-slate-500 mb-2">
                  <Terminal className="w-3.5 h-3.5" />
                  sortforge_move_log.json
                </div>
                <pre className="text-xs font-mono text-emerald-300/90 leading-relaxed whitespace-pre-wrap">
                  {moveLogs.length > 0
                    ? JSON.stringify(moveLogs, null, 2)
                    : '// No batches executed yet.\n// Execute a sort batch to inspect the undo transaction log here.'}
                </pre>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}