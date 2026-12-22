import React from 'react';
import {
  Shield,
  Lock,
  Gamepad2,
  Briefcase,
  Wrench,
  DollarSign,
  User,
  BookOpen,
} from 'lucide-react';
import type { ConfidenceLevel, DryRunStatus } from '../services/fileEngine';

export function getCategoryIcon(dest: string): React.ReactNode {
  if (dest.includes('Security')) return <Shield className="w-3.5 h-3.5 text-emerald-400" />;
  if (dest.includes('Privacy')) return <Lock className="w-3.5 h-3.5 text-cyan-400" />;
  if (dest.includes('Games')) return <Gamepad2 className="w-3.5 h-3.5 text-purple-400" />;
  if (dest.includes('Productivity')) return <Briefcase className="w-3.5 h-3.5 text-blue-400" />;
  if (dest.includes('Utilities')) return <Wrench className="w-3.5 h-3.5 text-amber-400" />;
  if (dest.includes('Finance') || dest.includes('Tax'))
    return <DollarSign className="w-3.5 h-3.5 text-emerald-400" />;
  if (dest.includes('Work')) return <Briefcase className="w-3.5 h-3.5 text-indigo-400" />;
  if (dest.includes('Personal')) return <User className="w-3.5 h-3.5 text-pink-400" />;
  return <BookOpen className="w-3.5 h-3.5 text-slate-300" />;
}

export function renderStatusBadge(status: DryRunStatus): React.ReactNode {
  const styles: Record<DryRunStatus, string> = {
    Move: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    Rename: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    Skip: 'bg-slate-500/20 text-slate-300 border-slate-500/30',
    Overwrite: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    Excluded: 'bg-slate-800 text-slate-500 border-slate-700',
    Protected: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium border ${styles[status] || styles.Move}`}
    >
      {status}
    </span>
  );
}

export function renderConfidenceBadge(confidence: ConfidenceLevel): React.ReactNode {
  const styles: Record<ConfidenceLevel, string> = {
    High: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25',
    Medium: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
    Low: 'bg-slate-800 text-slate-400 border-slate-700',
  };
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-mono border ${styles[confidence]}`}
      title={`Classification confidence: ${confidence}`}
    >
      {confidence}
    </span>
  );
}
