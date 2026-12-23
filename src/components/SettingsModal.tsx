import React, { useEffect, useState } from 'react';
import {
  KeyRound,
  Eye,
  EyeOff,
  X,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Sparkles,
  Shield,
  Database,
  Trash2,
  RotateCcw,
  Settings as SettingsIcon,
  Globe,
  Radio,
} from 'lucide-react';
import {
  ARCHIVE_FORMAT_OPTIONS,
  DEFAULT_APP_SETTINGS,
  DEFAULT_OLLAMA_CONFIG,
  fileEngine,
  type AiMode,
  type AppSettings,
  type ArchiveFormat,
  type ConflictMode,
  type OllamaConfig,
  type ServerConfigStatus,
  type SubfolderMode,
  type WatchModeBehavior,
} from '../services/fileEngine';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  appSettings: AppSettings;
  onUpdateAppSettings: (next: AppSettings) => void;
  aiMode: AiMode;
  onChangeAiMode: (mode: AiMode) => void;
  ollamaConfig: OllamaConfig;
  onUpdateOllamaConfig: (next: OllamaConfig) => void;
  conflictMode: ConflictMode;
  onChangeConflictMode: (mode: ConflictMode) => void;
  zipSubfolders: boolean;
  onChangeZipSubfolders: (value: boolean) => void;
  zipIndividualExe: boolean;
  onChangeZipIndividualExe: (value: boolean) => void;
  watchEnabled: boolean;
  onChangeWatchEnabled: (value: boolean) => void;
  watchBehavior: WatchModeBehavior;
  onChangeWatchBehavior: (value: WatchModeBehavior) => void;
  recentFolderCount: number;
  onClearRecentFolders: () => void;
  onResetRules: () => void;
  onNotify: (message: string, tone?: 'success' | 'warn') => void;
}

type TestState =
  | { status: 'idle' }
  | { status: 'testing' }
  | { status: 'ok'; message: string }
  | { status: 'error'; message: string };

