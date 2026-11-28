interface PhasePlaceholderViewProps {
  title: string;
  phase: string;
  description: string;
  onGoToConnection: () => void;
}

export function PhasePlaceholderView({
  title,
  phase,
  description,
  onGoToConnection,
}: PhasePlaceholderViewProps) {
  return (
    <section className="max-w-2xl bg-white border border-slate-200 rounded-lg p-6 space-y-4">
      <div className="text-xs font-mono text-slate-500">{phase}</div>
      <h1 className="text-lg font-semibold text-slate-900">{title}</h1>
      <p className="text-sm text-slate-600 leading-relaxed">{description}</p>
      <div className="pt-2">
        <button
          type="button"
          onClick={onGoToConnection}
          className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
        >
          Back to Connection &amp; Rules
        </button>
      </div>
    </section>
  );
}
