import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, MapPin, Plus, Printer, Receipt as ReceiptIcon, RefreshCw, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Input, Label, Select } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import { RentAgreementStatusBadge } from "../components/ui/Badge";
import { TableRowsSkeleton } from "../components/ui/Skeleton";
import { toast, apiErrorMessage } from "../lib/toast";
import { confirm } from "../lib/confirm";
import { formatCnic, isCompleteCnic, isCompletePhone, onlyPhoneChars } from "../lib/identityFormat";
import {
  PAYMENT_MODES,
  PaymentDetailsFields,
  emptyPaymentDetails,
  paymentDetailsPayload,
  paymentDetailsSummary,
} from "../components/payments/PaymentDetailsFields";
import type {
  Account,
  ChequeStatus,
  LandProperty,
  OfficeExpense,
  Project,
  RentAgreement,
  RentReceipt,
  RentReceiptType,
  Tenant,
  Unit,
} from "../types";

type RentalTab = "agreements" | "tenants" | "income";

const rentCollected = (a: RentAgreement) => a.schedule_lines.reduce((s, l) => s + Number(l.paid_amount), 0);
// Expired = renewed into a new agreement; its unpaid rent is still owed.
const rentOutstanding = (a: RentAgreement) =>
  a.status === "Active" || a.status === "Expired"
    ? a.schedule_lines
        .filter((l) => l.due_date <= todayIso())
        .reduce((s, l) => s + Math.max(Number(l.amount) - Number(l.paid_amount), 0), 0)
    : 0;

const todayIso = () => new Date().toISOString().slice(0, 10);

const emptyTenantForm = { name: "", cnic: "", mobile: "", address: "" };
const emptyAgreementForm = {
  tenant_id: "",
  target_type: "property" as "unit" | "property",
  target_id: "",
  portion: "",
  existing_portion: "",
  monthly_rent: "",
  rent_payment_mode: "Cash",
  security_deposit: "",
  start_date: todayIso(),
  duration_months: "11",
  narration: "",
  // Security deposit taken right now, with the agreement.
  deposit_now: false,
  deposit_amount: "",
  deposit_account_id: "",
  deposit_mode: "Cash",
  deposit_cheque_date: "",
  deposit_cheque_clearing_date: "",
  deposit_details: emptyPaymentDetails(),
};
const emptyReceiptForm = {
  receipt_type: "Rent" as RentReceiptType,
  receipt_date: "",
  amount: "",
  credit_account_id: "",
  mode_of_payment: "Cash",
  cheque_date: "",
  cheque_clearing_date: "",
  ...emptyPaymentDetails(),
};

// Security deposit received so far (cheques that bounced don't count).
const depositReceived = (receipts: RentReceipt[] | undefined) =>
  (receipts ?? [])
    .filter((r) => r.receipt_type === "Security Deposit" && r.cheque_status !== "Bounced")
    .reduce((s, r) => s + Number(r.amount), 0);

function ChequeStatusChip({ r }: { r: { cheque_status: ChequeStatus | null; cheque_clearing_date: string | null } }) {
  if (!r.cheque_status) return null;
  const tone =
    r.cheque_status === "Cleared"
      ? "bg-success-50 text-success-700"
      : r.cheque_status === "Bounced"
        ? "bg-danger-50 text-danger-700"
        : "bg-warning-50 text-warning-700";
  return (
    <span className={`ml-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${tone}`}>
      {r.cheque_status}
      {r.cheque_clearing_date ? ` · ${r.cheque_clearing_date}` : ""}
    </span>
  );
}

function targetLabel(a: RentAgreement, projectName?: (id: number) => string) {
  const portion = a.portion ? ` · ${a.portion}` : "";
  if (a.unit)
    return `${projectName ? `${projectName(a.unit.project_id)} · ` : ""}Unit ${a.unit.unit_number} (${a.unit.unit_ref_no})${portion}`;
  if (a.land_property)
    return `${a.land_property.property_type} ${a.land_property.property_ref_no} — ${a.land_property.area_location}${portion}`;
  return "—";
}

function nextDueLabel(a: RentAgreement) {
  const due = a.schedule_lines
    .slice()
    .sort((x, y) => x.month_no - y.month_no)
    .find((l) => Number(l.paid_amount) < Number(l.amount));
  if (!due) return "Fully paid";
  return `Month ${due.month_no} — ${due.due_date}`;
}