export function SettingsModal({
  open,
  onClose,
  appSettings,
  onUpdateAppSettings,
  aiMode,
  onChangeAiMode,
  ollamaConfig,
  onUpdateOllamaConfig,
  conflictMode,
  onChangeConflictMode,
  zipSubfolders,
  onChangeZipSubfolders,
  zipIndividualExe,
  onChangeZipIndividualExe,
  watchEnabled,
  onChangeWatchEnabled,
  watchBehavior,
  onChangeWatchBehavior,
  recentFolderCount,
  onClearRecentFolders,
  onResetRules,
  onNotify,
}: SettingsModalProps) {
  const [draftKey, setDraftKey] = useState(appSettings.geminiApiKey);
  const [draftModel, setDraftModel] = useState(appSettings.geminiModel);
  const [showKey, setShowKey] = useState(false);
  const [serverStatus, setServerStatus] = useState<ServerConfigStatus | null>(null);
  const [testState, setTestState] = useState<TestState>({ status: 'idle' });

  useEffect(() => {
    if (!open) return;
    setDraftKey(appSettings.geminiApiKey);
    setDraftModel(appSettings.geminiModel);
    setTestState({ status: 'idle' });

    let active = true;
    fileEngine.fetchServerConfigStatus().then((status) => {
      if (active) setServerStatus(status);
    });
    return () => {
      active = false;
    };
  }, [open, appSettings.geminiApiKey, appSettings.geminiModel]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const hasSavedKey = appSettings.geminiApiKey.trim().length > 0;
  const keyDirty =
    draftKey.trim() !== appSettings.geminiApiKey.trim() ||
    (draftModel.trim() || DEFAULT_APP_SETTINGS.geminiModel) !== appSettings.geminiModel;

  const handleSaveApiConfig = () => {
    const cleanedKey = draftKey.trim();
    const cleanedModel = draftModel.trim() || DEFAULT_APP_SETTINGS.geminiModel;
    onUpdateAppSettings({
      ...appSettings,
      geminiApiKey: cleanedKey,
      geminiModel: cleanedModel,
    });
    setTestState({ status: 'idle' });
    onNotify(
      cleanedKey
        ? 'Gemini API settings saved locally.'
        : 'Custom API key cleared; server .env key will be used when available.',
    );
  };

  const handleClearKey = () => {
    setDraftKey('');
    onUpdateAppSettings({
      ...appSettings,
      geminiApiKey: '',
    });
    setTestState({ status: 'idle' });
    onNotify('Gemini API key removed from local storage.');
  };

  const handleTestConnection = async () => {
    setTestState({ status: 'testing' });
    const result = await fileEngine.testGeminiConnection({
      apiKey: draftKey.trim(),
      model: draftModel.trim() || DEFAULT_APP_SETTINGS.geminiModel,
    });
    if (result.ok) {
      setTestState({
        status: 'ok',
        message: `Connected to Gemini (${result.model || draftModel.trim() || DEFAULT_APP_SETTINGS.geminiModel}).`,
      });
    } else {
      setTestState({
        status: 'error',
        message: result.error || 'Connection test failed.',
      });
    }
  };

  const handleResetAllSettings = () => {
    onUpdateAppSettings(DEFAULT_APP_SETTINGS);
    onUpdateOllamaConfig(DEFAULT_OLLAMA_CONFIG);
    onChangeAiMode('off');
    onChangeConflictMode('Rename');
    onChangeZipSubfolders(false);
    onChangeZipIndividualExe(false);
    onChangeWatchEnabled(false);
    onChangeWatchBehavior('queue');
    setDraftKey('');
    setDraftModel(DEFAULT_APP_SETTINGS.geminiModel);
    setTestState({ status: 'idle' });
    onNotify('All settings reset to defaults.');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl bg-slate-900 border border-slate-700/90 shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center">
              <SettingsIcon className="w-4 h-4 text-indigo-400" />
            </div>
            <div>
              <h2 id="settings-modal-title" className="text-sm font-semibold text-white">
                Settings
              </h2>
              <p className="text-[11px] text-slate-400">
                API keys, AI classification, file safety, and workspace data
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* API Keys Section */}
          <section className="rounded-xl bg-slate-950/60 border border-slate-800 p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-amber-400" />
                <h3 className="text-xs font-semibold text-slate-100 uppercase tracking-wider">
                  API Keys
                </h3>
              </div>
              <span
                className={`text-[10px] font-medium px-2 py-0.5 rounded-full border ${
                  hasSavedKey
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                    : serverStatus?.geminiConfigured
                      ? 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30'
                      : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {hasSavedKey
                  ? 'Custom key saved'
                  : serverStatus?.geminiConfigured
                    ? 'Using server .env key'
                    : 'No key configured'}
              </span>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="gemini-api-key-input"
                className="block text-[11px] font-medium text-slate-300"
              >
                Gemini API Key
              </label>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <input
                    id="gemini-api-key-input"
                    type={showKey ? 'text' : 'password'}
                    autoComplete="off"
                    spellCheck={false}
                    value={draftKey}
                    onChange={(e) => setDraftKey(e.target.value)}
                    placeholder="AIza... (leave blank to use server GEMINI_API_KEY)"
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg pl-3 pr-9 py-2 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    aria-label={showKey ? 'Hide API key' : 'Show API key'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 transition cursor-pointer"
                  >
                    {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleSaveApiConfig}
                  disabled={!keyDirty}
                  className="px-3 py-2 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-500 text-white transition cursor-pointer disabled:cursor-not-allowed shrink-0"
                >
                  Save
                </button>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                Stored only in this browser&apos;s local storage and sent via the{' '}
                <code className="text-slate-400">x-gemini-api-key</code> header to your local
                SortForge server. For production, prefer setting{' '}
                <code className="text-slate-400">GEMINI_API_KEY</code> in <code className="text-slate-400">.env</code>.
              </p>
            </div>

            <div className="grid sm:grid-cols-2 gap-3 pt-1">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-300">Gemini Model</span>
                <input
                  type="text"
                  value={draftModel}
                  onChange={(e) => setDraftModel(e.target.value)}
                  placeholder={DEFAULT_APP_SETTINGS.geminiModel}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </label>

              <div className="flex items-end gap-2">
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testState.status === 'testing'}
                  className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer disabled:opacity-60"
                >
                  {testState.status === 'testing' && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  Test Connection
                </button>
                {(hasSavedKey || draftKey) && (
                  <button
                    type="button"
                    onClick={handleClearKey}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 transition cursor-pointer"
                  >
                    Clear Key
                  </button>
                )}
              </div>
            </div>

            {testState.status === 'ok' && (
              <div className="flex items-center gap-2 text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-3 py-2">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>{testState.message}</span>
              </div>
            )}
            {testState.status === 'error' && (
              <div className="flex items-center gap-2 text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{testState.message}</span>
              </div>
            )}
          </section>

          {/* AI Classification Section */}
          <section className="rounded-xl bg-slate-950/60 border border-slate-800 p-4 space-y-3.5">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-400" />
              <h3 className="text-xs font-semibold text-slate-100 uppercase tracking-wider">
                AI Classification
              </h3>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'off', label: 'Rules Only' },
                  { id: 'gemini', label: 'Gemini AI' },
                  { id: 'ollama', label: 'Ollama (Local)' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeAiMode(opt.id)}
                  className={`py-2 rounded-lg text-xs font-medium border transition cursor-pointer ${
                    aiMode === opt.id
                      ? 'bg-indigo-600 text-white border-indigo-500'
                      : 'bg-slate-900 text-slate-400 hover:text-slate-200 border-slate-800'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <label className="flex items-center justify-between gap-3 text-xs text-slate-300 cursor-pointer">
              <span className="flex items-center gap-2">
                <Globe className="w-3.5 h-3.5 text-cyan-400" />
                <span>
                  Enable Google Search lookup for unfamiliar apps &amp; files (Gemini)
                </span>
              </span>
              <input
                type="checkbox"
                checked={appSettings.enableGoogleSearch}
                onChange={(e) =>
                  onUpdateAppSettings({
                    ...appSettings,
                    enableGoogleSearch: e.target.checked,
                  })
                }
                className="accent-indigo-500 w-4 h-4 rounded shrink-0"
              />
            </label>

            <div className="grid sm:grid-cols-2 gap-3 pt-1">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-300">Ollama Endpoint</span>
                <input
                  type="text"
                  value={ollamaConfig.endpoint}
                  onChange={(e) =>
                    onUpdateOllamaConfig({ ...ollamaConfig, endpoint: e.target.value })
                  }
                  placeholder={DEFAULT_OLLAMA_CONFIG.endpoint}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-300">Ollama Model</span>
                <input
                  type="text"
                  value={ollamaConfig.model}
                  onChange={(e) =>
                    onUpdateOllamaConfig({ ...ollamaConfig, model: e.target.value })
                  }
                  placeholder={DEFAULT_OLLAMA_CONFIG.model}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </label>
            </div>
          </section>

          {/* File Safety & Watch Mode */}
          <section className="rounded-xl bg-slate-950/60 border border-slate-800 p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-cyan-400" />
              <h3 className="text-xs font-semibold text-slate-100 uppercase tracking-wider">
                File Safety &amp; Archiving
              </h3>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Default Conflict Handling</span>
                <select
                  value={conflictMode}
                  onChange={(e) => onChangeConflictMode(e.target.value as ConflictMode)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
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
                    onUpdateAppSettings({
                      ...appSettings,
                      archiveFormat: e.target.value as ArchiveFormat,
                    })
                  }
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  {ARCHIVE_FORMAT_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">Watch Folder Behavior</span>
              <select
                value={watchBehavior}
                onChange={(e) => onChangeWatchBehavior(e.target.value as WatchModeBehavior)}
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
              >
                <option value="queue">Queue for Approval</option>
                <option value="auto">Auto-sort Immediately</option>
              </select>
            </label>

            <div className="space-y-2 pt-1">
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Subfolder Handling</span>
                <select
                  value={appSettings.subfolderMode}
                  onChange={(e) => {
                    const mode = e.target.value as SubfolderMode;
                    onUpdateAppSettings({
                      ...appSettings,
                      subfolderMode: mode,
                      includeSubfolders: mode !== 'root-only',
                    });
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  <option value="keep-together">
                    Keep app/project folders together (e.g. Ventoy) — Recommended
                  </option>
                  <option value="root-only">Ignore subfolders (root files only)</option>
                  <option value="flatten">Flatten all subfolders (move files out)</option>
                </select>
              </label>
              <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
                <span>Zip sorted subfolders</span>
                <input
                  type="checkbox"
                  checked={zipSubfolders}
                  onChange={(e) => onChangeZipSubfolders(e.target.checked)}
                  className="accent-indigo-500 w-4 h-4 rounded"
                />
              </label>
              <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
                <span>Zip individual .exe files</span>
                <input
                  type="checkbox"
                  checked={zipIndividualExe}
                  onChange={(e) => onChangeZipIndividualExe(e.target.checked)}
                  className="accent-indigo-500 w-4 h-4 rounded"
                />
              </label>
              <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
                <span className="flex items-center gap-1.5">
                  <Radio
                    className={`w-3.5 h-3.5 ${watchEnabled ? 'text-emerald-400' : 'text-slate-500'}`}
                  />
                  Enable Watch Folder mode
                </span>
                <input
                  type="checkbox"
                  checked={watchEnabled}
                  onChange={(e) => onChangeWatchEnabled(e.target.checked)}
                  className="accent-emerald-500 w-4 h-4 rounded"
                />
              </label>
            </div>
          </section>

          {/* Workspace & Data */}
          <section className="rounded-xl bg-slate-950/60 border border-slate-800 p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-slate-400" />
              <h3 className="text-xs font-semibold text-slate-100 uppercase tracking-wider">
                Workspace &amp; Data
              </h3>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onClearRecentFolders}
                disabled={recentFolderCount === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-slate-300 border border-slate-700 transition cursor-pointer disabled:cursor-not-allowed"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear Recent Folders ({recentFolderCount})
              </button>
              <button
                type="button"
                onClick={onResetRules}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 transition cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Sorting Rules
              </button>
              <button
                type="button"
                onClick={handleResetAllSettings}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 transition cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset All Settings
              </button>
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-800 bg-slate-900/90 flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 transition cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
