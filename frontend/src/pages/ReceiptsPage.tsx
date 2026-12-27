import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Clock,
  Forward,
  MessageCircle,
  Pencil,
  Plus,
  Printer,
  Receipt as ReceiptIcon,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Input, Label, Select } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import { SendMessageModal } from "../components/communication/SendMessageModal";
import { TableRowsSkeleton } from "../components/ui/Skeleton";
import { toast, apiErrorMessage } from "../lib/toast";
import { confirm } from "../lib/confirm";
import { useAuthStore } from "../store/authStore";
import {
  PaymentDetailsFields,
  emptyPaymentDetails,
  isTransferMode,
  paymentDetailsFromRecord,
  paymentDetailsPayload,
  paymentDetailsSummary,
} from "../components/payments/PaymentDetailsFields";
import type {
  Account,
  Booking,
  ChequeForward,
  Project,
  Receipt,
  ReceiptPaymentType,
  ScheduleFrequency,
} from "../types";

const paymentTypes: ReceiptPaymentType[] = [
  "Booking",
  "Installment",
  "Extra Charges",
  "Documentation Charges",
];
const paymentModes = ["Cash", "Cheque", "Bank Transfer", "Online"];
const frequencies: ScheduleFrequency[] = ["Monthly", "Quarterly", "Half-Yearly", "Yearly"];

const todayIso = () => new Date().toISOString().slice(0, 10);

const emptyNewPlanForm = () => ({
  no_of_installments: "",
  frequency: "Monthly" as ScheduleFrequency,
  start_date: todayIso(),
});

const makeEmptyForm = () => ({
  receipt_date: todayIso(),
  booking_id: "",
  amount: "",
  payment_type: "Installment" as ReceiptPaymentType,
  mode_of_payment: "Cash",
  cheque_date: "",
  cheque_clearing_date: "",
  ...emptyPaymentDetails(),
  credit_account_id: "",
  narration: "",
  schedule_line_id: "",
});

// Cheque no./bank and Bank Transfer / Online from/to accounts — only the
// fields for the chosen mode are sent.
function transferPayload(form: ReturnType<typeof makeEmptyForm>) {
  return paymentDetailsPayload(form.mode_of_payment, form);
}

function bookingSummary(booking: Booking) {
  const paid = booking.schedule_lines.reduce((s, l) => s + Number(l.paid_amount), 0);
  const outstanding = Number(booking.total_price) - paid;
  const nextDue = booking.schedule_lines
    .slice()
    .sort((a, b) => a.due_date.localeCompare(b.due_date))
    .find((l) => Number(l.paid_amount) < Number(l.amount));
  return { paid, outstanding, nextDue };
}

