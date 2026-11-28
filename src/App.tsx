import { useCallback, useEffect, useState } from 'react';
import { Sidebar, type NavView } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import {
  ConnectionTestView,
  type Phase1VerificationResult,
} from './components/ConnectionTestView';
import { WorkingLogView } from './components/WorkingLogView';
import { PipelineRunnerView } from './components/PipelineRunnerView';
import { StaffWorkbenchView } from './components/StaffWorkbenchView';
import { ManagementView } from './components/ManagementView';
import { PhasePlaceholderView } from './components/PhasePlaceholderView';
import {
  PHASE1_TABLES,
  classifyTestEmailsAudit,
  type DecisionRightRow,
  type PolicyRuleRow,
  type RoutingConfigRow,
  type TableAuditRow,
} from './lib/phase1Check';
import {
  getEvalSupabaseClient,
  getSupabaseClient,
  loadSupabaseConfig,
  resetSupabaseConfigCache,
} from './lib/supabaseClient';

export default function App() {
  const [activeView, setActiveView] = useState<NavView>('connection');
  const [workbenchTargetTicketId, setWorkbenchTargetTicketId] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [verification, setVerification] = useState<Phase1VerificationResult | null>(null);

  const runConnectionTest = useCallback(async () => {
    setIsTesting(true);
    resetSupabaseConfigCache();
    try {
      const cfg = await loadSupabaseConfig();
      if (!cfg.configured) {
        setVerification({
          configured: false,
          configError: cfg.error,
          policyRules: [],
          decisionRights: [],
          routingConfig: null,
          tableAudit: [],
          testEmailsStandardCount: null,
          testEmailsEvalCount: null,
          caseHistoryDeleteBlocked: null,
        });
        return;
      }

      const sb = await getSupabaseClient();
      const evalSb = await getEvalSupabaseClient();

      // 1. Read policy_rules (Phase 2 Step 1 primary connection test)
      const { data: rulesData, error: rulesErr } = await sb
        .from('policy_rules')
        .select('*')
        .order('clause', { ascending: true });

      // 2. Read decision_rights
      const { data: drData } = await sb
        .from('decision_rights')
        .select('*')
        .order('decision_key', { ascending: true });

      // 3. Read routing_config
      const { data: rcData } = await sb
        .from('routing_config')
        .select('*')
        .eq('config_id', 'default')
        .maybeSingle();

      // 4. Audit all 16 tables + RLS guards
      const tableAudit: TableAuditRow[] = [];
      let testEmailsStandardCount: number | null = null;
      let testEmailsEvalCount: number | null = null;

      for (const spec of PHASE1_TABLES) {
        if (spec.name === 'test_emails') {
          const stdRes = await sb.from('test_emails').select('*', { count: 'exact' }).limit(0);
          const evalRes = await evalSb.from('test_emails').select('*', { count: 'exact' }).limit(0);
          testEmailsStandardCount = stdRes.error ? 0 : (stdRes.count ?? 0);
          testEmailsEvalCount = evalRes.error ? null : (evalRes.count ?? 0);

          const classified = classifyTestEmailsAudit({
            stdError: stdRes.error ? stdRes.error.message || `HTTP ${stdRes.status}` : null,
            stdCount: stdRes.count,
            evalError: evalRes.error ? evalRes.error.message || `HTTP ${evalRes.status}` : null,
            evalCount: evalRes.count,
          });

          tableAudit.push({
            name: spec.name,
            group: spec.group,
            expectedAccess: spec.expectedAccess,
            ...classified,
          });
          continue;
        }

        const res = await sb.from(spec.name).select('*', { count: 'exact' }).limit(0);
        const errDetail = res.error
          ? res.error.message || `HTTP ${res.status} (${res.error.code || 'access error'})`
          : 'RLS enabled & accessible';

        tableAudit.push({
          name: spec.name,
          group: spec.group,
          expectedAccess: spec.expectedAccess,
          status: res.error ? 'error' : 'ok',
          rowCount: res.error ? null : (res.count ?? 0),
          detail: errDetail,
        });
      }

      // 5. Verify case_history append-only guard only if case_history exists & is readable
      const caseHistoryRow = tableAudit.find((t) => t.name === 'case_history');
      let caseHistoryDeleteBlocked: boolean | null = null;
      if (caseHistoryRow?.status === 'ok') {
        const { error: delErr } = await sb
          .from('case_history')
          .delete()
          .eq('history_id', '00000000-0000-0000-0000-000000000000');
        caseHistoryDeleteBlocked = Boolean(delErr);
      }

      setVerification({
        configured: true,
        keyType: cfg.keyType,
        supabaseUrl: cfg.url,
        checkedAt: new Date().toISOString(),
        policyRules: (rulesData ?? []) as PolicyRuleRow[],
        decisionRights: (drData ?? []) as DecisionRightRow[],
        routingConfig: (rcData ?? null) as RoutingConfigRow | null,
        tableAudit,
        testEmailsStandardCount,
        testEmailsEvalCount,
        caseHistoryDeleteBlocked,
        error: rulesErr?.message,
      });
    } catch (err) {
      setVerification({
        configured: true,
        policyRules: [],
        decisionRights: [],
        routingConfig: null,
        tableAudit: [],
        testEmailsStandardCount: null,
        testEmailsEvalCount: null,
        caseHistoryDeleteBlocked: null,
        error: err instanceof Error ? err.message : 'Unexpected connection test error.',
      });
    } finally {
      setIsTesting(false);
    }
  }, []);

  useEffect(() => {
    void runConnectionTest();
  }, [runConnectionTest]);

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      <Sidebar activeView={activeView} onSelectView={setActiveView} />
      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar
          activeView={activeView}
          onSelectView={setActiveView}
          onRunConnectionTest={() => void runConnectionTest()}
          isTesting={isTesting}
        />
        <main className="flex-1 p-8 overflow-y-auto">
          {activeView === 'connection' && (
            <ConnectionTestView
              result={verification}
              isLoading={isTesting}
              onRetest={() => void runConnectionTest()}
            />
          )}
          {activeView === 'working_log' && <WorkingLogView />}
          {activeView === 'pipeline' && <PipelineRunnerView />}
          {activeView === 'workbench' && (
            <StaffWorkbenchView initialTicketId={workbenchTargetTicketId} />
          )}
          {activeView === 'management' && (
            <ManagementView
              onOpenTicketInWorkbench={(ticketId) => {
                setWorkbenchTargetTicketId(ticketId);
                setActiveView('workbench');
              }}
            />
          )}
          {activeView === 'evaluation' && (
            <PhasePlaceholderView
              title="Evaluation Suite (30 Test Emails)"
              phase="Phase 5 — Upcoming"
              description="Runs test_emails blind through the pipeline, compares against expected columns afterwards, logs versioned test runs, and exports CSV reports."
              onGoToConnection={() => setActiveView('connection')}
            />
          )}
        </main>
      </div>
    </div>
  );
}
