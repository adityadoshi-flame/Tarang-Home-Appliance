import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Pencil, Check, X } from 'lucide-react';
import { getSupabaseClient, loadSupabaseConfig } from '../lib/supabaseClient';
import type { WorkingLogRow } from '../lib/phase1Check';

export function WorkingLogView() {
  const [entries, setEntries] = useState<WorkingLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [promptVersion, setPromptVersion] = useState('v0.1-phase1');
  const [whatChanged, setWhatChanged] = useState('');
  const [whyChanged, setWhyChanged] = useState('');
  const [editedBy, setEditedBy] = useState('Capstone Team');
  const [saving, setSaving] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editWhat, setEditWhat] = useState('');
  const [editWhy, setEditWhy] = useState('');

  async function fetchLog() {
    setLoading(true);
    setError(null);
    try {
      const cfg = await loadSupabaseConfig();
      if (!cfg.configured) {
        setConfigured(false);
        setEntries([]);
        return;
      }
      setConfigured(true);
      const sb = await getSupabaseClient();
      const { data, error: qErr } = await sb
        .from('working_log')
        .select('*')
        .order('entry_date', { ascending: false });
      if (qErr) throw new Error(qErr.message);

      const existingRows = (data ?? []) as WorkingLogRow[];
      const toSeed: {
        prompt_version: string;
        what_changed: string;
        why_changed: string;
        edited_by: string;
      }[] = [];

      if (!existingRows.some((r) => r.prompt_version === 'v0.1-foundation')) {
        toSeed.push({
          prompt_version: 'v0.1-foundation',
          what_changed:
            'Created Phase 1 Supabase schema (16 tables with RLS), decision_rights seed, and Step 1 connection test.',
          why_changed:
            'Establish database-first business rules and append-only audit trail before running any AI prompts.',
          edited_by: 'System',
        });
      }
      if (!existingRows.some((r) => r.prompt_version === 'v0.2-phase2-core-engine')) {
        toSeed.push({
          prompt_version: 'v0.2-phase2-core-engine',
          what_changed:
            'Added structured Gemini extractor (/api/ai/extract), runtime policy_rules engine, deterministic decision_rights router, guarded draft writer (/api/ai/draft), draft validator, and Clause 10.4 prompt-injection safeguard.',
          why_changed:
            'Implement Capabilities 1 to 4 while keeping business rules in Supabase tables and judgement in Gemini structured JSON.',
          edited_by: 'System',
        });
      }
      if (!existingRows.some((r) => r.prompt_version === 'v0.2.1-resilience-speed')) {
        toSeed.push({
          prompt_version: 'v0.2.1-resilience-speed',
          what_changed:
            'Added automatic failover from gemini-4-hydrogen to gemini-3.1-flash-lite on 503/429/timeout spikes with 60s cooldown, parallelized Supabase writes, and enabled 4x concurrent batch execution.',
          why_changed:
            'Eliminate 503 high-demand errors and reduce 60-email batch runtime by roughly 4x.',
          edited_by: 'System',
        });
      }
      if (!existingRows.some((r) => r.prompt_version === 'v0.3-phase3-workbench-management')) {
        toSeed.push({
          prompt_version: 'v0.3-phase3-workbench-management',
          what_changed:
            'Added Staff Workbench with Acting-as role enforcement (decision_rights + policy_rules goodwill caps), Clause 2.4 resolution basis check, live Draft Validator on human edits, and Management View with honest statuses, SLA risk clock, sentiment trends, and Clause 8.2 Quality Watch + batch/product anomaly detection.',
          why_changed:
            'Implement human-in-the-loop governance (Incidents 2 & 6) and Capability 5 emerging pattern visibility for management (Incident 5 & Stage 3a).',
          edited_by: 'System',
        });
      }
      if (!existingRows.some((r) => r.prompt_version === 'v0.4-phase4-batch2-policy-revision')) {
        toSeed.push({
          prompt_version: 'v0.4-phase4-batch2-policy-revision',
          what_changed:
            'Updated selectActivePolicyRules() to evaluate order_date_from/order_date_to against order.order_date while checking effective_from/effective_to against routing_config.policy_date_basis; added cross-product fault cluster and regional complaint concentration detectors; added live routing_config editor, Before-vs-After policy revision checker, and Re-run Return Cases batch action.',
          why_changed:
            'Prepare the desk for Stage 3a (Batch 2 emerging patterns) and Stage 3b (Returns Policy Revision before vs. after handling) using only database-driven rules.',
          edited_by: 'System',
        });
      }

      if (toSeed.length > 0) {
        const { data: inserted, error: insErr } = await sb
          .from('working_log')
          .insert(toSeed)
          .select();
        if (!insErr && inserted) {
          const combined = [...(inserted as WorkingLogRow[]), ...existingRows].sort((a, b) =>
            b.entry_date.localeCompare(a.entry_date)
          );
          setEntries(combined);
          return;
        }
      }
      setEntries(existingRows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load working_log.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void fetchLog();
  }, []);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    if (!whatChanged.trim() || !whyChanged.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const sb = await getSupabaseClient();
      const { data, error: insErr } = await sb
        .from('working_log')
        .insert({
          prompt_version: promptVersion.trim() || null,
          what_changed: whatChanged.trim(),
          why_changed: whyChanged.trim(),
          edited_by: editedBy.trim() || 'Student',
        })
        .select()
        .single();
      if (insErr) throw new Error(insErr.message);
      setEntries((prev) => [data as WorkingLogRow, ...prev]);
      setWhatChanged('');
      setWhyChanged('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save entry.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveEdit(logId: string) {
    if (!editWhat.trim() || !editWhy.trim()) return;
    setError(null);
    try {
      const sb = await getSupabaseClient();
      const { data, error: updErr } = await sb
        .from('working_log')
        .update({
          what_changed: editWhat.trim(),
          why_changed: editWhy.trim(),
          updated_at: new Date().toISOString(),
        })
        .eq('log_id', logId)
        .select()
        .single();
      if (updErr) throw new Error(updErr.message);
      setEntries((prev) => prev.map((row) => (row.log_id === logId ? (data as WorkingLogRow) : row)));
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update entry.');
    }
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <h1 className="text-lg font-semibold text-slate-900">Working Log</h1>
        <p className="mt-1 text-sm text-slate-600">
          Records every prompt and logic change (date, what changed, why). Stored in Supabase{' '}
          <span className="font-mono text-xs">working_log</span> so you can edit entries anytime.
        </p>

        {!configured ? (
          <p className="mt-4 text-sm text-amber-700">
            Configure Supabase secrets first to read and edit your persisted working log.
          </p>
        ) : (
          <form onSubmit={handleAdd} className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4 pt-5 border-t border-slate-200">
            <div>
              <label htmlFor="wl-version" className="block text-xs font-medium text-slate-700">
                Prompt / Logic Version
              </label>
              <input
                id="wl-version"
                type="text"
                value={promptVersion}
                onChange={(e) => setPromptVersion(e.target.value)}
                className="mt-1 w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg bg-white text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="wl-author" className="block text-xs font-medium text-slate-700">
                Edited By
              </label>
              <input
                id="wl-author"
                type="text"
                value={editedBy}
                onChange={(e) => setEditedBy(e.target.value)}
                className="mt-1 w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="wl-what" className="block text-xs font-medium text-slate-700">
                What Changed
              </label>
              <textarea
                id="wl-what"
                rows={2}
                required
                value={whatChanged}
                onChange={(e) => setWhatChanged(e.target.value)}
                placeholder="Describe prompt, policy, or routing adjustment..."
                className="mt-1 w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="wl-why" className="block text-xs font-medium text-slate-700">
                Why
              </label>
              <textarea
                id="wl-why"
                rows={2}
                required
                value={whyChanged}
                onChange={(e) => setWhyChanged(e.target.value)}
                placeholder="Explain failure diagnosed or business reason..."
                className="mt-1 w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white text-slate-900"
              />
            </div>
            <div className="md:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{saving ? 'Adding...' : 'Add Log Entry'}</span>
              </button>
            </div>
          </form>
        )}

        {error && <p className="mt-3 text-xs text-red-700">{error}</p>}
      </section>

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 text-sm text-slate-500">Loading working log...</div>
        ) : entries.length === 0 ? (
          <div className="p-6 text-sm text-slate-500">No entries logged yet.</div>
        ) : (
          <div className="divide-y divide-slate-200">
            {entries.map((entry) => {
              const isEditing = editingId === entry.log_id;
              return (
                <article key={entry.log_id} className="p-5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-slate-700">
                        {new Date(entry.entry_date).toLocaleString()}
                      </span>
                      {entry.prompt_version && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-slate-900">{entry.prompt_version}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{entry.edited_by}</span>
                    </div>

                    {!isEditing ? (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(entry.log_id);
                          setEditWhat(entry.what_changed);
                          setEditWhy(entry.why_changed);
                        }}
                        className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900"
                      >
                        <Pencil className="w-3 h-3" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleSaveEdit(entry.log_id)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-900"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Save</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Cancel</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {isEditing ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                      <textarea
                        rows={2}
                        aria-label="Edit what changed"
                        value={editWhat}
                        onChange={(e) => setEditWhat(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                      />
                      <textarea
                        rows={2}
                        aria-label="Edit why changed"
                        value={editWhy}
                        onChange={(e) => setEditWhy(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                      />
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                      <div>
                        <div className="text-xs font-medium text-slate-500">What changed</div>
                        <p className="mt-0.5 text-slate-900">{entry.what_changed}</p>
                      </div>
                      <div>
                        <div className="text-xs font-medium text-slate-500">Why</div>
                        <p className="mt-0.5 text-slate-700">{entry.why_changed}</p>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