export default function ReceiptsPage() {
  const queryClient = useQueryClient();
  const isAdmin = useAuthStore((s) => s.user?.role.is_admin) ?? false;
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingReceiptId, setEditingReceiptId] = React.useState<number | null>(null);
  const [form, setForm] = React.useState(makeEmptyForm);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [messageReceipt, setMessageReceipt] = React.useState<Receipt | null>(null);
  const [filterProjectId, setFilterProjectId] = React.useState("");
  const [view, setView] = React.useState<"receipts" | "forwards">("receipts");
  const [forwardSearch, setForwardSearch] = React.useState("");
  // ?q= comes from the top search bar when a customer or booking is picked
  // while on this page.
  const [searchParams, setSearchParams] = useSearchParams();
  const receiptSearch = searchParams.get("q") ?? "";
  const setReceiptSearch = (q: string) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (q) next.set("q", q);
        else next.delete("q");
        return next;
      },
      { replace: true },
    );

  const { data: receipts, isLoading } = useQuery({
    queryKey: ["receipts", filterProjectId],
    queryFn: async () =>
      (
        await api.get<Receipt[]>("/receipts/", {
          params: { project_id: filterProjectId || undefined },
        })
      ).data,
  });

  const { data: bookings } = useQuery({
    queryKey: ["bookings"],
    queryFn: async () => (await api.get<Booking[]>("/bookings/")).data,
  });

  const { data: projects } = useQuery({
    queryKey: ["projects"],
    queryFn: async () => (await api.get<Project[]>("/projects/")).data,
  });

  const { data: accounts } = useQuery({
    queryKey: ["accounts"],
    queryFn: async () => (await api.get<Account[]>("/accounts/")).data,
  });

  const cashBankAccounts = accounts?.filter((a) => a.nature === "Asset" && !a.is_control) ?? [];
  const bookableBookings = bookings?.filter((b) => b.status !== "Cancelled") ?? [];
  const selectedBooking = bookableBookings.find((b) => b.id === Number(form.booking_id));
  const summary = selectedBooking ? bookingSummary(selectedBooking) : null;
  const unpaidLines = selectedBooking
    ? selectedBooking.schedule_lines
        .filter((l) => Number(l.paid_amount) < Number(l.amount))
        .slice()
        .sort((a, b) => a.due_date.localeCompare(b.due_date))
    : [];
  // What's left on this booking with no schedule line covering it yet — e.g.
  // a booking created with only a down payment and no installment plan.
  const unscheduledRemaining = selectedBooking
    ? Math.round(
        (Number(selectedBooking.total_price) -
          selectedBooking.schedule_lines.reduce((s, l) => s + Number(l.amount), 0)) *
          100,
      ) / 100
    : 0;

  // Live readout for whatever's typed in Amount — how much of it lands on
  // which installments, what (if anything) is left outstanding after, and a
  // clear warning if it's more than the booking actually owes.
  const amountBreakdown = (() => {
    if (!summary) return null;
    const amt = Number(form.amount) || 0;
    if (amt <= 0) return null;
    const exceeds = Math.round((amt - summary.outstanding) * 100) / 100;
    if (exceeds > 0) return { exceeds, coveredCount: 0, partialLabel: null, leftoverAfter: 0 };

    let remaining = amt;
    let coveredCount = 0;
    let partialLabel: string | null = null;
    for (const line of unpaidLines) {
      const due = Number(line.amount) - Number(line.paid_amount);
      if (remaining >= due) {
        coveredCount += 1;
        remaining -= due;
      } else if (remaining > 0) {
        partialLabel = line.label;
        remaining = 0;
        break;
      } else {
        break;
      }
    }
    const leftoverAfter = Math.round((summary.outstanding - amt) * 100) / 100;
    return { exceeds: 0, coveredCount, partialLabel, leftoverAfter };
  })();

  const [newPlanForm, setNewPlanForm] = React.useState(emptyNewPlanForm);
  const [newPlanOpen, setNewPlanOpen] = React.useState(false);

  const createInstallmentPlan = useMutation({
    mutationFn: async () =>
      (
        await api.post(`/bookings/${form.booking_id}/installment-plans`, {
          label: "Installments",
          frequency: newPlanForm.frequency,
          no_of_installments: Number(newPlanForm.no_of_installments),
          total_amount: unscheduledRemaining,
          start_date: newPlanForm.start_date,
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["units"] }); // paid in full → Sold
      setNewPlanForm(emptyNewPlanForm());
      setNewPlanOpen(false);
      toast.success("Installment plan created for the remaining balance.");
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to create installment plan.")),
  });

  const resetForm = () => {
    setForm(makeEmptyForm());
    setFormError(null);
    setEditingReceiptId(null);
    setNewPlanForm(emptyNewPlanForm());
    setNewPlanOpen(false);
  };

  const startEdit = (r: Receipt) => {
    setForm({
      receipt_date: r.receipt_date,
      booking_id: String(r.booking_id),
      amount: String(r.amount),
      payment_type: r.payment_type,
      mode_of_payment: r.mode_of_payment,
      cheque_date: r.cheque_date ?? "",
      cheque_clearing_date: r.cheque_clearing_date ?? "",
      ...paymentDetailsFromRecord(r),
      credit_account_id: String(r.credit_account_id),
      narration: r.narration ?? "",
      schedule_line_id: "",
    });
    setFormError(null);
    setEditingReceiptId(r.id);
    setModalOpen(true);
  };

  const selectBooking = (bookingId: string) => {
    const booking = bookableBookings.find((b) => b.id === Number(bookingId));
    const suggested = booking ? bookingSummary(booking).nextDue : undefined;
    setForm({
      ...makeEmptyForm(),
      receipt_date: form.receipt_date,
      booking_id: bookingId,
      amount: suggested ? String(Number(suggested.amount) - Number(suggested.paid_amount)) : "",
      payment_type: suggested?.installment_no === 0 ? "Booking" : "Installment",
    });
    setNewPlanForm(emptyNewPlanForm());
    setNewPlanOpen(false);
  };

  const createReceipt = useMutation({
    mutationFn: async () =>
      (
        await api.post<Receipt>("/receipts/", {
          receipt_date: isAdmin ? form.receipt_date : todayIso(),
          booking_id: Number(form.booking_id),
          credit_account_id: Number(form.credit_account_id),
          amount: Number(form.amount),
          payment_type: form.payment_type,
          mode_of_payment: form.mode_of_payment,
          cheque_date: form.mode_of_payment === "Cheque" ? form.cheque_date || null : null,
          cheque_clearing_date:
            form.mode_of_payment === "Cheque" ? form.cheque_clearing_date || null : null,
          ...transferPayload(form),
          narration: form.narration || null,
          schedule_line_id: form.schedule_line_id ? Number(form.schedule_line_id) : null,
        })
      ).data,
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ["receipts"] });
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["units"] }); // paid in full → Sold
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      setModalOpen(false);
      resetForm();
      window.open(`/receipts/${created.id}/print`, "_blank");
    },
    onError: (err: unknown) => {
      const message = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setFormError(message ?? "Failed to save receipt");
    },
  });

  const updateReceipt = useMutation({
    mutationFn: async () =>
      (
        await api.put<Receipt>(`/receipts/${editingReceiptId}`, {
          receipt_date: form.receipt_date,
          booking_id: Number(form.booking_id),
          credit_account_id: Number(form.credit_account_id),
          amount: Number(form.amount),
          payment_type: form.payment_type,
          mode_of_payment: form.mode_of_payment,
          cheque_date: form.mode_of_payment === "Cheque" ? form.cheque_date || null : null,
          cheque_clearing_date:
            form.mode_of_payment === "Cheque" ? form.cheque_clearing_date || null : null,
          ...transferPayload(form),
          narration: form.narration || null,
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["receipts"] });
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["units"] }); // paid in full → Sold
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-cheques"] });
      setModalOpen(false);
      resetForm();
      toast.success("Receipt updated.");
    },
    onError: (err: unknown) => setFormError(apiErrorMessage(err, "Failed to update receipt")),
  });

  const deleteReceipt = useMutation({
    mutationFn: async (id: number) => api.delete(`/receipts/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["receipts"] });
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["units"] }); // paid in full → Sold
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
    },
    onError: (err: unknown) => {
      toast.error(apiErrorMessage(err, "Failed to delete receipt."));
    },
  });

  // ---- Forward a pending cheque to another party as payment ----
  const [forwardReceipt, setForwardReceipt] = React.useState<Receipt | null>(null);
  const [forwardForm, setForwardForm] = React.useState({
    forward_date: todayIso(),
    party_name: "",
    party_contact: "",
    debit_account_id: "",
    narration: "",
  });
  // What the cheque pays for: an expense, or a payable/liability it settles.
  const forwardAccounts =
    accounts?.filter((a) => (a.nature === "Expense" || a.nature === "Liability") && !a.is_control) ?? [];
  const openForward = (r: Receipt) => {
    setForwardForm({ forward_date: todayIso(), party_name: "", party_contact: "", debit_account_id: "", narration: "" });
    setForwardReceipt(r);
  };

  const invalidateChequeQueries = () => {
    queryClient.invalidateQueries({ queryKey: ["receipts"] });
    queryClient.invalidateQueries({ queryKey: ["bookings"] });
    queryClient.invalidateQueries({ queryKey: ["accounts"] });
    queryClient.invalidateQueries({ queryKey: ["pending-cheques"] });
  };

  const forwardCheque = useMutation({
    mutationFn: async () =>
      (
        await api.post<Receipt>(`/receipts/${forwardReceipt!.id}/forward`, {
          forward_date: forwardForm.forward_date,
          party_name: forwardForm.party_name,
          party_contact: forwardForm.party_contact || null,
          debit_account_id: Number(forwardForm.debit_account_id),
          narration: forwardForm.narration || null,
        })
      ).data,
    onSuccess: () => {
      invalidateChequeQueries();
      toast.success(`Cheque forwarded to ${forwardForm.party_name}.`);
      setForwardReceipt(null);
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to forward cheque.")),
  });

  const undoForward = useMutation({
    mutationFn: async (id: number) => (await api.delete<Receipt>(`/receipts/${id}/forward`)).data,
    onSuccess: () => {
      invalidateChequeQueries();
      toast.success("Forward undone — the cheque is back with you.");
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to undo forward.")),
  });

  // ---- A forwarded cheque bounced at the party: pay them another way ----
  const emptySettleForm = () => ({
    payment_date: todayIso(),
    amount: "",
    mode_of_payment: "Cash",
    ...emptyPaymentDetails(),
    credit_account_id: "",
    narration: "",
  });
  const [settleForward, setSettleForward] = React.useState<{ f: ChequeForward; r: Receipt } | null>(null);
  const [settleForm, setSettleForm] = React.useState(emptySettleForm);
  const openSettle = (f: ChequeForward, r: Receipt) => {
    setSettleForm({ ...emptySettleForm(), amount: String(f.balance_due) });
    setSettleForward({ f, r });
  };

  const settleBounced = useMutation({
    mutationFn: async () =>
      (
        await api.post<Receipt>(`/receipts/forwards/${settleForward!.f.id}/settlements`, {
          payment_date: settleForm.payment_date,
          amount: Number(settleForm.amount),
          mode_of_payment: settleForm.mode_of_payment,
          credit_account_id: Number(settleForm.credit_account_id),
          narration: settleForm.narration || null,
          ...paymentDetailsPayload(settleForm.mode_of_payment, settleForm),
        })
      ).data,
    onSuccess: () => {
      invalidateChequeQueries();
      toast.success(`Payment to ${settleForward!.f.party_name} recorded.`);
      setSettleForward(null);
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to record payment.")),
  });

  const deleteSettlement = useMutation({
    mutationFn: async (id: number) => (await api.delete<Receipt>(`/receipts/forward-settlements/${id}`)).data,
    onSuccess: () => {
      invalidateChequeQueries();
      toast.success("Payment deleted.");
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to delete payment.")),
  });

  const updateChequeStatus = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: "Cleared" | "Bounced" }) =>
      (await api.patch<Receipt>(`/receipts/${id}/cheque-status`, { status })).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["receipts"] });
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["units"] }); // paid in full → Sold
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-cheques"] });
    },
    onError: (err: unknown) => {
      toast.error(apiErrorMessage(err, "Failed to update cheque status."));
    },
  });

  // After a forwarded cheque bounces: what's been paid to the party instead,
  // what's still owed, and a button to pay the rest.
  const renderBouncedSettlement = (f: ChequeForward, r: Receipt) => {
    if (f.status !== "Bounced") return null;
    const settlements = f.settlements ?? [];
    return (
      <div className="mt-1 space-y-0.5 text-[11px]">
        {settlements.map((s) => (
          <div key={s.id} className="flex items-center gap-1 text-success-700">
            Paid {s.payment_date} · PKR {Number(s.amount).toLocaleString()} · {s.mode_of_payment}
            {paymentDetailsSummary(s.mode_of_payment, s) ? ` · ${paymentDetailsSummary(s.mode_of_payment, s)}` : ""} ·{" "}
            {s.credit_account.name} · {s.settlement_no}
            <button
              type="button"
              title="Delete this payment"
              onClick={async () => {
                const ok = await confirm(`Delete payment ${s.settlement_no} to ${f.party_name}?`, {
                  danger: true,
                  confirmLabel: "Delete",
                });
                if (ok) deleteSettlement.mutate(s.id);
              }}
              className="text-slate-400 hover:text-danger-500"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        ))}
        {f.balance_due > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-danger-600">
              PKR {Number(f.balance_due).toLocaleString()} owed to {f.party_name}
            </span>
            <Button type="button" size="sm" variant="secondary" onClick={() => openSettle(f, r)}>
              Pay {f.party_name}
            </Button>
          </div>
        ) : (
          <span className="font-medium text-success-700">Paid in place of the cheque</span>
        )}
      </div>
    );
  };

  // Every hand-on of a customer cheque, newest first, with the cheque it came from.
  const forwardHistory = React.useMemo(() => {
    const rows = (receipts ?? []).flatMap((r) => (r.forwards ?? []).map((f) => ({ f, r })));
    rows.sort((a, b) => b.f.forward_date.localeCompare(a.f.forward_date) || b.f.id - a.f.id);
    const terms = forwardSearch.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return rows;
    return rows.filter(({ f, r }) => {
      const hay = [
        f.forward_no,
        f.party_name,
        f.party_contact,
        f.debit_account.name,
        f.status,
        r.receipt_no,
        r.cheque_no,
        r.cheque_bank_name,
        r.booking.allottee.name,
        r.booking.project.project_name,
        r.booking.unit.unit_number,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [receipts, forwardSearch]);
  const forwardCount = (receipts ?? []).reduce((n, r) => n + (r.forwards ?? []).length, 0);

  const searchTerms = receiptSearch.toLowerCase().split(/\s+/).filter(Boolean);
  const visibleReceipts = (receipts ?? []).filter((r) => {
    if (searchTerms.length === 0) return true;
    const hay = [
      r.receipt_no,
      r.receipt_date,
      r.booking.booking_ref_no,
      r.booking.unit.unit_number,
      r.booking.allottee.name,
      r.booking.allottee.mobile,
      r.booking.allottee.cnic,
      r.booking.project.project_name,
      r.mode_of_payment,
      paymentDetailsSummary(r.mode_of_payment, r),
      String(r.amount),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return searchTerms.every((t) => hay.includes(t));
  });

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-navy-950 dark:text-white">Receipts</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Record installment payments and print the customer's payment slip.
          </p>
        </div>
        <Button onClick={() => setModalOpen(true)}>
          <Plus className="h-4 w-4" />
          New Receipt
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-sm dark:border-navy-700 dark:bg-navy-800">
          {(
            [
              ["receipts", "All Receipts"],
              ["forwards", `Forwarded Cheques (${forwardCount})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setView(key)}
              className={
                view === key
                  ? "rounded-md bg-brand-600 px-3 py-1.5 font-medium text-white"
                  : "rounded-md px-3 py-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-navy-700"
              }
            >
              {label}
            </button>
          ))}
        </div>
        <Select value={filterProjectId} onChange={(e) => setFilterProjectId(e.target.value)} className="w-56">
          <option value="">All Projects</option>
          {projects?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.project_name}
            </option>
          ))}
        </Select>
        {view === "receipts" && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={receiptSearch}
              onChange={(e) => setReceiptSearch(e.target.value)}
              placeholder="Search customer, booking, unit, receipt #…"
              className="w-80 pl-9 pr-8"
            />
            {receiptSearch && (
              <button
                type="button"
                onClick={() => setReceiptSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
        {view === "forwards" && (
          <Input
            value={forwardSearch}
            onChange={(e) => setForwardSearch(e.target.value)}
            placeholder="Search party, cheque #, customer…"
            className="w-72"
          />
        )}
      </div>

      {view === "forwards" && (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">Forward #</th>
                <th className="px-5 py-3 font-medium">Date</th>
                <th className="px-5 py-3 font-medium">Cheque</th>
                <th className="px-5 py-3 font-medium">Received From</th>
                <th className="px-5 py-3 font-medium">Forwarded To</th>
                <th className="px-5 py-3 font-medium">Paid For</th>
                <th className="px-5 py-3 text-right font-medium">Amount</th>
                <th className="px-5 py-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
              {isLoading && <TableRowsSkeleton rows={4} cols={8} />}
              {!isLoading && forwardHistory.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                    {forwardCount === 0
                      ? "No cheques have been forwarded yet."
                      : "No forwarded cheques match your search."}
                  </td>
                </tr>
              )}
              {forwardHistory.map(({ f, r }) => (
                <tr key={f.id} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                  <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">{f.forward_no}</td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{f.forward_date}</td>
                  <td className="px-5 py-3 text-navy-900 dark:text-slate-100">
                    #{r.cheque_no ?? "—"}
                    <div className="text-xs text-slate-400 dark:text-slate-500">
                      {[r.cheque_bank_name, r.cheque_date && `dated ${r.cheque_date}`].filter(Boolean).join(" · ")}
                    </div>
                  </td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                    <span className="text-navy-900 dark:text-slate-100">{r.booking.allottee.name}</span>
                    <div className="text-xs text-slate-400 dark:text-slate-500">
                      {r.receipt_no} · {r.receipt_date} · {r.booking.project.project_name} · {r.booking.unit.unit_number}
                    </div>
                  </td>
                  <td className="px-5 py-3 text-navy-900 dark:text-slate-100">
                    {f.party_name}
                    {f.party_contact && (
                      <div className="text-xs text-slate-400 dark:text-slate-500">{f.party_contact}</div>
                    )}
                    {f.narration && (
                      <div className="text-xs text-slate-400 dark:text-slate-500">{f.narration}</div>
                    )}
                  </td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{f.debit_account.name}</td>
                  <td className="px-5 py-3 text-right font-medium text-navy-900 dark:text-slate-100">
                    PKR {Number(r.amount).toLocaleString()}
                  </td>
                  <td className="px-5 py-3">
                    <span
                      className={
                        f.status === "Cleared"
                          ? "inline-flex rounded-full bg-success-50 px-2 py-0.5 text-[11px] font-medium text-success-700"
                          : f.status === "Bounced"
                            ? "inline-flex rounded-full bg-danger-50 px-2 py-0.5 text-[11px] font-medium text-danger-700"
                            : "inline-flex rounded-full bg-warning-50 px-2 py-0.5 text-[11px] font-medium text-warning-700"
                      }
                    >
                      {f.status === "Forwarded" ? "With party" : `${f.status} at party`}
                    </span>
                    {f.status_date && (
                      <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">{f.status_date}</div>
                    )}
                    {renderBouncedSettlement(f, r)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Card className={view === "forwards" ? "hidden" : "overflow-hidden"}>
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <tr>
              <th className="px-5 py-3 font-medium">Receipt #</th>
              <th className="px-5 py-3 font-medium">Date</th>
              <th className="px-5 py-3 font-medium">Project</th>
              <th className="px-5 py-3 font-medium">Booking / Unit</th>
              <th className="px-5 py-3 font-medium">Allottee</th>
              <th className="px-5 py-3 font-medium">Mode</th>
              <th className="px-5 py-3 text-right font-medium">Amount</th>
              <th className="px-5 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
            {isLoading && <TableRowsSkeleton rows={4} cols={8} />}
            {!isLoading && receipts?.length === 0 && (
              <tr>
                <td colSpan={8} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                  No receipts yet. Click "New Receipt" to record a payment.
                </td>
              </tr>
            )}
            {!isLoading && (receipts?.length ?? 0) > 0 && visibleReceipts.length === 0 && (
              <tr>
                <td colSpan={8} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                  No receipts match "{receiptSearch}".
                </td>
              </tr>
            )}
            {visibleReceipts.map((r) => (
              <tr key={r.id} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">{r.receipt_no}</td>
                <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{r.receipt_date}</td>
                <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{r.booking.project.project_name}</td>
                <td className="px-5 py-3 text-navy-900 dark:text-slate-100">
                  {r.booking.booking_ref_no} · {r.booking.unit.unit_number}
                </td>
                <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{r.booking.allottee.name}</td>
                <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                  {r.mode_of_payment}
                  {paymentDetailsSummary(r.mode_of_payment, r) && (
                    <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
                      {paymentDetailsSummary(r.mode_of_payment, r)}
                    </div>
                  )}
                  {r.mode_of_payment === "Cheque" && r.cheque_status && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {r.cheque_status === "Pending" && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-warning-50 px-2 py-0.5 text-[11px] font-medium text-warning-700">
                          <Clock className="h-3 w-3" />
                          Pending{r.cheque_clearing_date ? ` · ${r.cheque_clearing_date}` : ""}
                        </span>
                      )}
                      {r.cheque_status === "Cleared" && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-success-50 px-2 py-0.5 text-[11px] font-medium text-success-700">
                          <CheckCircle2 className="h-3 w-3" />
                          Cleared{r.cheque_clearing_date ? ` · ${r.cheque_clearing_date}` : ""}
                        </span>
                      )}
                      {r.cheque_status === "Bounced" && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-danger-50 px-2 py-0.5 text-[11px] font-medium text-danger-700">
                          <XCircle className="h-3 w-3" />
                          Bounced{r.cheque_clearing_date ? ` · ${r.cheque_clearing_date}` : ""}
                        </span>
                      )}
                      {(r.forwards ?? []).length > 0 && (
                        // Cheque history: received from the customer, then each hand-on.
                        <ul className="w-full space-y-0.5 border-l-2 border-slate-200 pl-2 text-[11px] text-slate-500 dark:border-navy-700 dark:text-slate-400">
                          <li>Received from customer · {r.receipt_date}</li>
                          {r.forwards.map((f) => (
                            <li key={f.id}>
                              <span className="font-medium text-navy-800 dark:text-slate-200">
                                Forwarded to {f.party_name}
                              </span>
                              {f.party_contact ? ` (${f.party_contact})` : ""} · {f.forward_date} · {f.forward_no} ·{" "}
                              {f.debit_account.name}
                              {f.status !== "Forwarded" && (
                                <span className={f.status === "Bounced" ? "text-danger-600" : "text-success-700"}>
                                  {" "}
                                  → {f.status} at party{f.status_date ? ` · ${f.status_date}` : ""}
                                </span>
                              )}
                              {renderBouncedSettlement(f, r)}
                            </li>
                          ))}
                        </ul>
                      )}
                      {r.cheque_status === "Pending" && (() => {
                        const forwarded = (r.forwards ?? []).find((f) => f.status === "Forwarded");
                        return (
                          <div className="flex w-full flex-wrap gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              onClick={() => updateChequeStatus.mutate({ id: r.id, status: "Cleared" })}
                            >
                              {forwarded ? "Cleared at Party" : "Mark Cleared"}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="danger"
                              onClick={async () => {
                                const ok = await confirm(
                                  forwarded
                                    ? `Cheque ${r.cheque_no ?? ""} bounced at ${forwarded.party_name}? The customer's payment and the payment to ${forwarded.party_name} will both be reversed.`
                                    : `Mark cheque ${r.cheque_no ?? ""} as bounced? This will reverse the payment.`,
                                  { danger: true, confirmLabel: "Mark Bounced" },
                                );
                                if (ok) updateChequeStatus.mutate({ id: r.id, status: "Bounced" });
                              }}
                            >
                              {forwarded ? "Bounced at Party" : "Mark Bounced"}
                            </Button>
                            {forwarded ? (
                              <button
                                type="button"
                                onClick={async () => {
                                  const ok = await confirm(
                                    `Undo forwarding this cheque to ${forwarded.party_name}? Use this only if it was entered by mistake — the payment to them is removed.`,
                                    { confirmLabel: "Undo Forward" },
                                  );
                                  if (ok) undoForward.mutate(r.id);
                                }}
                                className="text-[11px] font-medium text-slate-500 hover:underline"
                              >
                                Undo forward
                              </button>
                            ) : (
                              <Button type="button" size="sm" variant="secondary" onClick={() => openForward(r)}>
                                <Forward className="h-3.5 w-3.5" />
                                Forward
                              </Button>
                            )}
                          </div>
                        );
                      })()}
                      {r.cheque_status === "Bounced" && (
                        <div className="flex w-full gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={async () => {
                              const ok = await confirm(
                                `Mark cheque ${r.cheque_no ?? ""} as cleared? Use this if it was re-presented and this time went through — the payment will be re-applied.`,
                              );
                              if (ok) updateChequeStatus.mutate({ id: r.id, status: "Cleared" });
                            }}
                          >
                            Mark Cleared (Re-presented)
                          </Button>
                        </div>
                      )}
                      {r.cheque_status === "Cleared" && (
                        <div className="flex w-full gap-1.5">
                          <button
                            type="button"
                            onClick={async () => {
                              const ok = await confirm(
                                `Mark cheque ${r.cheque_no ?? ""} as bounced? This will reverse the payment.`,
                                { danger: true, confirmLabel: "Mark Bounced" },
                              );
                              if (ok) updateChequeStatus.mutate({ id: r.id, status: "Bounced" });
                            }}
                            className="text-[11px] font-medium text-danger-600 hover:underline"
                          >
                            Marked cleared by mistake? Mark Bounced instead
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </td>
                <td className="px-5 py-3 text-right font-medium text-navy-900 dark:text-slate-100">
                  PKR {Number(r.amount).toLocaleString()}
                </td>
                <td className="px-5 py-3">
                  <div className="flex items-center justify-end gap-1">
                    {r.booking.allottee.mobile && (
                      <button
                        onClick={() => setMessageReceipt(r)}
                        title="Send WhatsApp / SMS"
                        className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      onClick={() => window.open(`/receipts/${r.id}/print`, "_blank")}
                      title="Print / Download Slip"
                      className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                    >
                      <Printer className="h-3.5 w-3.5" />
                    </button>
                    {isAdmin && (
                      <button
                        onClick={() => startEdit(r)}
                        title="Edit receipt (admin only)"
                        className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      onClick={async () => {
                        const ok = await confirm(`Delete receipt "${r.receipt_no}"? This cannot be undone.`, {
                          danger: true,
                          confirmLabel: "Delete",
                        });
                        if (ok) deleteReceipt.mutate(r.id);
                      }}
                      title="Delete receipt"
                      className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-danger-50 hover:text-danger-500"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Modal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
          resetForm();
        }}
        title={editingReceiptId ? "Edit Receipt" : "New Receipt"}
        description={
          editingReceiptId
            ? "Correct a previously recorded receipt — admin only."
            : "Record a payment received against a booking's installment plan."
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setFormError(null);
            if (editingReceiptId) {
              updateReceipt.mutate();
            } else {
              createReceipt.mutate();
            }
          }}
          className="space-y-4"
        >
          {isAdmin && (
            <div>
              <Label htmlFor="r_receipt_date">Receipt Date</Label>
              <Input
                id="r_receipt_date"
                type="date"
                required
                max={todayIso()}
                value={form.receipt_date}
                onChange={(e) => setForm({ ...form, receipt_date: e.target.value })}
              />
              <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
                Admin only — back-date a receipt if it couldn't be recorded on the day it was received.
              </p>
            </div>
          )}

          <div>
            <Label htmlFor="r_booking">Booking</Label>
            <Select
              id="r_booking"
              required
              value={form.booking_id}
              onChange={(e) =>
                editingReceiptId
                  ? setForm({ ...form, booking_id: e.target.value })
                  : selectBooking(e.target.value)
              }
            >
              <option value="">Select booking</option>
              {bookableBookings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.project.project_name} · {b.booking_ref_no} · {b.unit.unit_number} · {b.allottee.name}
                </option>
              ))}
            </Select>
          </div>

          {selectedBooking && summary && (
            <div className="grid grid-cols-3 gap-3 rounded-lg bg-brand-50 px-4 py-3 text-xs text-brand-800">
              <div>
                <p className="text-brand-500">Total Price</p>
                <p className="font-semibold">PKR {Number(selectedBooking.total_price).toLocaleString()}</p>
              </div>
              <div>
                <p className="text-brand-500">Paid to Date</p>
                <p className="font-semibold">PKR {summary.paid.toLocaleString()}</p>
              </div>
              <div>
                <p className="text-brand-500">Outstanding</p>
                <p className="font-semibold">PKR {summary.outstanding.toLocaleString()}</p>
              </div>
              {summary.nextDue && (
                <div className="col-span-3 border-t border-brand-100 pt-2">
                  Next due: <span className="font-semibold">{summary.nextDue.label}</span> on{" "}
                  {summary.nextDue.due_date} — PKR{" "}
                  {(Number(summary.nextDue.amount) - Number(summary.nextDue.paid_amount)).toLocaleString()}{" "}
                  ·{" "}
                  <button
                    type="button"
                    onClick={() => {
                      const nextDue = summary.nextDue!;
                      setForm({
                        ...form,
                        amount: String(Number(nextDue.amount) - Number(nextDue.paid_amount)),
                        payment_type: nextDue.installment_no === 0 ? "Booking" : "Installment",
                        schedule_line_id: "",
                      });
                    }}
                    className="font-semibold underline hover:text-brand-600"
                  >
                    Normal Payment
                  </button>
                </div>
              )}
              {summary.outstanding > 0 && (
                <div className="col-span-3 border-t border-brand-100 pt-2">
                  <button
                    type="button"
                    onClick={() =>
                      setForm({
                        ...form,
                        amount: String(summary.outstanding),
                        payment_type: "Installment",
                        schedule_line_id: "",
                      })
                    }
                    className="font-semibold underline hover:text-brand-600"
                  >
                    Pay full outstanding (PKR {summary.outstanding.toLocaleString()})
                  </button>{" "}
                  — for a client settling everything early instead of installment by installment.
                </div>
              )}
            </div>
          )}

          {selectedBooking && !editingReceiptId && unpaidLines.length > 0 && (
            <div>
              <Label htmlFor="r_custom_count">Custom Payment — Pay N Installments at Once</Label>
              <Input
                id="r_custom_count"
                type="number"
                min="1"
                max={unpaidLines.length}
                placeholder={`e.g. ${Math.min(6, unpaidLines.length)}`}
                onChange={(e) => {
                  const n = Number(e.target.value) || 0;
                  const combined = unpaidLines
                    .slice(0, n)
                    .reduce((s, l) => s + (Number(l.amount) - Number(l.paid_amount)), 0);
                  setForm({
                    ...form,
                    schedule_line_id: "",
                    amount: n > 0 ? String(Math.round(combined * 100) / 100) : form.amount,
                  });
                }}
              />
              <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
                Type how many upcoming installments to pay in one go (oldest first) and the Amount
                fills in for you — or just type any amount yourself below, it's your call.
              </p>
            </div>
          )}

          {selectedBooking && !editingReceiptId && unscheduledRemaining > 0 && (
            <div className="rounded-lg border border-slate-200 p-3 dark:border-navy-700">
              {!newPlanOpen ? (
                <button
                  type="button"
                  onClick={() => setNewPlanOpen(true)}
                  className="text-sm font-semibold text-brand-700 underline hover:text-brand-600"
                >
                  + Create an installment plan for the unscheduled PKR{" "}
                  {unscheduledRemaining.toLocaleString()}
                </button>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                    New Installment Plan — PKR {unscheduledRemaining.toLocaleString()}
                  </p>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <Label htmlFor="np_count">No. of Installments</Label>
                      <Input
                        id="np_count"
                        type="number"
                        min="1"
                        required
                        value={newPlanForm.no_of_installments}
                        onChange={(e) =>
                          setNewPlanForm({ ...newPlanForm, no_of_installments: e.target.value })
                        }
                        placeholder="e.g. 6"
                      />
                    </div>
                    <div>
                      <Label htmlFor="np_frequency">Frequency</Label>
                      <Select
                        id="np_frequency"
                        value={newPlanForm.frequency}
                        onChange={(e) =>
                          setNewPlanForm({
                            ...newPlanForm,
                            frequency: e.target.value as ScheduleFrequency,
                          })
                        }
                      >
                        {frequencies.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="np_start">First Installment Due</Label>
                      <Input
                        id="np_start"
                        type="date"
                        required
                        value={newPlanForm.start_date}
                        onChange={(e) => setNewPlanForm({ ...newPlanForm, start_date: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setNewPlanOpen(false);
                        setNewPlanForm(emptyNewPlanForm());
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={createInstallmentPlan.isPending || !newPlanForm.no_of_installments}
                      onClick={() => createInstallmentPlan.mutate()}
                    >
                      Create Plan
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="r_amount">Amount</Label>
              <Input
                id="r_amount"
                type="number"
                required
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="r_type">Payment Type</Label>
              <Select
                id="r_type"
                value={form.payment_type}
                onChange={(e) => setForm({ ...form, payment_type: e.target.value as ReceiptPaymentType })}
              >
                {paymentTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          {amountBreakdown && (
            <div
              className={`rounded-lg px-4 py-2.5 text-xs ${
                amountBreakdown.exceeds > 0
                  ? "bg-danger-50 font-semibold text-danger-700"
                  : "bg-slate-50 text-slate-600 dark:bg-navy-800/60 dark:text-slate-300"
              }`}
            >
              {amountBreakdown.exceeds > 0 ? (
                <>This is PKR {amountBreakdown.exceeds.toLocaleString()} more than what's outstanding.</>
              ) : (
                <>
                  Covers {amountBreakdown.coveredCount} installment
                  {amountBreakdown.coveredCount === 1 ? "" : "s"} in full
                  {amountBreakdown.partialLabel ? `, plus part of ${amountBreakdown.partialLabel}` : ""}.{" "}
                  {amountBreakdown.leftoverAfter > 0
                    ? `PKR ${amountBreakdown.leftoverAfter.toLocaleString()} will remain outstanding.`
                    : "This fully clears the booking."}
                </>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="r_mode">Mode of Payment</Label>
              <Select
                id="r_mode"
                value={form.mode_of_payment}
                onChange={(e) => setForm({ ...form, mode_of_payment: e.target.value })}
              >
                {paymentModes.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="r_account">Received Into</Label>
              <Select
                id="r_account"
                required
                value={form.credit_account_id}
                onChange={(e) => setForm({ ...form, credit_account_id: e.target.value })}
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

          {form.mode_of_payment === "Cheque" && (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="r_cheque_no">Cheque No.</Label>
                <Input
                  id="r_cheque_no"
                  required
                  value={form.cheque_no}
                  onChange={(e) => setForm({ ...form, cheque_no: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="r_cheque_bank">Bank Name</Label>
                <Input
                  id="r_cheque_bank"
                  required
                  value={form.cheque_bank_name}
                  onChange={(e) => setForm({ ...form, cheque_bank_name: e.target.value })}
                  placeholder="e.g. HBL"
                />
              </div>
              <div>
                <Label htmlFor="r_cheque_date">Cheque Date</Label>
                <Input
                  id="r_cheque_date"
                  type="date"
                  value={form.cheque_date}
                  onChange={(e) => setForm({ ...form, cheque_date: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="r_cheque_clearing_date">Cash Date</Label>
                <Input
                  id="r_cheque_clearing_date"
                  type="date"
                  value={form.cheque_clearing_date}
                  onChange={(e) => setForm({ ...form, cheque_clearing_date: e.target.value })}
                />
                <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
                  When this cheque is due to be presented at the bank — you'll get a dashboard
                  reminder on this date to confirm it cleared or bounced.
                </p>
              </div>
            </div>
          )}

          {isTransferMode(form.mode_of_payment) && (
            <PaymentDetailsFields
              idPrefix="r"
              mode={form.mode_of_payment}
              value={form}
              onChange={(patch) => setForm({ ...form, ...patch })}
            />
          )}

          <div>
            <Label htmlFor="r_narration">Narration</Label>
            <Input
              id="r_narration"
              value={form.narration}
              onChange={(e) => setForm({ ...form, narration: e.target.value })}
            />
          </div>

          {formError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger-700">{formError}</p>
          )}

          {!editingReceiptId && (
            <p className="flex items-center gap-1.5 text-xs text-slate-400 dark:text-slate-500">
              <ReceiptIcon className="h-3.5 w-3.5" />
              The booking slip will open automatically after saving.
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setModalOpen(false);
                resetForm();
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={createReceipt.isPending || updateReceipt.isPending}>
              {editingReceiptId ? "Save Changes" : "Save Receipt"}
            </Button>
          </div>
        </form>
      </Modal>

      {messageReceipt && (
        <SendMessageModal
          open={!!messageReceipt}
          onClose={() => setMessageReceipt(null)}
          defaultPhone={messageReceipt.booking.allottee.mobile ?? ""}
          defaultName={messageReceipt.booking.allottee.name}
          defaultMessage={`Dear ${messageReceipt.booking.allottee.name}, we've received your payment of PKR ${Number(
            messageReceipt.amount,
          ).toLocaleString()} for booking ${messageReceipt.booking.booking_ref_no}. Thank you — Hamdan Builders and Developers.`}
          relatedType="Receipt"
          relatedId={messageReceipt.id}
        />
      )}

      <Modal
        open={!!forwardReceipt}
        onClose={() => setForwardReceipt(null)}
        title="Forward Cheque"
        description={
          forwardReceipt
            ? `Cheque #${forwardReceipt.cheque_no ?? "—"}${forwardReceipt.cheque_bank_name ? ` (${forwardReceipt.cheque_bank_name})` : ""} for PKR ${Number(forwardReceipt.amount).toLocaleString()} from ${forwardReceipt.booking.allottee.name} — hand it on to another party as payment instead of depositing it.`
            : undefined
        }
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            forwardCheque.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="fwd_party">Given To (party)</Label>
              <Input
                id="fwd_party"
                required
                placeholder="e.g. Ali Steel Traders"
                value={forwardForm.party_name}
                onChange={(e) => setForwardForm({ ...forwardForm, party_name: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="fwd_contact">Phone / Contact (optional)</Label>
              <Input
                id="fwd_contact"
                value={forwardForm.party_contact}
                onChange={(e) => setForwardForm({ ...forwardForm, party_contact: e.target.value })}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="fwd_date">Date Given</Label>
              <Input
                id="fwd_date"
                type="date"
                required
                value={forwardForm.forward_date}
                onChange={(e) => setForwardForm({ ...forwardForm, forward_date: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="fwd_account">Payment For (account)</Label>
              <Select
                id="fwd_account"
                required
                value={forwardForm.debit_account_id}
                onChange={(e) => setForwardForm({ ...forwardForm, debit_account_id: e.target.value })}
              >
                <option value="">Select account</option>
                {forwardAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div>
            <Label htmlFor="fwd_narration">Narration (optional)</Label>
            <Input
              id="fwd_narration"
              placeholder="e.g. Steel bill #123"
              value={forwardForm.narration}
              onChange={(e) => setForwardForm({ ...forwardForm, narration: e.target.value })}
            />
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Recorded as a payment to this party. When their bank clears or bounces the cheque, mark it
            here — a bounce reverses both the customer's payment and this payment.
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setForwardReceipt(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={forwardCheque.isPending}>
              Forward Cheque
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Pay the party a forwarded cheque bounced with ---- */}
      <Modal
        open={!!settleForward}
        onClose={() => setSettleForward(null)}
        title={settleForward ? `Pay ${settleForward.f.party_name} for Bounced Cheque` : ""}
        description={
          settleForward
            ? `Cheque #${settleForward.r.cheque_no ?? "—"} (${settleForward.f.forward_no}) for PKR ${Number(
                settleForward.r.amount,
              ).toLocaleString()} bounced at ${settleForward.f.party_name}. Record what you paid them instead — PKR ${Number(
                settleForward.f.balance_due,
              ).toLocaleString()} is still owed.`
            : undefined
        }
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            settleBounced.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="cfs_amount">Amount (PKR)</Label>
              <Input
                id="cfs_amount"
                type="number"
                min="1"
                step="0.01"
                required
                value={settleForm.amount}
                onChange={(e) => setSettleForm({ ...settleForm, amount: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="cfs_date">Date</Label>
              <Input
                id="cfs_date"
                type="date"
                required
                value={settleForm.payment_date}
                onChange={(e) => setSettleForm({ ...settleForm, payment_date: e.target.value })}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="cfs_mode">Paid By</Label>
              <Select
                id="cfs_mode"
                value={settleForm.mode_of_payment}
                onChange={(e) => setSettleForm({ ...settleForm, mode_of_payment: e.target.value })}
              >
                {paymentModes.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="cfs_account">Paid From (cash / bank account)</Label>
              <Select
                id="cfs_account"
                required
                value={settleForm.credit_account_id}
                onChange={(e) => setSettleForm({ ...settleForm, credit_account_id: e.target.value })}
              >
                <option value="">Select account</option>
                {cashBankAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <PaymentDetailsFields
            idPrefix="cfs"
            mode={settleForm.mode_of_payment}
            value={settleForm}
            onChange={(patch) => setSettleForm({ ...settleForm, ...patch })}
          />
          <div>
            <Label htmlFor="cfs_narration">Narration (optional)</Label>
            <Input
              id="cfs_narration"
              value={settleForm.narration}
              onChange={(e) => setSettleForm({ ...settleForm, narration: e.target.value })}
            />
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Booked against the same account the cheque was paying for ({settleForward?.f.debit_account.name}).
            Pay all at once or in parts.
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setSettleForward(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={settleBounced.isPending || !(Number(settleForm.amount) > 0)}>
              Record Payment
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
