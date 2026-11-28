import { RefreshCw } from 'lucide-react';
import type { NavView } from './Sidebar';

interface TopBarProps {
  activeView: NavView;
  onSelectView: (view: NavView) => void;
  onRunConnectionTest: () => void;
  isTesting: boolean;
}

const VIEW_TITLES: Record<NavView, string> = {
  connection: 'Connection & Policy Rules',
  pipeline: 'Pipeline Runner',
  workbench: 'Staff Workbench',
  management: 'Management View',
  evaluation: 'Evaluation Suite',
  working_log: 'Working Log',
};

export function TopBar({
  activeView,
  onSelectView,
  onRunConnectionTest,
  isTesting,
}: TopBarProps) {
  return (
    <header className="h-16 px-8 border-b border-slate-200 bg-white flex items-center justify-between gap-8 shrink-0">
      <div className="text-sm font-semibold text-slate-900 whitespace-nowrap shrink-0">
        {VIEW_TITLES[activeView]}
      </div>

      <nav aria-label="Quick view links" className="hidden lg:flex items-center gap-6 text-sm font-medium text-slate-600">
        <button
          type="button"
          onClick={() => onSelectView('connection')}
          className={`whitespace-nowrap shrink-0 transition-colors ${
            activeView === 'connection' ? 'text-slate-900 underline underline-offset-4' : 'hover:text-slate-900'
          }`}
        >
          Policy Rules
        </button>
        <button
          type="button"
          onClick={() => onSelectView('pipeline')}
          className={`whitespace-nowrap shrink-0 transition-colors ${
            activeView === 'pipeline' ? 'text-slate-900 underline underline-offset-4' : 'hover:text-slate-900'
          }`}
        >
          Pipeline
        </button>
        <button
          type="button"
          onClick={() => onSelectView('workbench')}
          className={`whitespace-nowrap shrink-0 transition-colors ${
            activeView === 'workbench' ? 'text-slate-900 underline underline-offset-4' : 'hover:text-slate-900'
          }`}
        >
          Workbench
        </button>
        <button
          type="button"
          onClick={() => onSelectView('management')}
          className={`whitespace-nowrap shrink-0 transition-colors ${
            activeView === 'management' ? 'text-slate-900 underline underline-offset-4' : 'hover:text-slate-900'
          }`}
        >
          Management
        </button>
        <button
          type="button"
          onClick={() => onSelectView('working_log')}
          className={`whitespace-nowrap shrink-0 transition-colors ${
            activeView === 'working_log' ? 'text-slate-900 underline underline-offset-4' : 'hover:text-slate-900'
          }`}
        >
          Working Log
        </button>
      </nav>

      <div className="flex items-center shrink-0">
        <button
          type="button"
          onClick={onRunConnectionTest}
          disabled={isTesting}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{isTesting ? 'Testing Connection...' : 'Run Connection Test'}</span>
        </button>
      </div>
    </header>
  );
}
