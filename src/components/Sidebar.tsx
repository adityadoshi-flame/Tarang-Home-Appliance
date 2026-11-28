import {
  Database,
  Play,
  Inbox,
  BarChart3,
  ClipboardCheck,
  BookOpen,
} from 'lucide-react';

export type NavView =
  | 'connection'
  | 'pipeline'
  | 'workbench'
  | 'management'
  | 'evaluation'
  | 'working_log';

interface SidebarProps {
  activeView: NavView;
  onSelectView: (view: NavView) => void;
}

const NAV_ITEMS: {
  id: NavView;
  label: string;
  phase: string;
  icon: typeof Database;
}[] = [
  { id: 'connection', label: 'Connection & Rules', phase: 'Phase 1 Test', icon: Database },
  { id: 'pipeline', label: 'Pipeline Runner', phase: 'Phase 2', icon: Play },
  { id: 'workbench', label: 'Staff Workbench', phase: 'Phase 3', icon: Inbox },
  { id: 'management', label: 'Management View', phase: 'Phase 3', icon: BarChart3 },
  { id: 'evaluation', label: 'Evaluation', phase: 'Phase 5', icon: ClipboardCheck },
  { id: 'working_log', label: 'Working Log', phase: 'All Phases', icon: BookOpen },
];

export function Sidebar({ activeView, onSelectView }: SidebarProps) {
  return (
    <aside className="w-[272px] shrink-0 border-r border-slate-200 bg-white flex flex-col min-h-screen">
      <div className="px-5 py-5 border-b border-slate-200">
        <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
          Tarang Resolution Desk
        </span>
        <p className="mt-1 text-xs text-slate-500">Customer Operations · Pune</p>
      </div>

      <nav aria-label="Workspace navigation" className="flex-1 px-3 py-4 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 text-[13px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <span className="flex items-center gap-2 shrink-0">
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </span>
              <span
                className={`text-[10px] font-mono shrink-0 ${
                  isActive ? 'text-slate-300' : 'text-slate-400'
                }`}
              >
                {item.phase}
              </span>
            </button>
          );
        })}
      </nav>

      <div className="px-6 py-4 border-t border-slate-200 text-xs text-slate-500">
        <div>Policy Handbook v3.2</div>
        <div className="mt-0.5 text-slate-400">Public anon key · RLS enforced</div>
      </div>
    </aside>
  );
}
