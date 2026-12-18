/** Response types come straight from the backend services (type-only imports; erased at build). */

import type { operationalContext } from "../../../src/services/atlassian";
import type { executeImport, previewImport } from "../../../src/services/ingestion";
import type { commandCenter, importHistory, incidentDetail, listFindings, listIncidents, paymentDetail, searchPayments } from "../../../src/services/queries";
import type { listReports } from "../../../src/services/reports";
import type { listPeople, viewSettings } from "../../../src/services/settings";

type R<F extends (...a: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

export type CommandCenter = R<typeof commandCenter>;
export type PaymentPage = R<typeof searchPayments>;
export type PaymentDetail = R<typeof paymentDetail>;
export type FindingsPage = R<typeof listFindings>;
export type IncidentList = R<typeof listIncidents>;
export type IncidentDetail = R<typeof incidentDetail>;
export type ImportPreview = R<typeof previewImport>;
export type ImportResult = R<typeof executeImport>;
export type ImportHistory = R<typeof importHistory>;
export type ReportList = R<typeof listReports>;
export type SettingsView = R<typeof viewSettings>;
export type OperationalContext = R<typeof operationalContext>;
export type { EvidenceGraph, GraphEdge, GraphNode, InvestigationReport, Payment, ReconciliationFinding, RootCauseHypothesis } from "../../../src/domain/types";
export type People = R<typeof listPeople>;