export default function RentalsPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = React.useState<RentalTab>("agreements");

  const [tenantModalOpen, setTenantModalOpen] = React.useState(false);
  const [tenantForm, setTenantForm] = React.useState(emptyTenantForm);

  const [agreementModalOpen, setAgreementModalOpen] = React.useState(false);
  const [agreementForm, setAgreementForm] = React.useState(emptyAgreementForm);
  const [agreementError, setAgreementError] = React.useState<string | null>(null);

  const [detailAgreement, setDetailAgreement] = React.useState<RentAgreement | null>(null);
  const [receiptModalOpen, setReceiptModalOpen] = React.useState(false);
  const [receiptForm, setReceiptForm] = React.useState(emptyReceiptForm);
  const [receiptError, setReceiptError] = React.useState<string | null>(null);

  const { data: agreements, isLoading: agreementsLoading } = useQuery({
    queryKey: ["rentals", "agreements"],
    queryFn: async () => (await api.get<RentAgreement[]>("/rentals/agreements")).data,
  });
  const { data: tenants, isLoading: tenantsLoading } = useQuery({
    queryKey: ["rentals", "tenants"],
    queryFn: async () => (await api.get<Tenant[]>("/rentals/tenants")).data,
  });
  const { data: availableUnits } = useQuery({
    queryKey: ["units", "available"],
    queryFn: async () => (await api.get<Unit[]>("/units/", { params: { status_filter: "Available" } })).data,
    enabled: agreementModalOpen,
  });
  const { data: availableProperties } = useQuery({
    queryKey: ["land-properties", "available"],
    queryFn: async () =>
      (await api.get<LandProperty[]>("/land-properties/", { params: { status_filter: "Available" } })).data,
    enabled: agreementModalOpen,
  });
  // Already-rented ones can still take another tenant for a different portion
  // (e.g. Ground Floor to one, 1st Floor to another).
  const { data: rentedUnits } = useQuery({
    queryKey: ["units", "rented"],
    queryFn: async () => (await api.get<Unit[]>("/units/", { params: { status_filter: "Rented" } })).data,
    enabled: agreementModalOpen,
  });
  const { data: rentedProperties } = useQuery({
    queryKey: ["land-properties", "rented"],
    queryFn: async () =>
      (await api.get<LandProperty[]>("/land-properties/", { params: { status_filter: "Rented" } })).data,
    enabled: agreementModalOpen,
  });
  const { data: accounts } = useQuery({
    queryKey: ["accounts"],
    queryFn: async () => (await api.get<Account[]>("/accounts/")).data,
    enabled: receiptModalOpen || agreementModalOpen,
  });
  const { data: receipts } = useQuery({
    queryKey: ["rentals", "receipts", detailAgreement?.id],
    queryFn: async () =>
      (await api.get<RentReceipt[]>("/rentals/receipts", { params: { agreement_id: detailAgreement!.id } })).data,
    enabled: !!detailAgreement,
  });

  const cashBankAccounts = accounts?.filter((a) => a.nature === "Asset" && !a.is_control) ?? [];

  const { data: projects } = useQuery({
    queryKey: ["projects"],
    queryFn: async () => (await api.get<Project[]>("/projects/")).data,
  });
  const projectName = (id: number) => projects?.find((p) => p.id === id)?.project_name ?? `Project #${id}`;

  // Land/plot expenses (Expenses > Office, charged to a land/plot) — shown
  // next to that property's rent so each has its own separate account.
  const { data: officeExpenses } = useQuery({
    queryKey: ["office-expenses"],
    queryFn: async () => (await api.get<OfficeExpense[]>("/expenses/office")).data,
    enabled: tab === "income",
  });

  // Rental income grouped by where it comes from: each project's shops/units,
  // and each standalone land/plot. Kept apart from project sales and profit.
  type SourceRow = {
    key: string;
    kind: "project" | "land";
    name: string;
    agreements: number;
    agreementIds: number[];
    active: number;
    collected: number;
    outstanding: number;
    expenses: number | null;
  };
  const incomeBySource: SourceRow[] = React.useMemo(() => {
    const rows = new Map<string, SourceRow>();
    for (const a of agreements ?? []) {
      const key = a.unit ? `p:${a.unit.project_id}` : `l:${a.land_property_id}`;
      const row =
        rows.get(key) ??
        ({
          key,
          kind: a.unit ? "project" : "land",
          name: a.unit
            ? projectName(a.unit.project_id)
            : `${a.land_property?.property_type ?? "Property"} ${a.land_property?.property_ref_no ?? ""} — ${a.land_property?.area_location ?? ""}`,
          agreements: 0,
          agreementIds: [],
          active: 0,
          collected: 0,
          outstanding: 0,
          expenses: a.unit
            ? null
            : (officeExpenses ?? [])
                .filter((e) => e.land_property_id === a.land_property_id)
                .reduce((s, e) => s + Number(e.amount), 0),
        } as SourceRow);
      row.agreements += 1;
      row.agreementIds.push(a.id);
      if (a.status === "Active") row.active += 1;
      row.collected += rentCollected(a);
      row.outstanding += rentOutstanding(a);
      rows.set(key, row);
    }
    return [...rows.values()].sort((x, y) => (x.kind === y.kind ? x.name.localeCompare(y.name) : x.kind === "project" ? -1 : 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agreements, projects, officeExpenses]);

  const refreshDetail = async (id: number) => {
    const { data } = await api.get<RentAgreement>(`/rentals/agreements/${id}`);
    setDetailAgreement(data);
  };

  const createTenant = useMutation({
    mutationFn: async () =>
      (
        await api.post<Tenant>("/rentals/tenants", {
          name: tenantForm.name,
          cnic: tenantForm.cnic || null,
          mobile: tenantForm.mobile || null,
          address: tenantForm.address || null,
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["rentals", "tenants"] });
      setTenantModalOpen(false);
      setTenantForm(emptyTenantForm);
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to add tenant.")),
  });

  const deleteTenant = useMutation({
    mutationFn: async (id: number) => api.delete(`/rentals/tenants/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["rentals", "tenants"] }),
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to delete tenant.")),
  });

  const createAgreement = useMutation({
    mutationFn: async () =>
      (
        await api.post<RentAgreement>("/rentals/agreements", {
          agreement_date: todayIso(),
          tenant_id: Number(agreementForm.tenant_id),
          unit_id: agreementForm.target_type === "unit" ? Number(agreementForm.target_id) : null,
          land_property_id:
            agreementForm.target_type === "property" ? Number(agreementForm.target_id) : null,
          portion: agreementForm.portion.trim() || null,
          existing_portion: selectedWholeHolder ? agreementForm.existing_portion.trim() || null : null,
          monthly_rent: Number(agreementForm.monthly_rent),
          rent_payment_mode: agreementForm.rent_payment_mode,
          security_deposit: Number(agreementForm.security_deposit || 0),
          start_date: agreementForm.start_date,
          duration_months: Number(agreementForm.duration_months),
          narration: agreementForm.narration || null,
          deposit_received:
            agreementForm.deposit_now && Number(agreementForm.security_deposit) > 0
              ? {
                  amount: Number(agreementForm.deposit_amount || agreementForm.security_deposit),
                  credit_account_id: Number(agreementForm.deposit_account_id),
                  mode_of_payment: agreementForm.deposit_mode,
                  ...(agreementForm.deposit_mode === "Cheque"
                    ? {
                        cheque_date: agreementForm.deposit_cheque_date || null,
                        cheque_clearing_date: agreementForm.deposit_cheque_clearing_date || null,
                      }
                    : {}),
                  ...paymentDetailsPayload(agreementForm.deposit_mode, agreementForm.deposit_details),
                }
              : null,
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
      queryClient.invalidateQueries({ queryKey: ["pending-cheques"] });
      queryClient.invalidateQueries({ queryKey: ["units"] });
      queryClient.invalidateQueries({ queryKey: ["land-properties"] });
      setAgreementModalOpen(false);
      setAgreementForm(emptyAgreementForm);
      setAgreementError(null);
    },
    onError: (err: unknown) => setAgreementError(apiErrorMessage(err, "Failed to create agreement.")),
  });

  const terminateAgreement = useMutation({
    mutationFn: async (id: number) =>
      (await api.post<RentAgreement>(`/rentals/agreements/${id}/terminate`, null, {
        params: { end_date: todayIso() },
      })).data,
    onSuccess: async (updated) => {
      queryClient.invalidateQueries({ queryKey: ["rentals", "agreements"] });
      queryClient.invalidateQueries({ queryKey: ["units"] });
      queryClient.invalidateQueries({ queryKey: ["land-properties"] });
      setDetailAgreement(updated);
      toast.success("Agreement terminated.");
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to terminate agreement.")),
  });

  // ---- Renew: same tenant + unit/property, a new term (new agreement no.) ----
  const [renewFrom, setRenewFrom] = React.useState<RentAgreement | null>(null);
  const [renewForm, setRenewForm] = React.useState({
    start_date: "",
    monthly_rent: "",
    duration_months: "",
    security_deposit: "",
    narration: "",
  });
  const openRenew = (a: RentAgreement) => {
    // New term starts the month after the old one ends.
    const start = new Date(`${a.start_date}T00:00:00Z`);
    start.setUTCMonth(start.getUTCMonth() + a.duration_months);
    setRenewForm({
      start_date: start.toISOString().slice(0, 10),
      monthly_rent: String(a.monthly_rent),
      duration_months: String(a.duration_months),
      security_deposit: String(a.security_deposit),
      narration: "",
    });
    setRenewFrom(a);
  };

  const renewAgreement = useMutation({
    mutationFn: async () =>
      (
        await api.post<RentAgreement>(`/rentals/agreements/${renewFrom!.id}/renew`, {
          agreement_date: todayIso(),
          start_date: renewForm.start_date,
          monthly_rent: Number(renewForm.monthly_rent),
          duration_months: Number(renewForm.duration_months),
          security_deposit: Number(renewForm.security_deposit || 0),
          narration: renewForm.narration || null,
        })
      ).data,
    onSuccess: (renewed) => {
      queryClient.invalidateQueries({ queryKey: ["rentals", "agreements"] });
      setRenewFrom(null);
      setDetailAgreement(renewed);
      toast.success(`Renewed as ${renewed.agreement_no}.`);
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to renew agreement.")),
  });

  // Deleting one or more agreements (one row, or every agreement of a source).
  // The backend frees the unit/property and refuses while receipts exist.
  const deleteAgreement = useMutation({
    mutationFn: async (ids: number[]) => {
      for (const id of ids) await api.delete(`/rentals/agreements/${id}`);
    },
    onSuccess: (_, ids) => {
      setDetailAgreement(null);
      toast.success(ids.length > 1 ? `${ids.length} agreements deleted.` : "Agreement deleted.");
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to delete agreement.")),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["rentals", "agreements"] });
      queryClient.invalidateQueries({ queryKey: ["units"] });
      queryClient.invalidateQueries({ queryKey: ["land-properties"] });
    },
  });
  const confirmDeleteAgreements = async (list: RentAgreement[]) => {
    const nos = list.map((a) => a.agreement_no).join(", ");
    const ok = await confirm(
      `Permanently delete rent agreement ${nos}? The ${list.length > 1 ? "units/properties go" : "unit/property goes"} back to Available. Any rent receipts must be deleted first.`,
      { danger: true, confirmLabel: "Delete" },
    );
    if (ok) deleteAgreement.mutate(list.map((a) => a.id));
  };

  const createReceipt = useMutation({
    mutationFn: async () =>
      (
        await api.post<RentReceipt>("/rentals/receipts", {
          receipt_date: receiptForm.receipt_date || todayIso(),
          receipt_type: receiptForm.receipt_type,
          agreement_id: detailAgreement!.id,
          credit_account_id: Number(receiptForm.credit_account_id),
          amount: Number(receiptForm.amount),
          mode_of_payment: receiptForm.mode_of_payment,
          ...(receiptForm.mode_of_payment === "Cheque"
            ? {
                cheque_date: receiptForm.cheque_date || null,
                cheque_clearing_date: receiptForm.cheque_clearing_date || null,
              }
            : {}),
          ...paymentDetailsPayload(receiptForm.mode_of_payment, receiptForm),
        })
      ).data,
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
      queryClient.invalidateQueries({ queryKey: ["pending-cheques"] });
      await refreshDetail(detailAgreement!.id);
      setReceiptModalOpen(false);
      toast.success(`${receiptForm.receipt_type === "Rent" ? "Rent" : "Security deposit"} receipt recorded.`);
      setReceiptForm(emptyReceiptForm);
      setReceiptError(null);
    },
    onError: (err: unknown) => setReceiptError(apiErrorMessage(err, "Failed to record receipt.")),
  });

  const updateRentChequeStatus = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: "Cleared" | "Bounced" }) =>
      (await api.patch<RentReceipt>(`/rentals/receipts/${id}/cheque-status`, { status })).data,
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
      queryClient.invalidateQueries({ queryKey: ["pending-cheques"] });
      if (detailAgreement) await refreshDetail(detailAgreement.id);
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to update cheque status.")),
  });

  const openReceiptModal = (type: RentReceiptType) => {
    const depositDue = detailAgreement
      ? Math.max(Number(detailAgreement.security_deposit) - depositReceived(receipts), 0)
      : 0;
    setReceiptForm({
      ...emptyReceiptForm,
      receipt_type: type,
      amount: type === "Security Deposit" && depositDue > 0 ? String(depositDue) : "",
      mode_of_payment: type === "Rent" ? detailAgreement?.rent_payment_mode || "Cash" : "Cash",
    });
    setReceiptError(null);
    setReceiptModalOpen(true);
  };

  const deleteReceipt = useMutation({
    mutationFn: async (id: number) => api.delete(`/rentals/receipts/${id}`),
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ["rentals"] });
      if (detailAgreement) await refreshDetail(detailAgreement.id);
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to delete receipt.")),
  });

  // Portions already let out per unit/property, from its active agreements.
  // Rented ones stay selectable: another tenant can take a different portion.
  // One rented as a whole is split by naming the portion its tenant keeps.
  const activePortions = (kind: "unit" | "property", id: number) =>
    (agreements ?? []).filter(
      (a) => a.status === "Active" && (kind === "unit" ? a.unit_id === id : a.land_property_id === id),
    );
  const rentedNote = (kind: "unit" | "property", id: number) => {
    const active = activePortions(kind, id);
    const parts = active.map((a) => `${a.portion ?? "whole"} (${a.tenant.name})`);
    return parts.length ? ` — Rented: ${parts.join(", ")}` : " — Rented";
  };
  const targetOptions =
    agreementForm.target_type === "unit"
      ? [...(availableUnits ?? []), ...(rentedUnits ?? [])]
      : [...(availableProperties ?? []), ...(rentedProperties ?? [])];
  const selectedWholeHolder = agreementForm.target_id
    ? activePortions(agreementForm.target_type, Number(agreementForm.target_id)).find((a) => !a.portion) ?? null
    : null;
  const selectedIsRented =
    !!agreementForm.target_id &&
    (agreementForm.target_type === "unit" ? rentedUnits : rentedProperties)?.some(
      (t) => t.id === Number(agreementForm.target_id),
    );

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-navy-950 dark:text-white">Rentals</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Shops and extra properties rented out to tenants — monthly schedule, collections and
            accounting handled the same way as a sale booking.
          </p>
        </div>
        {tab !== "tenants" ? (
          <Button onClick={() => setAgreementModalOpen(true)}>
            <Plus className="h-4 w-4" />
            New Agreement
          </Button>
        ) : (
          <Button onClick={() => setTenantModalOpen(true)}>
            <Plus className="h-4 w-4" />
            Add Tenant
          </Button>
        )}
      </div>

      <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-navy-700">
        {(
          [
            { key: "agreements", label: "Agreements" },
            { key: "income", label: "Income by Source" },
            { key: "tenants", label: "Tenants" },
          ] as { key: RentalTab; label: string }[]
        ).map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-4 py-2.5 text-sm font-medium transition-colors ${
              tab === t.key
                ? "border-b-2 border-brand-600 text-brand-700"
                : "text-slate-500 dark:text-slate-400 hover:text-navy-800 dark:text-slate-200"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "agreements" && (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">Agreement</th>
                <th className="px-5 py-3 font-medium">Tenant</th>
                <th className="px-5 py-3 font-medium">Rented</th>
                <th className="px-5 py-3 font-medium">Monthly Rent</th>
                <th className="px-5 py-3 font-medium">Next Due</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
              {agreementsLoading && <TableRowsSkeleton cols={7} />}
              {!agreementsLoading && agreements?.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                    No rent agreements yet. Click "New Agreement" to rent out a shop or a property.
                  </td>
                </tr>
              )}
              {agreements?.map((a) => (
                <tr
                  key={a.id}
                  onClick={() => setDetailAgreement(a)}
                  className="cursor-pointer transition-colors hover:bg-slate-100 dark:hover:bg-navy-800"
                >
                  <td className="px-5 py-3 font-mono text-navy-900 dark:text-slate-100">{a.agreement_no}</td>
                  <td className="px-5 py-3 text-navy-900 dark:text-slate-100">{a.tenant.name}</td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1.5">
                      {a.unit ? <Building2 className="h-3.5 w-3.5" /> : <MapPin className="h-3.5 w-3.5" />}
                      {targetLabel(a, projectName)}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-navy-900 dark:text-slate-100">
                    PKR {Number(a.monthly_rent).toLocaleString()}
                  </td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                    {a.status === "Active" ? nextDueLabel(a) : "—"}
                  </td>
                  <td className="px-5 py-3">
                    <RentAgreementStatusBadge status={a.status} />
                  </td>
                  <td className="px-5 py-3 text-right">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        confirmDeleteAgreements([a]);
                      }}
                      title="Delete agreement"
                      className="rounded-md p-1.5 text-slate-400 hover:bg-danger-50 hover:text-danger-500 dark:text-slate-500"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {tab === "income" && (
        <div className="space-y-3">
          <p className="rounded-lg bg-slate-50 px-4 py-2.5 text-sm text-slate-600 dark:bg-navy-800/60 dark:text-slate-300">
            Rent is tracked separately by where it comes from. It is <strong>not</strong> added to any
            project's sales or profit. Land/plot expenses (Expenses &gt; Office, charged to a land/plot) are
            shown against that property only.
          </p>
          <Card className="overflow-hidden">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-3 font-medium">Source</th>
                  <th className="px-5 py-3 font-medium">Agreements</th>
                  <th className="px-5 py-3 text-right font-medium">Rent Collected</th>
                  <th className="px-5 py-3 text-right font-medium">Overdue</th>
                  <th className="px-5 py-3 text-right font-medium">Land Expenses</th>
                  <th className="px-5 py-3 text-right font-medium">Net</th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                {incomeBySource.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                      No rent agreements yet.
                    </td>
                  </tr>
                )}
                {incomeBySource.map((r) => (
                  <tr key={r.key}>
                    <td className="px-5 py-3 text-navy-900 dark:text-slate-100">
                      <span className="inline-flex items-center gap-1.5">
                        {r.kind === "project" ? (
                          <Building2 className="h-3.5 w-3.5 text-slate-400" />
                        ) : (
                          <MapPin className="h-3.5 w-3.5 text-slate-400" />
                        )}
                        {r.name}
                      </span>
                      <span className="block text-xs text-slate-400 dark:text-slate-500">
                        {r.kind === "project" ? "Project shops / units" : "Personal land / plot"}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                      {r.agreements} ({r.active} active)
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums text-success-700">
                      PKR {r.collected.toLocaleString()}
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums text-danger-600">
                      {r.outstanding > 0 ? `PKR ${r.outstanding.toLocaleString()}` : "—"}
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums text-slate-500 dark:text-slate-400">
                      {r.expenses === null ? "—" : `PKR ${r.expenses.toLocaleString()}`}
                    </td>
                    <td className="px-5 py-3 text-right font-medium tabular-nums text-navy-900 dark:text-slate-100">
                      PKR {(r.collected - (r.expenses ?? 0)).toLocaleString()}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <button
                        onClick={() =>
                          confirmDeleteAgreements(
                            (agreements ?? []).filter((a) => r.agreementIds.includes(a.id)),
                          )
                        }
                        title={`Delete this source's rent agreement${r.agreements > 1 ? "s" : ""}`}
                        className="rounded-md p-1.5 text-slate-400 hover:bg-danger-50 hover:text-danger-500 dark:text-slate-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      {tab === "tenants" && (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">Name</th>
                <th className="px-5 py-3 font-medium">CNIC</th>
                <th className="px-5 py-3 font-medium">Mobile</th>
                <th className="px-5 py-3 font-medium">Address</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
              {tenantsLoading && <TableRowsSkeleton cols={5} />}
              {!tenantsLoading && tenants?.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                    No tenants yet. Click "Add Tenant" to get started.
                  </td>
                </tr>
              )}
              {tenants?.map((t) => (
                <tr key={t.id} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                  <td className="px-5 py-3 text-navy-900 dark:text-slate-100">{t.name}</td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{t.cnic ?? "—"}</td>
                  <td className="px-5 py-3 font-mono text-slate-500 dark:text-slate-400">{t.mobile ?? "—"}</td>
                  <td className="px-5 py-3 max-w-xs truncate text-slate-500 dark:text-slate-400">
                    {t.address ?? "—"}
                  </td>
                  <td className="px-5 py-3 text-right">
                    <button
                      onClick={async () => {
                        const ok = await confirm("Delete this tenant?", { danger: true, confirmLabel: "Delete" });
                        if (ok) deleteTenant.mutate(t.id);
                      }}
                      title="Delete tenant"
                      className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-danger-50 hover:text-danger-500"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {/* ---- Add Tenant Modal ---- */}
      <Modal open={tenantModalOpen} onClose={() => setTenantModalOpen(false)} title="Add Tenant">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!isCompleteCnic(tenantForm.cnic)) {
              toast.error("CNIC must have 13 digits (e.g. 42101-1234567-1).");
              return;
            }
            if (!isCompletePhone(tenantForm.mobile)) {
              toast.error("Mobile number looks incomplete (e.g. 0300-1234567).");
              return;
            }
            createTenant.mutate();
          }}
          className="space-y-4"
        >
          <div>
            <Label htmlFor="tenant_name">Name</Label>
            <Input
              id="tenant_name"
              required
              value={tenantForm.name}
              onChange={(e) => setTenantForm({ ...tenantForm, name: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="tenant_cnic">CNIC (optional)</Label>
              <Input
                id="tenant_cnic"
                inputMode="numeric"
                placeholder="42101-1234567-1"
                value={tenantForm.cnic}
                onChange={(e) => setTenantForm({ ...tenantForm, cnic: formatCnic(e.target.value) })}
              />
            </div>
            <div>
              <Label htmlFor="tenant_mobile">Mobile (optional)</Label>
              <Input
                id="tenant_mobile"
                type="tel"
                inputMode="tel"
                placeholder="0300-1234567"
                maxLength={20}
                value={tenantForm.mobile}
                onChange={(e) => setTenantForm({ ...tenantForm, mobile: onlyPhoneChars(e.target.value) })}
              />
            </div>
          </div>
          <div>
            <Label htmlFor="tenant_address">Address (optional)</Label>
            <Input
              id="tenant_address"
              value={tenantForm.address}
              onChange={(e) => setTenantForm({ ...tenantForm, address: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setTenantModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createTenant.isPending}>
              Add Tenant
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- New Agreement Modal ---- */}
      <Modal
        open={agreementModalOpen}
        onClose={() => {
          setAgreementModalOpen(false);
          setAgreementError(null);
        }}
        title="New Rent Agreement"
        description="Pick a tenant and a shop or property. An already-rented one can be let out again for a different portion (e.g. Ground Floor / 1st Floor)."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createAgreement.mutate();
          }}
          className="space-y-4"
        >
          {agreementError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">{agreementError}</p>
          )}
          <div>
            <Label htmlFor="agreement_tenant">Tenant</Label>
            <Select
              id="agreement_tenant"
              required
              value={agreementForm.tenant_id}
              onChange={(e) => setAgreementForm({ ...agreementForm, tenant_id: e.target.value })}
            >
              <option value="">Select tenant</option>
              {tenants?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} {t.mobile ? `(${t.mobile})` : ""}
                </option>
              ))}
            </Select>
            {(tenants?.length ?? 0) === 0 && (
              <p className="mt-1 text-xs text-slate-400">
                No tenants yet — add one from the Tenants tab first.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="agreement_target_type">Renting a...</Label>
              <Select
                id="agreement_target_type"
                value={agreementForm.target_type}
                onChange={(e) =>
                  setAgreementForm({
                    ...agreementForm,
                    target_type: e.target.value as "unit" | "property",
                    target_id: "",
                  })
                }
              >
                <option value="property">Land / Plot (personal)</option>
                <option value="unit">Project Unit / Shop</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="agreement_target">
                {agreementForm.target_type === "unit" ? "Unit" : "Property"}
              </Label>
              <Select
                id="agreement_target"
                required
                value={agreementForm.target_id}
                onChange={(e) => setAgreementForm({ ...agreementForm, target_id: e.target.value })}
              >
                <option value="">Select {agreementForm.target_type === "unit" ? "unit" : "property"}</option>
                {agreementForm.target_type === "unit"
                  ? [...new Set((targetOptions as Unit[]).map((u) => u.project_id))].map((pid) => (
                      <optgroup key={pid} label={projectName(pid)}>
                        {(targetOptions as Unit[])
                          .filter((u) => u.project_id === pid)
                          .map((u) => (
                            <option key={u.id} value={u.id}>
                              Unit {u.unit_number} ({u.unit_ref_no})
                              {u.status === "Rented" ? rentedNote("unit", u.id) : ""}
                            </option>
                          ))}
                      </optgroup>
                    ))
                  : (targetOptions as LandProperty[]).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.property_type} {p.property_ref_no} — {p.area_location}
                        {p.status === "Rented" ? rentedNote("property", p.id) : ""}
                      </option>
                    ))}
              </Select>
              {targetOptions.length === 0 && (
                <p className="mt-1 text-xs text-slate-400">
                  Nothing currently available to rent in this category.
                </p>
              )}
            </div>
          </div>

          <div>
            <Label htmlFor="agreement_portion">
              Portion {selectedIsRented ? "" : "(optional — leave empty for the whole property)"}
            </Label>
            <Input
              id="agreement_portion"
              placeholder="e.g. Ground Floor, 1st Floor"
              required={selectedIsRented}
              value={agreementForm.portion}
              onChange={(e) => setAgreementForm({ ...agreementForm, portion: e.target.value })}
            />
            {selectedIsRented && (
              <p className="mt-1 text-xs text-slate-400">
                This one is already rented — enter which part this tenant is taking.
              </p>
            )}
          </div>

          {selectedWholeHolder && (
            <div className="rounded-lg border border-warning-200 bg-warning-50 p-3 dark:border-warning-700/40 dark:bg-warning-500/10">
              <Label htmlFor="agreement_existing_portion">
                Portion {selectedWholeHolder.tenant.name} keeps ({selectedWholeHolder.agreement_no})
              </Label>
              <Input
                id="agreement_existing_portion"
                placeholder="e.g. Ground Floor"
                required
                value={agreementForm.existing_portion}
                onChange={(e) => setAgreementForm({ ...agreementForm, existing_portion: e.target.value })}
              />
              <p className="mt-1 text-xs text-warning-700 dark:text-warning-300">
                This is rented as a whole to {selectedWholeHolder.tenant.name}. Their agreement will be set to
                this portion, and this tenant gets the portion entered above with their own rent.
              </p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="agreement_rent">Monthly Rent (PKR)</Label>
              <Input
                id="agreement_rent"
                type="number"
                min="1"
                required
                value={agreementForm.monthly_rent}
                onChange={(e) => setAgreementForm({ ...agreementForm, monthly_rent: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="agreement_deposit">Security Deposit (optional)</Label>
              <Input
                id="agreement_deposit"
                type="number"
                min="0"
                value={agreementForm.security_deposit}
                onChange={(e) => setAgreementForm({ ...agreementForm, security_deposit: e.target.value })}
              />
            </div>
          </div>

          <div>
            <Label htmlFor="agreement_rent_mode">Rent Paid By</Label>
            <Select
              id="agreement_rent_mode"
              value={agreementForm.rent_payment_mode}
              onChange={(e) => setAgreementForm({ ...agreementForm, rent_payment_mode: e.target.value })}
            >
              {PAYMENT_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
            <p className="mt-1 text-xs text-slate-400">
              How the tenant pays the monthly rent. Each rent receipt starts on this mode; cheques can be
              marked Cleared or Bounced.
            </p>
          </div>

          {Number(agreementForm.security_deposit) > 0 && (
            <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              <label className="flex items-center gap-2 text-sm font-medium text-navy-900 dark:text-slate-100">
                <input
                  type="checkbox"
                  checked={agreementForm.deposit_now}
                  onChange={(e) =>
                    setAgreementForm({
                      ...agreementForm,
                      deposit_now: e.target.checked,
                      deposit_amount: agreementForm.deposit_amount || agreementForm.security_deposit,
                    })
                  }
                />
                Security deposit received now
              </label>
              {agreementForm.deposit_now && (
                <>
                  <div className="grid grid-cols-3 gap-4">
                    <div>
                      <Label htmlFor="deposit_amount">Amount (PKR)</Label>
                      <Input
                        id="deposit_amount"
                        type="number"
                        min="1"
                        max={agreementForm.security_deposit}
                        required
                        value={agreementForm.deposit_amount}
                        onChange={(e) => setAgreementForm({ ...agreementForm, deposit_amount: e.target.value })}
                      />
                    </div>
                    <div>
                      <Label htmlFor="deposit_mode">Mode of Payment</Label>
                      <Select
                        id="deposit_mode"
                        value={agreementForm.deposit_mode}
                        onChange={(e) => setAgreementForm({ ...agreementForm, deposit_mode: e.target.value })}
                      >
                        {PAYMENT_MODES.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="deposit_account">Received Into</Label>
                      <Select
                        id="deposit_account"
                        required
                        value={agreementForm.deposit_account_id}
                        onChange={(e) => setAgreementForm({ ...agreementForm, deposit_account_id: e.target.value })}
                      >
                        <option value="">Select account</option>
                        {cashBankAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>
                  <PaymentDetailsFields
                    idPrefix="dep"
                    mode={agreementForm.deposit_mode}
                    value={agreementForm.deposit_details}
                    onChange={(patch) =>
                      setAgreementForm({
                        ...agreementForm,
                        deposit_details: { ...agreementForm.deposit_details, ...patch },
                      })
                    }
                  />
                  {agreementForm.deposit_mode === "Cheque" && (
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <Label htmlFor="dep_cheque_date">Cheque Date</Label>
                        <Input
                          id="dep_cheque_date"
                          type="date"
                          value={agreementForm.deposit_cheque_date}
                          onChange={(e) => setAgreementForm({ ...agreementForm, deposit_cheque_date: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="dep_cash_date">Cash Date (reminder)</Label>
                        <Input
                          id="dep_cash_date"
                          type="date"
                          required
                          value={agreementForm.deposit_cheque_clearing_date}
                          onChange={(e) =>
                            setAgreementForm({ ...agreementForm, deposit_cheque_clearing_date: e.target.value })
                          }
                        />
                      </div>
                    </div>
                  )}
                  <p className="text-xs text-slate-400">
                    Saved as a Security Deposit receipt (a liability, not rent income). A cheque starts Pending
                    and can be marked Cleared or Bounced from the agreement.
                  </p>
                </>
              )}
              {!agreementForm.deposit_now && (
                <p className="text-xs text-slate-400">
                  Leave unticked if it will be paid later — record it from the agreement when it comes.
                </p>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="agreement_start">Start Date</Label>
              <Input
                id="agreement_start"
                type="date"
                required
                value={agreementForm.start_date}
                onChange={(e) => setAgreementForm({ ...agreementForm, start_date: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="agreement_duration">Duration (months)</Label>
              <Input
                id="agreement_duration"
                type="number"
                min="1"
                required
                value={agreementForm.duration_months}
                onChange={(e) => setAgreementForm({ ...agreementForm, duration_months: e.target.value })}
              />
            </div>
          </div>

          <div>
            <Label htmlFor="agreement_narration">Narration (optional)</Label>
            <Input
              id="agreement_narration"
              value={agreementForm.narration}
              onChange={(e) => setAgreementForm({ ...agreementForm, narration: e.target.value })}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setAgreementModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createAgreement.isPending}>
              Create Agreement
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Agreement Detail Modal ---- */}
      <Modal
        open={!!detailAgreement}
        onClose={() => setDetailAgreement(null)}
        title={detailAgreement?.agreement_no ?? ""}
        description={detailAgreement ? `${detailAgreement.tenant.name} — ${targetLabel(detailAgreement)}` : undefined}
      >
        {detailAgreement && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <RentAgreementStatusBadge status={detailAgreement.status} />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => window.open(`/rentals/agreements/${detailAgreement.id}/print`, "_blank")}
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print Agreement
                </Button>
                {/* An expired (renewed) agreement can still have old rent to collect. */}
                {detailAgreement.status === "Expired" && (
                  <Button size="sm" onClick={() => openReceiptModal("Rent")}>
                    <ReceiptIcon className="h-3.5 w-3.5" />
                    Record Receipt
                  </Button>
                )}
                {detailAgreement.status === "Active" && (
                  <>
                    <Button size="sm" onClick={() => openReceiptModal("Rent")}>
                      <ReceiptIcon className="h-3.5 w-3.5" />
                      Record Receipt
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => openRenew(detailAgreement)}>
                      <RefreshCw className="h-3.5 w-3.5" />
                      Renew
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        const ok = await confirm("Terminate this rent agreement today?", {
                          confirmLabel: "Terminate",
                        });
                        if (ok) terminateAgreement.mutate(detailAgreement.id);
                      }}
                    >
                      Terminate
                    </Button>
                  </>
                )}
                <button
                  onClick={() => confirmDeleteAgreements([detailAgreement])}
                  title="Delete agreement"
                  className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-danger-50 hover:text-danger-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 text-sm">
              <div>
                <p className="text-xs text-slate-400">Monthly Rent</p>
                <p className="font-medium text-navy-900 dark:text-slate-100">
                  PKR {Number(detailAgreement.monthly_rent).toLocaleString()}
                </p>
                <p className="text-xs text-slate-400">Paid by {detailAgreement.rent_payment_mode}</p>
              </div>
              <div>
                <p className="text-xs text-slate-400">Security Deposit</p>
                <p className="font-medium text-navy-900 dark:text-slate-100">
                  PKR {Number(detailAgreement.security_deposit).toLocaleString()}
                </p>
                {Number(detailAgreement.security_deposit) > 0 &&
                  (() => {
                    const got = depositReceived(receipts);
                    const due = Number(detailAgreement.security_deposit) - got;
                    return due > 0 ? (
                      <button
                        type="button"
                        onClick={() => openReceiptModal("Security Deposit")}
                        className="text-xs font-medium text-warning-700 hover:underline"
                      >
                        PKR {due.toLocaleString()} not received yet — record it
                      </button>
                    ) : (
                      <p className="text-xs text-success-700">Received</p>
                    );
                  })()}
              </div>
              <div>
                <p className="text-xs text-slate-400">Start Date</p>
                <p className="font-medium text-navy-900 dark:text-slate-100">{detailAgreement.start_date}</p>
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                Monthly Schedule
              </p>
              <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-navy-700">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-3 py-2 font-medium">Month</th>
                      <th className="px-3 py-2 font-medium">Due Date</th>
                      <th className="px-3 py-2 font-medium">Amount</th>
                      <th className="px-3 py-2 font-medium">Paid</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                    {detailAgreement.schedule_lines.map((l) => (
                      <tr key={l.id}>
                        <td className="px-3 py-2">{l.month_no}</td>
                        <td className="px-3 py-2 text-slate-500 dark:text-slate-400">{l.due_date}</td>
                        <td className="px-3 py-2">{Number(l.amount).toLocaleString()}</td>
                        <td className="px-3 py-2">
                          {Number(l.paid_amount) >= Number(l.amount) ? (
                            <span className="text-success-700">Paid</span>
                          ) : Number(l.paid_amount) > 0 ? (
                            <span className="text-warning-700">
                              {Number(l.paid_amount).toLocaleString()} partial
                            </span>
                          ) : (
                            <span className="text-slate-400">Due</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {receipts && receipts.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Receipts
                </p>
                <div className="space-y-1.5">
                  {receipts.map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-sm dark:border-navy-800"
                    >
                      <span className="text-navy-900 dark:text-slate-100">
                        {r.receipt_no} · {r.receipt_date} · PKR {Number(r.amount).toLocaleString()} ·{" "}
                        {r.mode_of_payment}
                        {r.receipt_type === "Security Deposit" && (
                          <span className="ml-1.5 rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-700">
                            Deposit
                          </span>
                        )}
                        <ChequeStatusChip r={r} />
                        {paymentDetailsSummary(r.mode_of_payment, r) && (
                          <span className="block text-xs text-slate-400">
                            {paymentDetailsSummary(r.mode_of_payment, r)}
                          </span>
                        )}
                        {r.cheque_status === "Pending" && (
                          <span className="mt-1 flex gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              onClick={() => updateRentChequeStatus.mutate({ id: r.id, status: "Cleared" })}
                            >
                              Mark Cleared
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="danger"
                              onClick={async () => {
                                const ok = await confirm(
                                  `Mark cheque ${r.cheque_no ?? ""} as bounced? This receipt will be reversed.`,
                                  { danger: true, confirmLabel: "Mark Bounced" },
                                );
                                if (ok) updateRentChequeStatus.mutate({ id: r.id, status: "Bounced" });
                              }}
                            >
                              Mark Bounced
                            </Button>
                          </span>
                        )}
                        {r.cheque_status === "Bounced" && (
                          <button
                            type="button"
                            onClick={() => updateRentChequeStatus.mutate({ id: r.id, status: "Cleared" })}
                            className="mt-1 block text-[11px] font-medium text-slate-500 hover:underline"
                          >
                            Re-presented and cleared? Mark Cleared
                          </button>
                        )}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => window.open(`/rentals/receipts/${r.id}/print`, "_blank")}
                          title="Print receipt"
                          className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-navy-700 dark:hover:bg-navy-800"
                        >
                          <Printer className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={async () => {
                            const ok = await confirm("Delete this receipt?", { danger: true, confirmLabel: "Delete" });
                            if (ok) deleteReceipt.mutate(r.id);
                          }}
                          className="rounded-md p-1 text-slate-400 hover:bg-danger-50 hover:text-danger-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* ---- Record Receipt Modal ---- */}
      <Modal
        open={receiptModalOpen}
        onClose={() => {
          setReceiptModalOpen(false);
          setReceiptError(null);
        }}
        title={receiptForm.receipt_type === "Rent" ? "Record Rent Receipt" : "Record Security Deposit"}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createReceipt.mutate();
          }}
          className="space-y-4"
        >
          {receiptError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">{receiptError}</p>
          )}
          <div className="grid grid-cols-3 gap-4">
            <div>
              <Label htmlFor="receipt_type">For</Label>
              <Select
                id="receipt_type"
                value={receiptForm.receipt_type}
                onChange={(e) => openReceiptModal(e.target.value as RentReceiptType)}
              >
                <option value="Rent">Rent</option>
                <option value="Security Deposit">Security Deposit</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="receipt_amount">Amount (PKR)</Label>
              <Input
                id="receipt_amount"
                type="number"
                min="1"
                required
                value={receiptForm.amount}
                onChange={(e) => setReceiptForm({ ...receiptForm, amount: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="receipt_date">Date</Label>
              <Input
                id="receipt_date"
                type="date"
                required
                value={receiptForm.receipt_date || todayIso()}
                onChange={(e) => setReceiptForm({ ...receiptForm, receipt_date: e.target.value })}
              />
            </div>
          </div>
          {receiptForm.receipt_type === "Security Deposit" && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Booked to Security Deposits (Tenants) — a liability returned to the tenant later, not rental
              income. It doesn't pay any month's rent.
            </p>
          )}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="receipt_mode">Mode of Payment</Label>
              <Select
                id="receipt_mode"
                value={receiptForm.mode_of_payment}
                onChange={(e) => setReceiptForm({ ...receiptForm, mode_of_payment: e.target.value })}
              >
                <option value="Cash">Cash</option>
                <option value="Cheque">Cheque</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Online">Online</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="receipt_account">Received Into</Label>
              <Select
                id="receipt_account"
                required
                value={receiptForm.credit_account_id}
                onChange={(e) => setReceiptForm({ ...receiptForm, credit_account_id: e.target.value })}
              >
                <option value="">Select account</option>
                {cashBankAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <PaymentDetailsFields
            idPrefix="rr"
            mode={receiptForm.mode_of_payment}
            value={receiptForm}
            onChange={(patch) => setReceiptForm({ ...receiptForm, ...patch })}
          />
          {receiptForm.mode_of_payment === "Cheque" && (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="rr_cheque_date">Cheque Date</Label>
                <Input
                  id="rr_cheque_date"
                  type="date"
                  value={receiptForm.cheque_date}
                  onChange={(e) => setReceiptForm({ ...receiptForm, cheque_date: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="rr_cash_date">Cash Date (reminder)</Label>
                <Input
                  id="rr_cash_date"
                  type="date"
                  required
                  value={receiptForm.cheque_clearing_date}
                  onChange={(e) => setReceiptForm({ ...receiptForm, cheque_clearing_date: e.target.value })}
                />
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setReceiptModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createReceipt.isPending}>
              Record Receipt
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Renew Agreement Modal ---- */}
      <Modal
        open={!!renewFrom}
        onClose={() => setRenewFrom(null)}
        title={`Renew ${renewFrom?.agreement_no ?? ""}`}
        description={
          renewFrom
            ? `${renewFrom.tenant.name} — ${targetLabel(renewFrom)}. A new agreement is created for the next term; this one is marked Expired, and any rent still unpaid on it can still be collected.`
            : undefined
        }
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            renewAgreement.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="renew_rent">Monthly Rent (PKR)</Label>
              <Input
                id="renew_rent"
                type="number"
                min="1"
                required
                value={renewForm.monthly_rent}
                onChange={(e) => setRenewForm({ ...renewForm, monthly_rent: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="renew_deposit">Security Deposit</Label>
              <Input
                id="renew_deposit"
                type="number"
                min="0"
                value={renewForm.security_deposit}
                onChange={(e) => setRenewForm({ ...renewForm, security_deposit: e.target.value })}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="renew_start">New Start Date</Label>
              <Input
                id="renew_start"
                type="date"
                required
                value={renewForm.start_date}
                onChange={(e) => setRenewForm({ ...renewForm, start_date: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="renew_duration">Duration (months)</Label>
              <Input
                id="renew_duration"
                type="number"
                min="1"
                required
                value={renewForm.duration_months}
                onChange={(e) => setRenewForm({ ...renewForm, duration_months: e.target.value })}
              />
            </div>
          </div>

          <div>
            <Label htmlFor="renew_narration">Narration (optional)</Label>
            <Input
              id="renew_narration"
              placeholder={renewFrom ? `Renewal of ${renewFrom.agreement_no}` : undefined}
              value={renewForm.narration}
              onChange={(e) => setRenewForm({ ...renewForm, narration: e.target.value })}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setRenewFrom(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={renewAgreement.isPending}>
              Renew Agreement
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
