import { Badge, Empty, ErrorState, Loading, StateBadge } from "../components/ui";
import { money } from "../format";
import type { IncidentList, PaymentPage } from "../types";
import { useApi } from "../useApi";

/** Shown on Jira issues: the payments and incidents linked to this issue. */
export function IssuePanel({ issueKey }: { issueKey?: string }) {
  const payments = useApi<PaymentPage>("searchPayments", { jiraKey: issueKey, limit: 20 }, [issueKey]);
  const incidents = useApi<IncidentList>("listIncidents");
  if (!issueKey) return <Empty title="No issue context" />;
  if (payments.loading && !payments.data) return <Loading what="Looking for linked payments" />;
  if (payments.error) return <ErrorState error={payments.error} retry={payments.reload} />;
  const linkedIncidents = incidents.data?.filter((i) => i.jiraKeys.includes(issueKey)) ?? [];
  const none = !payments.data?.items.length && !linkedIncidents.length;
  return (
    <div className="stack" style={{ padding: 8 }}>
      {none ? (
        <Empty title="Nothing linked">Link this issue from a payment or incident in PayoutLine.</Empty>
      ) : (
        <>
          {linkedIncidents.map((i) => (
            <div key={i.id} className="hyp">
              <div className="hyp-head">
                <Badge tone="warn">{i.severity}</Badge>
                <strong>{i.title}</strong>
                {i.demo && <Badge tone="demo">demo</Badge>}
              </div>
              <span className="small muted">
                {i.paymentIds.length} payments · {i.status} · leading hypothesis: {i.leadingHypothesis?.title ?? "none"}
                {i.leadingHypothesis
                  ? ` (${i.leadingHypothesis.strength}, ${i.leadingHypothesis.status === "hypothesis" ? "not confirmed" : `${i.leadingHypothesis.status} by ${i.leadingHypothesis.decidedBy ?? "a person"}`})`
                  : ""}
              </span>
            </div>
          ))}
          {payments.data?.items.map((p) => (
            <div key={p.id} className="row">
              <span className="mono">{p.id}</span>
              <StateBadge state={p.state} />
              <span>{money(p.originalAmount)}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
