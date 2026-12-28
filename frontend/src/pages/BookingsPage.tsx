import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, FileText, MessageCircle, Pencil, Plus, Printer, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Input, Label, Select } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import { Badge, BookingStatusBadge } from "../components/ui/Badge";
import { SendMessageModal } from "../components/communication/SendMessageModal";
import { TableRowsSkeleton } from "../components/ui/Skeleton";
import { toast, apiErrorMessage } from "../lib/toast";
import { confirm } from "../lib/confirm";
import {
  UnitPartnerLinesField,
  UnitPartnersSection,
  unitPartnersPayload,
  type UnitPartnerLine,
} from "../components/bookings/UnitPartners";
import type {
  Allottee,
  Booking,
  BookingAgent,
  BookingStatus,
  BookingTransfer,
  ExtraChargesReason,
  PaymentTemplate,
  Project,
  Refund,
  ScheduleFrequency,
  Unit,
} from "../types";

const statuses: BookingStatus[] = ["Booked", "Confirmed", "Possession Given", "Cancelled"];

// A cancelled unit's old booking was cancelled, so it can be sold again.
const isBookable = (u: Unit) => u.status === "Available" || u.status === "Cancelled";
const frequencies: ScheduleFrequency[] = ["Monthly", "Quarterly", "Half-Yearly", "Yearly"];
const extraChargesReasons: ExtraChargesReason[] = [
  "East Facing",
  "West Facing",
  "Open",
  "Road Facing",
  "Corner",
  "Water",
  "Electricity",
  "Gas",
  "Documents",
  "Other",
];

// Broker commission as a % of the unit price, or a fixed PKR amount.
// Either way it never applies to extra charges (see the backend's _commission_row).
type CommissionForm = {
  commission_mode: "percent" | "amount";
  agent_commission_percent: string;
  agent_commission_amount: string;
};

const commissionPayload = (f: CommissionForm) => ({
  agent_commission_percent:
    f.commission_mode === "percent" && f.agent_commission_percent ? Number(f.agent_commission_percent) : null,
  agent_commission_amount:
    f.commission_mode === "amount" && f.agent_commission_amount ? Number(f.agent_commission_amount) : null,
});

function CommissionField({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string;
  value: CommissionForm;
  disabled: boolean;
  onChange: (patch: Partial<CommissionForm>) => void;
}) {
  const isAmount = value.commission_mode === "amount";
  return (
    <div>
      <Label htmlFor={id}>{isAmount ? "Commission (PKR)" : "Commission %"}</Label>
      <div className="flex gap-1.5">
        <Select
          aria-label="Commission type"
          disabled={disabled}
          value={value.commission_mode}
          onChange={(e) => onChange({ commission_mode: e.target.value as CommissionForm["commission_mode"] })}
          className="w-20 shrink-0"
        >
          <option value="percent">%</option>
          <option value="amount">PKR</option>
        </Select>
        <Input
          id={id}
          type="number"
          step="0.01"
          min="0"
          disabled={disabled}
          value={isAmount ? value.agent_commission_amount : value.agent_commission_percent}
          onChange={(e) =>
            onChange(isAmount ? { agent_commission_amount: e.target.value } : { agent_commission_percent: e.target.value })
          }
        />
      </div>
    </div>
  );
}

type InstallmentPlanForm = {
  label: string;
  frequency: ScheduleFrequency;
  no_of_installments: string;
  total_amount: string;
  start_date: string;
};

const emptyInstallmentPlan = (): InstallmentPlanForm => ({
  label: "Monthly Installments",
  frequency: "Monthly",
  no_of_installments: "",
  total_amount: "",
  start_date: "",
});

type ExtraChargeForm = {
  reason: ExtraChargesReason;
  // What the charge is, typed in when reason is "Other".
  custom_reason: string;
  amount: string;
  narration: string;
  // Each charge has its own date (New Booking form); empty = the booking date.
  charge_date?: string;
};

const emptyExtraCharge = (): ExtraChargeForm => ({
  reason: "Road Facing",
  custom_reason: "",
  amount: "",
  narration: "",
});

const extraChargePayload = (c: ExtraChargeForm) => ({
  reason: c.reason,
  custom_reason: c.reason === "Other" ? c.custom_reason.trim() : null,
});

const emptyForm = {
  project_id: "",
  unit_id: "",
  allottee_id: "",
  discount: "",
  booking_date: "",
  down_payment_amount: "",
  down_payment_date: "",
  extraCharges: [] as ExtraChargeForm[],
  installmentPlans: [] as InstallmentPlanForm[],
  one_shot: false,
  for_investor: false,
  remarks: "",
  booking_agent_id: "",
  commission_mode: "percent" as CommissionForm["commission_mode"],
  agent_commission_percent: "",
  agent_commission_amount: "",
  unitPartners: [] as UnitPartnerLine[],
};

const todayIso = () => new Date().toISOString().slice(0, 10);

const textareaClass =
  "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-navy-950 shadow-sm focus-visible:border-brand-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:border-navy-700 dark:bg-navy-800 dark:text-slate-100";

export default function BookingsPage() {
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = React.useState(false);
  const [detailBooking, setDetailBooking] = React.useState<Booking | null>(null);
  const [messageOpen, setMessageOpen] = React.useState(false);
  const [filterStatus, setFilterStatus] = React.useState("");
  const [filterProject, setFilterProject] = React.useState("");
  const [form, setForm] = React.useState(() => ({ ...emptyForm, booking_date: todayIso() }));
  const [formError, setFormError] = React.useState<string | null>(null);

  const { data: bookings, isLoading } = useQuery({
    queryKey: ["bookings", filterStatus, filterProject],
    queryFn: async () =>
      (
        await api.get<Booking[]>("/bookings/", {
          params: {
            status_filter: filterStatus || undefined,
            project_id: filterProject ? Number(filterProject) : undefined,
          },
        })
      ).data,
  });

  const { data: projects } = useQuery({
    queryKey: ["projects"],
    queryFn: async () => (await api.get<Project[]>("/projects/")).data,
  });

  const { data: units } = useQuery({
    queryKey: ["units", "for-booking", form.project_id],
    queryFn: async () =>
      (
        await api.get<Unit[]>("/units/", {
          params: { project_id: Number(form.project_id) },
        })
      ).data,
    enabled: !!form.project_id,
  });
  const availableUnitCount = units?.filter(isBookable).length ?? 0;

  // The selected unit's category plan, falling back to the project's default.
  const templateCategoryId = units?.find((u) => u.id === Number(form.unit_id))?.unit_category_id ?? null;
  const { data: paymentTemplate } = useQuery({
    queryKey: ["payment-template", form.project_id, templateCategoryId],
    queryFn: async () =>
      (
        await api.get<PaymentTemplate | null>(`/projects/${form.project_id}/payment-template`, {
          params: {
            ...(templateCategoryId ? { unit_category_id: templateCategoryId } : {}),
            fallback: true,
          },
        })
      ).data,
    enabled: !!form.project_id,
  });

  const { data: allottees } = useQuery({
    queryKey: ["allottees"],
    queryFn: async () => (await api.get<Allottee[]>("/allottees/")).data,
  });

  const { data: agents } = useQuery({
    queryKey: ["booking-agents"],
    queryFn: async () => (await api.get<BookingAgent[]>("/booking-agents/")).data,
  });

  const { data: transfers } = useQuery({
    queryKey: ["booking-transfers", detailBooking?.id],
    queryFn: async () =>
      (await api.get<BookingTransfer[]>(`/bookings/${detailBooking!.id}/transfers`)).data,
    enabled: !!detailBooking,
  });

  // Cancelled bookings that had payments made get an automatic refund
  // record (see the backend's cancel flow) — surface it here so it's clear
  // what the customer paid and whether that's been paid back yet.
  const { data: bookingRefunds } = useQuery({
    queryKey: ["refunds", "booking", detailBooking?.id],
    queryFn: async () =>
      (await api.get<Refund[]>("/refunds/", { params: { booking_id: detailBooking!.id } })).data,
    enabled: !!detailBooking && detailBooking.status === "Cancelled",
  });
  const bookingRefund = bookingRefunds?.[0];

  const selectedUnit = units?.find((u) => u.id === Number(form.unit_id));
  const previewExtraCharges = form.extraCharges.reduce((s, c) => s + (Number(c.amount) || 0), 0);
  const previewTotal = selectedUnit
    ? Number(selectedUnit.total_price) - (Number(form.discount) || 0) + previewExtraCharges
    : 0;
  const previewDownPayment = Number(form.down_payment_amount) || 0;
  const previewPlansTotal = form.installmentPlans.reduce((s, p) => s + (Number(p.total_amount) || 0), 0);
  const previewRemaining = previewTotal - previewDownPayment - previewExtraCharges;
  const previewBalance = Math.round((previewRemaining - previewPlansTotal) * 100) / 100;

  const resetForm = () => {
    setForm({ ...emptyForm, booking_date: todayIso() });
    setFormError(null);
  };

  const addInstallmentPlan = () =>
    setForm({ ...form, installmentPlans: [...form.installmentPlans, emptyInstallmentPlan()] });
  // "Normal" plan — one click, amount pre-filled from whatever's left
  // unallocated so staff only has to type the installment count. "Custom"
  // (addInstallmentPlan) starts fully blank for anything less standard.
  const addNormalPlan = () =>
    setForm((f) => {
      const othersTotal = f.installmentPlans.reduce((s, p) => s + (Number(p.total_amount) || 0), 0);
      const remaining = Math.round((previewRemaining - othersTotal) * 100) / 100;
      return {
        ...f,
        installmentPlans: [
          ...f.installmentPlans,
          { ...emptyInstallmentPlan(), total_amount: remaining > 0 ? String(remaining) : "" },
        ],
      };
    });
  const removeInstallmentPlan = (idx: number) =>
    setForm({ ...form, installmentPlans: form.installmentPlans.filter((_, i) => i !== idx) });
  const updateInstallmentPlan = (idx: number, patch: Partial<InstallmentPlanForm>) =>
    setForm((f) => {
      const plans = f.installmentPlans.map((p, i) => (i === idx ? { ...p, ...patch } : p));
      // Typing in the installment count with no Total Amount typed yet —
      // auto-fill it with whatever's left unallocated, so the user doesn't
      // have to work the PKR figure out by hand. A manually typed amount is
      // never overwritten.
      if ("no_of_installments" in patch && plans[idx].no_of_installments && !plans[idx].total_amount) {
        const othersTotal = plans.reduce(
          (s, p, i) => (i === idx ? s : s + (Number(p.total_amount) || 0)),
          0,
        );
        const autoAmount = Math.round((previewRemaining - othersTotal) * 100) / 100;
        if (autoAmount > 0) {
          plans[idx] = { ...plans[idx], total_amount: String(autoAmount) };
        }
      }
      return { ...f, installmentPlans: plans };
    });

  const applyStandardSchedule = () => {
    if (!paymentTemplate || !selectedUnit) return;
    const basePrice = Number(selectedUnit.total_price) - (Number(form.discount) || 0);
    const downPayment = Math.round(((basePrice * Number(paymentTemplate.booking_percent)) / 100) * 100) / 100;
    const remaining = basePrice - downPayment;

    let allocated = 0;
    const plans = paymentTemplate.lines.map((line, idx) => {
      let amount = Math.round(((basePrice * Number(line.percent)) / 100) * 100) / 100;
      if (idx === paymentTemplate.lines.length - 1) {
        amount = Math.round((remaining - allocated) * 100) / 100;
      }
      allocated += amount;
      // Counted from the booking date (may be in the past when entering old bookings).
      const startDate = new Date(`${form.booking_date}T00:00:00Z`);
      startDate.setUTCMonth(startDate.getUTCMonth() + line.months_after_booking);
      return {
        label: line.label,
        frequency: line.frequency,
        no_of_installments: String(line.no_of_installments),
        total_amount: String(amount),
        start_date: startDate.toISOString().slice(0, 10),
      };
    });

    setForm({ ...form, down_payment_amount: String(downPayment), installmentPlans: plans });
  };

  // One-shot: the whole price (after discount, excluding extra charges, which
  // are posted separately) is collected at booking, so the plan is cleared.
  const oneShotAmount = selectedUnit
    ? Math.round((Number(selectedUnit.total_price) - (Number(form.discount) || 0)) * 100) / 100
    : 0;
  const toggleOneShot = (on: boolean) =>
    setForm((f) => ({
      ...f,
      one_shot: on,
      down_payment_amount: on ? String(oneShotAmount) : "",
      installmentPlans: on ? [] : f.installmentPlans,
    }));
  // Keep the full-payment amount in step if the unit or discount changes.
  React.useEffect(() => {
    if (!form.one_shot) return;
    if (!selectedUnit) {
      setForm((f) => ({ ...f, one_shot: false, down_payment_amount: "" }));
    } else if (form.down_payment_amount !== String(oneShotAmount)) {
      setForm((f) => ({ ...f, down_payment_amount: String(oneShotAmount) }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.one_shot, oneShotAmount, selectedUnit?.id]);

  const addExtraCharge = () => setForm({ ...form, extraCharges: [...form.extraCharges, emptyExtraCharge()] });
  const removeExtraCharge = (idx: number) =>
    setForm({ ...form, extraCharges: form.extraCharges.filter((_, i) => i !== idx) });
  const updateExtraCharge = (idx: number, patch: Partial<ExtraChargeForm>) =>
    setForm({
      ...form,
      extraCharges: form.extraCharges.map((c, i) => (i === idx ? { ...c, ...patch } : c)),
    });

  const createBooking = useMutation({
    mutationFn: async () =>
      (
        await api.post<Booking>("/bookings/", {
          booking_date: form.booking_date,
          project_id: Number(form.project_id),
          unit_id: Number(form.unit_id),
          allottee_id: Number(form.allottee_id),
          status_date: form.booking_date,
          discount: form.discount ? Number(form.discount) : 0,
          down_payment_amount: form.down_payment_amount ? Number(form.down_payment_amount) : 0,
          down_payment_date: form.down_payment_date || form.booking_date,
          extra_charges: form.extraCharges.map((c) => ({
            ...extraChargePayload(c),
            amount: Number(c.amount) || 0,
            charge_date: c.charge_date || form.booking_date,
            narration: c.narration || null,
          })),
          one_shot: form.one_shot,
          for_investor: form.for_investor,
          installment_plans: form.installmentPlans.map((p) => ({
            label: p.label || "Installments",
            frequency: p.frequency,
            no_of_installments: Number(p.no_of_installments) || 0,
            total_amount: Number(p.total_amount) || 0,
            start_date: p.start_date,
          })),
          remarks: form.remarks || null,
          booking_agent_id: form.booking_agent_id ? Number(form.booking_agent_id) : null,
          ...commissionPayload(form),
          unit_partners: unitPartnersPayload(form.unitPartners),
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["unit-partners"] });
      queryClient.invalidateQueries({ queryKey: ["units"] });
      setModalOpen(false);
      resetForm();
    },
    onError: (err: unknown) => {
      const message = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setFormError(message ?? "Failed to create booking");
    },
  });

  const [agentAssignForm, setAgentAssignForm] = React.useState<{ booking_agent_id: string } & CommissionForm>({
    booking_agent_id: "",
    commission_mode: "percent",
    agent_commission_percent: "",
    agent_commission_amount: "",
  });

  React.useEffect(() => {
    if (detailBooking) {
      setAgentAssignForm({
        booking_agent_id: detailBooking.booking_agent_id ? String(detailBooking.booking_agent_id) : "",
        commission_mode: detailBooking.agent_commission_amount != null ? "amount" : "percent",
        agent_commission_percent:
          detailBooking.agent_commission_percent != null ? String(detailBooking.agent_commission_percent) : "",
        agent_commission_amount:
          detailBooking.agent_commission_amount != null ? String(detailBooking.agent_commission_amount) : "",
      });
    }
  }, [detailBooking?.id]);

  const assignAgent = useMutation({
    mutationFn: async () =>
      (
        await api.put<Booking>(`/bookings/${detailBooking!.id}/agent`, {
          booking_agent_id: agentAssignForm.booking_agent_id ? Number(agentAssignForm.booking_agent_id) : null,
          ...commissionPayload(agentAssignForm),
        })
      ).data,
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["reports", "brokers"] });
      setDetailBooking(updated);
    },
  });

  const setForInvestor = useMutation({
    mutationFn: async (forInvestor: boolean) =>
      (await api.put<Booking>(`/bookings/${detailBooking!.id}/for-investor`, { for_investor: forInvestor })).data,
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["units"] });
      setDetailBooking(updated);
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to update booking.")),
  });

  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: BookingStatus }) =>
      (
        await api.put<Booking>(`/bookings/${id}/status`, {
          status,
          status_date: todayIso(),
        })
      ).data,
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["units"] });
      queryClient.invalidateQueries({ queryKey: ["refunds"] });
      setDetailBooking(updated);
    },
  });

  const deleteBooking = useMutation({
    mutationFn: async (id: number) => api.delete(`/bookings/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["units"] });
      setDetailBooking(null);
    },
    onError: (err: unknown) => {
      toast.error(apiErrorMessage(err, "Failed to delete booking."));
    },
  });

  // ---- Extra charges added after booking (e.g. utilities/documents, once known) ----
  const [extraChargeModalOpen, setExtraChargeModalOpen] = React.useState(false);
  const [extraChargeForm, setExtraChargeForm] = React.useState(emptyExtraCharge());
  const [extraChargeError, setExtraChargeError] = React.useState<string | null>(null);
  // The charge's own date — may be back-dated; defaults to today for a new one.
  const [extraChargeDate, setExtraChargeDate] = React.useState(todayIso());
  // Set when the modal is editing an existing charge instead of adding one.
  const [editingChargeId, setEditingChargeId] = React.useState<number | null>(null);

  const openAddExtraCharge = () => {
    setEditingChargeId(null);
    setExtraChargeForm(emptyExtraCharge());
    setExtraChargeDate(todayIso());
    setExtraChargeError(null);
    setExtraChargeModalOpen(true);
  };

  const openEditExtraCharge = (c: Booking["extra_charges"][number]) => {
    setEditingChargeId(c.id);
    setExtraChargeForm({
      reason: c.reason,
      custom_reason: c.custom_reason ?? "",
      amount: String(c.amount),
      narration: c.narration ?? "",
    });
    setExtraChargeDate(c.charge_date);
    setExtraChargeError(null);
    setExtraChargeModalOpen(true);
  };

  const addExtraChargeToBooking = useMutation({
    mutationFn: async () => {
      const body = {
        ...extraChargePayload(extraChargeForm),
        amount: Number(extraChargeForm.amount) || 0,
        charge_date: extraChargeDate,
        narration: extraChargeForm.narration || null,
      };
      return editingChargeId
        ? (await api.put<Booking>(`/bookings/extra-charges/${editingChargeId}`, body)).data
        : (await api.post<Booking>(`/bookings/${detailBooking!.id}/extra-charges`, body)).data;
    },
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["units"] });
      setDetailBooking(updated);
      setExtraChargeModalOpen(false);
      setExtraChargeForm(emptyExtraCharge());
      setExtraChargeError(null);
      toast.success(editingChargeId ? "Extra charge updated." : "Extra charge added.");
      setEditingChargeId(null);
    },
    onError: (err: unknown) =>
      setExtraChargeError(
        apiErrorMessage(err, editingChargeId ? "Failed to update extra charge." : "Failed to add extra charge."),
      ),
  });

  const deleteExtraCharge = useMutation({
    mutationFn: async (chargeId: number) => api.delete(`/bookings/extra-charges/${chargeId}`),
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      const refreshed = (await api.get<Booking>(`/bookings/${detailBooking!.id}`)).data;
      setDetailBooking(refreshed);
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to delete extra charge.")),
  });

  // ---- Transfer ----
  const [transferModalOpen, setTransferModalOpen] = React.useState(false);
  const [transferForm, setTransferForm] = React.useState({ to_allottee_id: "", narration: "" });
  const [transferError, setTransferError] = React.useState<string | null>(null);
  const [letterMenuOpen, setLetterMenuOpen] = React.useState(false);
  const letterMenuButtonRef = React.useRef<HTMLButtonElement>(null);
  const [letterMenuPos, setLetterMenuPos] = React.useState<{
    left: number;
    top?: number;
    bottom?: number;
  }>({ left: 0 });
  const [customLetterOpen, setCustomLetterOpen] = React.useState(false);
  const [customLetterForm, setCustomLetterForm] = React.useState({ subject: "", body: "" });

  // ---- Edit booking (fix a wrong price, amount or installment after saving) ----
  type EditLine = { key: string; id: number | null; label: string; due_date: string; amount: string; paid: number };
  const [editOpen, setEditOpen] = React.useState(false);
  const [editError, setEditError] = React.useState<string | null>(null);
  const [editForm, setEditForm] = React.useState<{
    booking_date: string;
    unit_price: string;
    discount: string;
    remarks: string;
    lines: EditLine[];
  }>({ booking_date: "", unit_price: "", discount: "", remarks: "", lines: [] });

  const openEditBooking = (b: Booking) => {
    const extraLineIds = new Set(b.extra_charges.map((c) => c.schedule_line_id));
    const extrasTotal = b.extra_charges.reduce((s, c) => s + Number(c.amount), 0);
    setEditForm({
      booking_date: b.booking_date,
      unit_price: String(Number(b.total_price) - extrasTotal + Number(b.discount)),
      discount: String(Number(b.discount) || ""),
      remarks: b.remarks ?? "",
      lines: b.schedule_lines
        .filter((l) => !extraLineIds.has(l.id))
        .map((l) => ({
          key: `l${l.id}`,
          id: l.id,
          label: l.label,
          due_date: l.due_date,
          amount: String(Number(l.amount)),
          paid: Number(l.paid_amount),
        })),
    });
    setEditError(null);
    setEditOpen(true);
  };
  const setEditLine = (key: string, patch: Partial<EditLine>) =>
    setEditForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));
  const editBasePrice = (Number(editForm.unit_price) || 0) - (Number(editForm.discount) || 0);
  const editLinesTotal = editForm.lines.reduce((s, l) => s + (Number(l.amount) || 0), 0);
  const editUnscheduled = Math.round((editBasePrice - editLinesTotal) * 100) / 100;

  const updateBooking = useMutation({
    mutationFn: async () =>
      (
        await api.put<Booking>(`/bookings/${detailBooking!.id}`, {
          booking_date: editForm.booking_date,
          unit_price: Number(editForm.unit_price) || 0,
          discount: Number(editForm.discount) || 0,
          remarks: editForm.remarks || null,
          schedule_lines: editForm.lines.map((l) => ({
            id: l.id,
            label: l.label,
            due_date: l.due_date,
            amount: Number(l.amount) || 0,
          })),
        })
      ).data,
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["units"] });
      setDetailBooking(updated);
      setEditOpen(false);
      toast.success("Booking updated.");
    },
    onError: (err: unknown) => setEditError(apiErrorMessage(err, "Failed to update booking.")),
  });

  const createTransfer = useMutation({
    mutationFn: async () =>
      (
        await api.post<BookingTransfer>(`/bookings/${detailBooking!.id}/transfer`, {
          to_allottee_id: Number(transferForm.to_allottee_id),
          transfer_date: todayIso(),
          narration: transferForm.narration || null,
        })
      ).data,
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
      queryClient.invalidateQueries({ queryKey: ["booking-transfers", detailBooking?.id] });
      const refreshed = (await api.get<Booking>(`/bookings/${detailBooking!.id}`)).data;
      setDetailBooking(refreshed);
      setTransferModalOpen(false);
      setTransferForm({ to_allottee_id: "", narration: "" });
      setTransferError(null);
    },
    onError: (err: unknown) => setTransferError(apiErrorMessage(err, "Failed to transfer booking")),
  });

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-navy-950 dark:text-white">Unit Booking</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Reserve a unit against a customer and set up their payment plan.
          </p>
        </div>
        <Button onClick={() => setModalOpen(true)}>
          <Plus className="h-4 w-4" />
          New Booking
        </Button>
      </div>

      <div className="flex flex-wrap gap-3">
        <Select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} className="w-48">
          <option value="">All Statuses</option>
          {statuses.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <Select value={filterProject} onChange={(e) => setFilterProject(e.target.value)} className="w-48">
          <option value="">All Projects</option>
          {projects?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.project_name}
            </option>
          ))}
        </Select>
      </div>

      <Card className="overflow-hidden">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <tr>
              <th className="px-5 py-3 font-medium">Booking #</th>
              <th className="px-5 py-3 font-medium">Project / Unit</th>
              <th className="px-5 py-3 font-medium">Allottee</th>
              <th className="px-5 py-3 font-medium">Total Price</th>
              <th className="px-5 py-3 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
            {isLoading && <TableRowsSkeleton rows={4} cols={5} />}
            {!isLoading && bookings?.length === 0 && (
              <tr>
                <td colSpan={5} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                  No bookings yet. Click "New Booking" to reserve a unit.
                </td>
              </tr>
            )}
            {bookings?.map((b) => (
              <tr
                key={b.id}
                onClick={() => setDetailBooking(b)}
                className="cursor-pointer hover:bg-brand-50/40"
              >
                <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">{b.booking_ref_no}</td>
                <td className="px-5 py-3 text-navy-900 dark:text-slate-100">
                  {b.project.project_name} · {b.unit.unit_number}
                </td>
                <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{b.allottee.name}</td>
                <td className="px-5 py-3 text-slate-500 dark:text-slate-400">PKR {Number(b.total_price).toLocaleString()}</td>
                <td className="px-5 py-3">
                  <BookingStatusBadge status={b.status} />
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
        title="New Booking"
        description="Book a unit against a customer with a default payment schedule."
        className="max-w-2xl"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setFormError(null);
            createBooking.mutate();
          }}
          className="space-y-4"
        >
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="b_project">Project</Label>
              <Select
                id="b_project"
                required
                value={form.project_id}
                onChange={(e) => setForm({ ...form, project_id: e.target.value, unit_id: "" })}
              >
                <option value="">Select project</option>
                {projects?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.project_name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="b_unit">Unit</Label>
              <Select
                id="b_unit"
                required
                value={form.unit_id}
                onChange={(e) => setForm({ ...form, unit_id: e.target.value })}
                disabled={!form.project_id}
              >
                <option value="">Select unit</option>
                {units?.map((u) => (
                  <option key={u.id} value={u.id} disabled={!isBookable(u)}>
                    {u.unit_number} · PKR {Number(u.total_price).toLocaleString()}
                    {u.status === "Cancelled"
                      ? " — Cancelled (available to re-book)"
                      : u.status !== "Available"
                        ? ` — ${u.status}`
                        : ""}
                  </option>
                ))}
              </Select>
              {form.project_id && units && units.length > 0 && availableUnitCount === 0 && (
                <p className="mt-1 text-xs text-warning-700">No available units in this project.</p>
              )}
              {form.project_id && units?.length === 0 && (
                <p className="mt-1 text-xs text-warning-700">This project has no units yet.</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-[2fr_1fr] gap-4">
            <div>
              <Label htmlFor="b_allottee">Allottee</Label>
              <Select
                id="b_allottee"
                required
                value={form.allottee_id}
                onChange={(e) => setForm({ ...form, allottee_id: e.target.value })}
              >
                <option value="">Select allottee</option>
                {allottees?.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.allottee_code})
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="b_date">Booking Date</Label>
              <Input
                id="b_date"
                type="date"
                required
                value={form.booking_date}
                onChange={(e) => setForm({ ...form, booking_date: e.target.value })}
              />
            </div>
          </div>

          <div>
            <Label htmlFor="b_discount">Discount (optional)</Label>
            <Input
              id="b_discount"
              type="number"
              value={form.discount}
              onChange={(e) => setForm({ ...form, discount: e.target.value })}
            />
          </div>

          <div>
            <Label>Extra Charges (optional)</Label>
            <p className="mb-2 text-xs text-slate-400 dark:text-slate-500">
              Add one line per charge — a flat can be corner-facing AND have separate utilities/documents
              charges. Utilities and documents charges are usually only known later — add those from the
              booking's detail view once the project reaches that stage instead of guessing now.
            </p>
            <div className="space-y-2">
              {form.extraCharges.map((charge, idx) => (
                <div key={idx} className="flex items-end gap-2">
                  <div className="flex-1">
                    <Select
                      value={charge.reason}
                      onChange={(e) => updateExtraCharge(idx, { reason: e.target.value as ExtraChargesReason })}
                    >
                      {extraChargesReasons.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </Select>
                  </div>
                  {charge.reason === "Other" && (
                    <div className="flex-1">
                      <Input
                        required
                        aria-label="Charge name"
                        placeholder="What is this charge for?"
                        value={charge.custom_reason}
                        onChange={(e) => updateExtraCharge(idx, { custom_reason: e.target.value })}
                      />
                    </div>
                  )}
                  <div className="w-32">
                    <Input
                      type="number"
                      required
                      placeholder="Amount"
                      value={charge.amount}
                      onChange={(e) => updateExtraCharge(idx, { amount: e.target.value })}
                    />
                  </div>
                  <div className="w-40">
                    <Input
                      type="date"
                      required
                      aria-label="Charge date"
                      title="Date of this charge"
                      value={charge.charge_date || form.booking_date}
                      onChange={(e) => updateExtraCharge(idx, { charge_date: e.target.value })}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => removeExtraCharge(idx)}
                    className="mb-2 rounded-md p-1.5 text-slate-400 hover:bg-danger-50 hover:text-danger-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              <Button type="button" variant="secondary" size="sm" onClick={addExtraCharge}>
                <Plus className="h-3.5 w-3.5" />
                Add Extra Charge
              </Button>
            </div>
          </div>

          {selectedUnit && (
            <div className="rounded-lg bg-brand-50 px-4 py-2.5 text-sm text-brand-800">
              Total Price: <span className="font-semibold">PKR {previewTotal.toLocaleString()}</span>
            </div>
          )}

          <div className="border-t border-slate-100 dark:border-navy-800 pt-4">
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
              Unit Partners (optional)
            </p>
            <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
              An investor who owns a share of this unit gets their % of every payment the customer makes on it,
              with their own log.
            </p>
            <UnitPartnerLinesField
              lines={form.unitPartners}
              onChange={(lines) => setForm((f) => ({ ...f, unitPartners: lines }))}
              idPrefix="nup"
            />
          </div>

          <div className="border-t border-slate-100 dark:border-navy-800 pt-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
              Booking Agent (optional)
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="b_agent">Agent</Label>
                <Select
                  id="b_agent"
                  value={form.booking_agent_id}
                  onChange={(e) => {
                    const agent = agents?.find((a) => a.id === Number(e.target.value));
                    setForm({
                      ...form,
                      booking_agent_id: e.target.value,
                      agent_commission_percent: agent
                        ? String(agent.default_commission_percent)
                        : form.agent_commission_percent,
                    });
                  }}
                >
                  <option value="">— None —</option>
                  {agents?.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              </div>
              <CommissionField
                id="b_agent_commission"
                value={form}
                disabled={!form.booking_agent_id}
                onChange={(patch) => setForm((f) => ({ ...f, ...patch }))}
              />
            </div>
            {form.booking_agent_id && selectedUnit && (
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                Commission on the unit price only (PKR {(previewTotal - previewExtraCharges).toLocaleString()}) —
                extra charges are not included.
                {form.commission_mode === "percent" && Number(form.agent_commission_percent) > 0 && (
                  <>
                    {" "}
                    Total commission: PKR{" "}
                    {(
                      Math.round(
                        (previewTotal - previewExtraCharges) * Number(form.agent_commission_percent),
                      ) / 100
                    ).toLocaleString()}
                    .
                  </>
                )}
              </p>
            )}
          </div>

          <div className="border-t border-slate-100 dark:border-navy-800 pt-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
              Payment Plan
            </p>

            <label
              className={`mb-3 flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm ${
                form.one_shot
                  ? "border-brand-300 bg-brand-50 dark:border-brand-700 dark:bg-brand-900/20"
                  : "border-slate-200 dark:border-navy-700"
              }`}
            >
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-brand-600"
                checked={form.one_shot}
                disabled={!selectedUnit}
                onChange={(e) => toggleOneShot(e.target.checked)}
              />
              <span>
                <span className="font-medium text-navy-900 dark:text-slate-100">
                  One-shot payment (full cash)
                </span>
                <span className="block text-xs text-slate-500 dark:text-slate-400">
                  {selectedUnit
                    ? "Customer pays the whole price at booking — no down payment split or installments."
                    : "Select a unit first."}
                </span>
              </span>
            </label>

            <fieldset disabled={form.one_shot} className={form.one_shot ? "opacity-50" : ""}>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                {paymentTemplate && selectedUnit && (
                  <Button type="button" size="sm" variant="secondary" onClick={applyStandardSchedule}>
                    Use Standard Schedule
                    {paymentTemplate.unit_category_id && selectedUnit.unit_category
                      ? ` (${selectedUnit.unit_category.name})`
                      : ""}
                  </Button>
                )}
                <Button type="button" size="sm" variant="secondary" onClick={addNormalPlan}>
                  <Plus className="h-3.5 w-3.5" />
                  Normal Payment Plan
                </Button>
                <Button type="button" size="sm" variant="secondary" onClick={addInstallmentPlan}>
                  <Plus className="h-3.5 w-3.5" />
                  Custom Payment Plan
                </Button>
              </div>
            </fieldset>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="b_down">{form.one_shot ? "Full Payment" : "Down Payment"}</Label>
                <Input
                  id="b_down"
                  type="number"
                  disabled={form.one_shot}
                  value={form.down_payment_amount}
                  onChange={(e) => setForm({ ...form, down_payment_amount: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="b_down_date">{form.one_shot ? "Full Payment Date" : "Down Payment Date"}</Label>
                {/* Blank = same as the booking date. */}
                <Input
                  id="b_down_date"
                  type="date"
                  value={form.down_payment_date || form.booking_date}
                  onChange={(e) => setForm({ ...form, down_payment_date: e.target.value })}
                />
              </div>
            </div>

            <div className="mt-3 space-y-3">
              {form.installmentPlans.map((plan, idx) => {
                const count = Number(plan.no_of_installments) || 0;
                const amount = Number(plan.total_amount) || 0;
                return (
                  <div
                    key={idx}
                    className="rounded-lg border border-slate-200 p-3 dark:border-navy-700"
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                        Installment {idx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeInstallmentPlan(idx)}
                        className="rounded-md p-1 text-slate-400 hover:bg-danger-50 hover:text-danger-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label htmlFor={`plan_label_${idx}`}>Label</Label>
                        <Input
                          id={`plan_label_${idx}`}
                          required
                          value={plan.label}
                          onChange={(e) => updateInstallmentPlan(idx, { label: e.target.value })}
                          placeholder="e.g. Monthly Installments"
                        />
                      </div>
                      <div>
                        <Label htmlFor={`plan_frequency_${idx}`}>Frequency</Label>
                        <Select
                          id={`plan_frequency_${idx}`}
                          value={plan.frequency}
                          onChange={(e) =>
                            updateInstallmentPlan(idx, { frequency: e.target.value as ScheduleFrequency })
                          }
                        >
                          {frequencies.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </Select>
                      </div>
                    </div>
                    <div className="mt-3 grid grid-cols-3 gap-3">
                      <div>
                        <Label htmlFor={`plan_count_${idx}`}>No. of Installments</Label>
                        <Input
                          id={`plan_count_${idx}`}
                          type="number"
                          required
                          value={plan.no_of_installments}
                          onChange={(e) => updateInstallmentPlan(idx, { no_of_installments: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor={`plan_amount_${idx}`}>Total Amount</Label>
                        <Input
                          id={`plan_amount_${idx}`}
                          type="number"
                          required
                          value={plan.total_amount}
                          onChange={(e) => updateInstallmentPlan(idx, { total_amount: e.target.value })}
                          placeholder="Auto-filled from remaining balance"
                        />
                      </div>
                      <div>
                        <Label htmlFor={`plan_start_${idx}`}>First Installment Due</Label>
                        <Input
                          id={`plan_start_${idx}`}
                          type="date"
                          required
                          value={plan.start_date}
                          onChange={(e) => updateInstallmentPlan(idx, { start_date: e.target.value })}
                        />
                      </div>
                    </div>
                    {count > 0 && amount > 0 && (
                      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                        PKR {(amount / count).toLocaleString(undefined, { maximumFractionDigits: 0 })} ×{" "}
                        {count}, {plan.frequency.toLowerCase()}
                      </p>
                    )}
                  </div>
                );
              })}
              <p className="text-xs text-slate-400 dark:text-slate-500">
                Add one plan per installment schedule — e.g. a Monthly plan and a separate custom
                one running side by side for a client paying both.
              </p>
            </div>

            {(previewDownPayment > 0 || previewPlansTotal > 0) && (
              <div className="mt-3 grid grid-cols-2 gap-3 rounded-lg bg-brand-50 px-4 py-2.5 text-sm text-brand-800 sm:grid-cols-5">
                <div>
                  Total: <span className="font-semibold">PKR {previewTotal.toLocaleString()}</span>
                </div>
                <div>
                  Down Payment: <span className="font-semibold">PKR {previewDownPayment.toLocaleString()}</span>
                </div>
                <div>
                  Installments: <span className="font-semibold">PKR {previewPlansTotal.toLocaleString()}</span>
                </div>
                <div>
                  Extra Charges: <span className="font-semibold">PKR {previewExtraCharges.toLocaleString()}</span>
                </div>
                <div className={previewBalance !== 0 ? "font-semibold text-danger-700" : "font-semibold"}>
                  {previewBalance === 0 ? "Balanced" : `Unmatched: PKR ${previewBalance.toLocaleString()}`}
                </div>
              </div>
            )}
          </div>

          <div>
            <Label htmlFor="b_remarks">Narration (optional)</Label>
            <textarea
              id="b_remarks"
              rows={3}
              placeholder="Any description or note about this booking…"
              value={form.remarks}
              onChange={(e) => setForm({ ...form, remarks: e.target.value })}
              className={textareaClass}
            />
          </div>

          <label
            className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm ${
              form.for_investor
                ? "border-investor-500 bg-investor-50"
                : "border-slate-200 dark:border-navy-700"
            }`}
          >
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-investor-500"
              checked={form.for_investor}
              onChange={(e) => setForm({ ...form, for_investor: e.target.checked })}
            />
            <span>
              <span className="font-medium text-navy-900 dark:text-slate-100">
                Is this unit booked for an investor?
              </span>
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                This unit is being given to an investor in place of cash — it will appear in a different color on the unit map.
              </span>
            </span>
          </label>

          {formError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger-700">{formError}</p>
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
            <Button type="submit" disabled={createBooking.isPending}>
              Create Booking
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={!!detailBooking}
        onClose={() => {
          setDetailBooking(null);
          setMessageOpen(false);
        }}
        title={detailBooking ? `Booking ${detailBooking.booking_ref_no}` : ""}
        description={detailBooking ? `${detailBooking.project.project_name} · ${detailBooking.unit.unit_number}` : ""}
        className="max-w-2xl"
      >
        {detailBooking && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-4 text-sm">
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Allottee</p>
                <p className="mt-0.5 font-medium text-navy-900 dark:text-slate-100">{detailBooking.allottee.name}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Total Price</p>
                <p className="mt-0.5 font-medium text-navy-900 dark:text-slate-100">
                  PKR {Number(detailBooking.total_price).toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Status</p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <BookingStatusBadge status={detailBooking.status} />
                  {detailBooking.for_investor && <Badge tone="investor">Investor</Badge>}
                </div>
              </div>
            </div>

            {detailBooking.status !== "Cancelled" && (
              <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-investor-500"
                  checked={detailBooking.for_investor}
                  disabled={setForInvestor.isPending}
                  onChange={(e) => setForInvestor.mutate(e.target.checked)}
                />
                Is this unit booked for an investor?
              </label>
            )}

            {detailBooking.remarks && (
              <div className="rounded-lg bg-slate-50 px-3 py-2 text-sm dark:bg-navy-800/60">
                <p className="text-xs text-slate-500 dark:text-slate-400">Narration</p>
                <p className="mt-0.5 whitespace-pre-wrap text-navy-900 dark:text-slate-100">{detailBooking.remarks}</p>
              </div>
            )}

            {detailBooking.status === "Cancelled" && bookingRefund && (
              <div className="rounded-lg border border-slate-200 px-4 py-3 text-sm dark:border-navy-700">
                <div className="flex items-center justify-between">
                  <span className="text-navy-900 dark:text-slate-100">
                    Refund owed to {detailBooking.allottee.name}: PKR{" "}
                    {Number(bookingRefund.gross_amount).toLocaleString()}
                  </span>
                  <Badge tone={bookingRefund.status === "Paid" ? "success" : "warning"}>
                    {bookingRefund.status}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {bookingRefund.status === "Pending" &&
                    "This was paid before cancellation and is tracked as a pending refund — pay it out from the Refunds tab."}
                  {bookingRefund.status === "Partially Paid" &&
                    `Partially paid out under ${bookingRefund.refund_no} — continue it from the Refunds tab.`}
                  {bookingRefund.status === "Paid" && `Paid out in full as ${bookingRefund.refund_no}.`}
                </p>
              </div>
            )}

            {transfers && transfers.length > 0 && (
              <div className="border-t border-slate-100 dark:border-navy-800 pt-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                  Ownership History
                </p>
                {/* Original allottee, then each transfer in date order (API returns newest first). */}
                <ol className="space-y-1.5 text-sm">
                  {[
                    {
                      key: "original",
                      party: transfers[transfers.length - 1].from_allottee,
                      since: detailBooking.booking_date,
                      via: "Original booking",
                    },
                    ...transfers
                      .slice()
                      .reverse()
                      .map((t) => ({ key: t.transfer_no, party: t.to_allottee, since: t.transfer_date, via: t.transfer_no })),
                  ].map((o, i, all) => (
                    <li key={o.key} className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className="text-navy-900 dark:text-slate-100">
                        <span className="mr-1.5 text-xs text-slate-400">{i + 1}.</span>
                        {o.party.name}
                        {o.party.mobile && (
                          <span className="ml-1.5 text-xs text-slate-500 dark:text-slate-400">{o.party.mobile}</span>
                        )}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {o.since} → {all[i + 1]?.since ?? "current owner"} · {o.via}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            <div className="border-t border-slate-100 dark:border-navy-800 pt-3">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                Booking Agent
              </p>
              <div className="grid grid-cols-[1fr_auto_auto] items-end gap-2">
                <div>
                  <Label htmlFor="detail_agent">Agent</Label>
                  <Select
                    id="detail_agent"
                    value={agentAssignForm.booking_agent_id}
                    onChange={(e) => {
                      const agent = agents?.find((a) => a.id === Number(e.target.value));
                      setAgentAssignForm({
                        booking_agent_id: e.target.value,
                        commission_mode: "percent",
                        agent_commission_percent: agent
                          ? String(agent.default_commission_percent)
                          : "",
                        agent_commission_amount: "",
                      });
                    }}
                  >
                    <option value="">— None —</option>
                    {agents?.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="w-52">
                  <CommissionField
                    id="detail_agent_commission"
                    value={agentAssignForm}
                    disabled={!agentAssignForm.booking_agent_id}
                    onChange={(patch) => setAgentAssignForm((f) => ({ ...f, ...patch }))}
                  />
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={assignAgent.isPending}
                  onClick={() => assignAgent.mutate()}
                >
                  Save
                </Button>
              </div>
            </div>

            <UnitPartnersSection bookingId={detailBooking.id} readOnly={detailBooking.status === "Cancelled"} />

            <div>
              <div className="mb-2 flex items-center justify-between">
                <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                  Extra Charges
                </p>
                {detailBooking.status !== "Cancelled" && (
                  <Button size="sm" variant="secondary" onClick={openAddExtraCharge}>
                    <Plus className="h-3.5 w-3.5" />
                    Add Extra Charge
                  </Button>
                )}
              </div>
              {detailBooking.extra_charges.length === 0 ? (
                <p className="text-xs text-slate-400 dark:text-slate-500">
                  None yet — add one any time (e.g. once utilities/documents charges are known).
                </p>
              ) : (
                <div className="space-y-1.5">
                  {detailBooking.extra_charges.map((c) => {
                    const line = detailBooking.schedule_lines.find((l) => l.id === c.schedule_line_id);
                    const paid = line ? Number(line.paid_amount) > 0 : false;
                    return (
                      <div
                        key={c.id}
                        className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-sm dark:border-navy-800"
                      >
                        <span className="text-navy-900 dark:text-slate-100">
                          {c.reason_label} · PKR {Number(c.amount).toLocaleString()} · {c.charge_date}
                        </span>
                        <div className="flex items-center gap-1">
                          {detailBooking.status !== "Cancelled" && (
                            <button
                              onClick={() => openEditExtraCharge(c)}
                              title="Edit charge"
                              className="rounded-md p-1 text-slate-400 hover:bg-brand-50 hover:text-brand-600"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {!paid && (
                            <button
                              onClick={async () => {
                                const ok = await confirm(`Remove "${c.reason_label}" charge?`, {
                                  danger: true,
                                  confirmLabel: "Remove",
                                });
                                if (ok) deleteExtraCharge.mutate(c.id);
                              }}
                              title="Remove charge"
                              className="rounded-md p-1 text-slate-400 hover:bg-danger-50 hover:text-danger-500"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                <CalendarClock className="h-3.5 w-3.5" />
                Payment Schedule
              </p>
              <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-100 dark:border-navy-800">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-3 py-2 font-medium">Label</th>
                      <th className="px-3 py-2 font-medium">Due Date</th>
                      <th className="px-3 py-2 text-right font-medium">Amount</th>
                      <th className="px-3 py-2 text-right font-medium">Balance</th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                    {detailBooking.schedule_lines.map((line) => {
                      const balance = Number(line.amount) - Number(line.paid_amount);
                      return (
                        <tr key={line.id}>
                          <td className="px-3 py-2 text-navy-800 dark:text-slate-200">{line.label}</td>
                          <td className="px-3 py-2 text-slate-500 dark:text-slate-400">{line.due_date}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-navy-900 dark:text-slate-100">
                            {Number(line.amount).toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums font-medium text-warning-700">
                            {balance > 0 ? balance.toLocaleString() : "—"}
                          </td>
                          <td className="px-3 py-2 text-right">
                            {balance > 0 && (
                              <button
                                onClick={() =>
                                  window.open(
                                    `/bookings/${detailBooking.id}/schedule-lines/${line.id}/invoice/print`,
                                    "_blank",
                                  )
                                }
                                title="Print Invoice"
                                className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                              >
                                <Printer className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-navy-800 pt-4">
              <div className="flex flex-wrap gap-2">
                {detailBooking.status !== "Cancelled" && (
                  <Button size="sm" variant="secondary" onClick={() => openEditBooking(detailBooking)}>
                    <Pencil className="h-3.5 w-3.5" />
                    Edit Booking
                  </Button>
                )}
                {detailBooking.status !== "Confirmed" && detailBooking.status !== "Cancelled" && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => updateStatus.mutate({ id: detailBooking.id, status: "Confirmed" })}
                  >
                    Confirm
                  </Button>
                )}
                {detailBooking.status !== "Possession Given" && detailBooking.status !== "Cancelled" && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      updateStatus.mutate({ id: detailBooking.id, status: "Possession Given" })
                    }
                  >
                    Mark Possession Given
                  </Button>
                )}
                {detailBooking.status !== "Cancelled" && (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      const paidSoFar = detailBooking.schedule_lines.reduce(
                        (s, l) => s + Number(l.paid_amount),
                        0,
                      );
                      const ok = await confirm(
                        paidSoFar > 0
                          ? `Cancel this booking? The unit will become Available again, and a pending refund of PKR ${paidSoFar.toLocaleString()} will be tracked in the Refunds tab.`
                          : "Cancel this booking? The unit will become Available again.",
                        { danger: true, confirmLabel: "Cancel booking" },
                      );
                      if (ok) updateStatus.mutate({ id: detailBooking.id, status: "Cancelled" });
                    }}
                  >
                    Cancel Booking
                  </Button>
                )}
                {detailBooking.status !== "Cancelled" && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setTransferForm({ to_allottee_id: "", narration: "" });
                      setTransferError(null);
                      setTransferModalOpen(true);
                    }}
                  >
                    Transfer Owner
                  </Button>
                )}
                {detailBooking.allottee.mobile && (
                  <Button size="sm" variant="secondary" onClick={() => setMessageOpen(true)}>
                    <MessageCircle className="h-3.5 w-3.5" />
                    Send WhatsApp / SMS
                  </Button>
                )}
                <div className="relative">
                  <Button
                    ref={letterMenuButtonRef}
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const rect = letterMenuButtonRef.current?.getBoundingClientRect();
                      if (rect) {
                        const openUp = window.innerHeight - rect.bottom < 160;
                        setLetterMenuPos({
                          left: rect.left,
                          top: openUp ? undefined : rect.bottom + 4,
                          bottom: openUp ? window.innerHeight - rect.top + 4 : undefined,
                        });
                      }
                      setLetterMenuOpen((o) => !o);
                    }}
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Print Letter ▾
                  </Button>
                  {letterMenuOpen && (
                    <>
                      <div className="fixed inset-0 z-10" onClick={() => setLetterMenuOpen(false)} />
                      <div
                        style={{
                          position: "fixed",
                          left: letterMenuPos.left,
                          top: letterMenuPos.top,
                          bottom: letterMenuPos.bottom,
                        }}
                        className="z-20 w-48 rounded-lg border border-slate-200 bg-white py-1 shadow-lg dark:border-navy-700 dark:bg-navy-900"
                      >
                        <button
                          onClick={() => {
                            window.open(`/bookings/${detailBooking.id}/letter/allotment/print`, "_blank");
                            setLetterMenuOpen(false);
                          }}
                          className="block w-full px-3 py-2 text-left text-sm text-navy-800 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-navy-800"
                        >
                          Allotment Letter
                        </button>
                        <button
                          disabled={!transfers || transfers.length === 0}
                          title={!transfers || transfers.length === 0 ? "This booking has never been transferred" : undefined}
                          onClick={() => {
                            window.open(`/bookings/${detailBooking.id}/letter/transfer/print`, "_blank");
                            setLetterMenuOpen(false);
                          }}
                          className="block w-full px-3 py-2 text-left text-sm text-navy-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent dark:text-slate-200 dark:hover:bg-navy-800 dark:disabled:text-slate-600"
                        >
                          Transfer Letter
                        </button>
                        <button
                          disabled={
                            !detailBooking.schedule_lines.every(
                              (l) => Number(l.paid_amount) >= Number(l.amount),
                            )
                          }
                          title={
                            !detailBooking.schedule_lines.every(
                              (l) => Number(l.paid_amount) >= Number(l.amount),
                            )
                              ? "All installments must be fully paid first"
                              : undefined
                          }
                          onClick={() => {
                            window.open(`/bookings/${detailBooking.id}/letter/possession/print`, "_blank");
                            setLetterMenuOpen(false);
                          }}
                          className="block w-full px-3 py-2 text-left text-sm text-navy-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent dark:text-slate-200 dark:hover:bg-navy-800 dark:disabled:text-slate-600"
                        >
                          Possession Letter
                        </button>
                        <div className="my-1 border-t border-slate-100 dark:border-navy-800" />
                        <button
                          onClick={() => {
                            setCustomLetterForm({
                              subject: `Regarding Unit ${detailBooking.unit.unit_number}, Booking Ref ${detailBooking.booking_ref_no}`,
                              body: `Dear ${detailBooking.allottee.name},\n\n`,
                            });
                            setCustomLetterOpen(true);
                            setLetterMenuOpen(false);
                          }}
                          className="block w-full px-3 py-2 text-left text-sm text-navy-800 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-navy-800"
                        >
                          Custom Letter…
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
              <button
                onClick={async () => {
                  const ok = await confirm("Permanently delete this booking?", {
                    danger: true,
                    confirmLabel: "Delete",
                  });
                  if (ok) deleteBooking.mutate(detailBooking.id);
                }}
                title="Delete booking"
                className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-danger-50 hover:text-danger-500"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* ---- Edit Booking Modal ---- */}
      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={detailBooking ? `Edit Booking ${detailBooking.booking_ref_no}` : "Edit Booking"}
        description="Fix the price, discount, narration or any installment. Amounts already received can't be reduced or removed. Extra charges are edited from their own list."
        className="max-w-3xl"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setEditError(null);
            updateBooking.mutate();
          }}
          className="space-y-4"
        >
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <Label htmlFor="eb_date">Booking Date</Label>
              <Input
                id="eb_date"
                type="date"
                required
                value={editForm.booking_date}
                onChange={(e) => setEditForm({ ...editForm, booking_date: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="eb_price">Price (PKR)</Label>
              <Input
                id="eb_price"
                type="number"
                min="1"
                required
                value={editForm.unit_price}
                onChange={(e) => setEditForm({ ...editForm, unit_price: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="eb_discount">Discount</Label>
              <Input
                id="eb_discount"
                type="number"
                min="0"
                value={editForm.discount}
                onChange={(e) => setEditForm({ ...editForm, discount: e.target.value })}
              />
            </div>
            <div>
              <Label>After Discount</Label>
              <p className="flex h-10 items-center text-sm font-semibold text-navy-900 dark:text-slate-100">
                PKR {editBasePrice.toLocaleString()}
              </p>
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                Payment Schedule
              </p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  const last = editForm.lines[editForm.lines.length - 1];
                  setEditForm((f) => ({
                    ...f,
                    lines: [
                      ...f.lines,
                      {
                        key: `new${Date.now()}`,
                        id: null,
                        label: "Installment",
                        due_date: last?.due_date ?? f.booking_date,
                        amount: editUnscheduled > 0 ? String(editUnscheduled) : "",
                        paid: 0,
                      },
                    ],
                  }));
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Line
              </Button>
            </div>
            <div className="max-h-80 overflow-y-auto rounded-lg border border-slate-100 dark:border-navy-800">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 z-[1] bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-navy-800 dark:text-slate-400">
                  <tr>
                    <th className="px-2 py-2 font-medium">Label</th>
                    <th className="px-2 py-2 font-medium">Due Date</th>
                    <th className="px-2 py-2 font-medium">Amount</th>
                    <th className="px-2 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                  {editForm.lines.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-3 py-6 text-center text-xs text-slate-400">
                        No installments — add a line.
                      </td>
                    </tr>
                  )}
                  {editForm.lines.map((l) => (
                    <tr key={l.key}>
                      <td className="px-2 py-1.5">
                        <Input
                          aria-label="Label"
                          required
                          maxLength={50}
                          value={l.label}
                          onChange={(e) => setEditLine(l.key, { label: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <Input
                          aria-label="Due date"
                          type="date"
                          required
                          value={l.due_date}
                          onChange={(e) => setEditLine(l.key, { due_date: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <Input
                          aria-label="Amount"
                          type="number"
                          min={l.paid > 0 ? l.paid : 1}
                          required
                          value={l.amount}
                          onChange={(e) => setEditLine(l.key, { amount: e.target.value })}
                        />
                        {l.paid > 0 && (
                          <p className="mt-0.5 text-[11px] text-slate-400">Received: {l.paid.toLocaleString()}</p>
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <button
                          type="button"
                          disabled={l.paid > 0}
                          title={l.paid > 0 ? "Payment received on this line — can't remove" : "Remove line"}
                          onClick={() => setEditForm((f) => ({ ...f, lines: f.lines.filter((x) => x.key !== l.key) }))}
                          className="rounded-md p-1.5 text-slate-400 hover:bg-danger-50 hover:text-danger-500 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-3 rounded-lg bg-brand-50 px-4 py-2.5 text-sm text-brand-800">
              <div>
                Price: <span className="font-semibold">PKR {editBasePrice.toLocaleString()}</span>
              </div>
              <div>
                Schedule: <span className="font-semibold">PKR {editLinesTotal.toLocaleString()}</span>
              </div>
              <div className={editUnscheduled !== 0 ? "font-semibold text-danger-700" : "font-semibold"}>
                {editUnscheduled === 0
                  ? "Balanced"
                  : editUnscheduled > 0
                    ? `Unscheduled: PKR ${editUnscheduled.toLocaleString()}`
                    : `Over by PKR ${(-editUnscheduled).toLocaleString()}`}
              </div>
            </div>
          </div>

          <div>
            <Label htmlFor="eb_remarks">Narration (optional)</Label>
            <textarea
              id="eb_remarks"
              rows={3}
              value={editForm.remarks}
              onChange={(e) => setEditForm({ ...editForm, remarks: e.target.value })}
              className={textareaClass}
            />
          </div>

          {editError && <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger-700">{editError}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={updateBooking.isPending || editUnscheduled < 0}>
              Save Changes
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Transfer Owner Modal ---- */}
      <Modal
        open={transferModalOpen}
        onClose={() => setTransferModalOpen(false)}
        title="Transfer Booking"
        description={
          detailBooking
            ? `Move ${detailBooking.unit.unit_number} (${detailBooking.booking_ref_no}) from ${detailBooking.allottee.name} to a different allottee.`
            : undefined
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createTransfer.mutate();
          }}
          className="space-y-4"
        >
          {transferError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">{transferError}</p>
          )}
          <div>
            <Label htmlFor="transfer_to">New Allottee</Label>
            <Select
              id="transfer_to"
              required
              value={transferForm.to_allottee_id}
              onChange={(e) => setTransferForm({ ...transferForm, to_allottee_id: e.target.value })}
            >
              <option value="">Select allottee</option>
              {allottees
                ?.filter((a) => a.id !== detailBooking?.allottee_id)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} {a.cnic ? `(${a.cnic})` : ""}
                  </option>
                ))}
            </Select>
          </div>
          <div>
            <Label htmlFor="transfer_narration">Narration (optional)</Label>
            <Input
              id="transfer_narration"
              value={transferForm.narration}
              onChange={(e) => setTransferForm({ ...transferForm, narration: e.target.value })}
              placeholder="Reason for transfer, agreement ref, etc."
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setTransferModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createTransfer.isPending}>
              Transfer
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Add Extra Charge Modal ---- */}
      <Modal
        open={extraChargeModalOpen}
        onClose={() => {
          setExtraChargeModalOpen(false);
          setExtraChargeError(null);
        }}
        title={editingChargeId ? "Edit Extra Charge" : "Add Extra Charge"}
        description={detailBooking ? `${detailBooking.booking_ref_no} · ${detailBooking.unit.unit_number}` : undefined}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addExtraChargeToBooking.mutate();
          }}
          className="space-y-4"
        >
          {extraChargeError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">{extraChargeError}</p>
          )}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="ec_reason">For</Label>
              <Select
                id="ec_reason"
                value={extraChargeForm.reason}
                onChange={(e) =>
                  setExtraChargeForm({ ...extraChargeForm, reason: e.target.value as ExtraChargesReason })
                }
              >
                {extraChargesReasons.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </Select>
            </div>
            {extraChargeForm.reason === "Other" && (
              <div>
                <Label htmlFor="ec_custom">Charge Name</Label>
                <Input
                  id="ec_custom"
                  required
                  placeholder="What is this charge for?"
                  value={extraChargeForm.custom_reason}
                  onChange={(e) => setExtraChargeForm({ ...extraChargeForm, custom_reason: e.target.value })}
                />
              </div>
            )}
            <div>
              <Label htmlFor="ec_amount">Amount (PKR)</Label>
              <Input
                id="ec_amount"
                type="number"
                required
                value={extraChargeForm.amount}
                onChange={(e) => setExtraChargeForm({ ...extraChargeForm, amount: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="ec_date">Date</Label>
              <Input
                id="ec_date"
                type="date"
                required
                value={extraChargeDate}
                onChange={(e) => setExtraChargeDate(e.target.value)}
              />
            </div>
          </div>
          <div>
            <Label htmlFor="ec_narration">Narration (optional)</Label>
            <Input
              id="ec_narration"
              value={extraChargeForm.narration}
              onChange={(e) => setExtraChargeForm({ ...extraChargeForm, narration: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setExtraChargeModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={addExtraChargeToBooking.isPending}>
              {editingChargeId ? "Save Changes" : "Add Charge"}
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Custom Letter Modal ---- */}
      <Modal
        open={customLetterOpen}
        onClose={() => setCustomLetterOpen(false)}
        title="Custom Letter"
        description="Write your own letter for this booking — it prints on the same company letterhead."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!detailBooking) return;
            localStorage.setItem(
              `custom-letter-${detailBooking.id}`,
              JSON.stringify(customLetterForm),
            );
            window.open(`/bookings/${detailBooking.id}/letter/custom/print`, "_blank");
            setCustomLetterOpen(false);
          }}
          className="space-y-4"
        >
          <div>
            <Label htmlFor="custom_letter_subject">Subject</Label>
            <Input
              id="custom_letter_subject"
              required
              value={customLetterForm.subject}
              onChange={(e) => setCustomLetterForm({ ...customLetterForm, subject: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="custom_letter_body">Letter Body</Label>
            <textarea
              id="custom_letter_body"
              required
              rows={10}
              value={customLetterForm.body}
              onChange={(e) => setCustomLetterForm({ ...customLetterForm, body: e.target.value })}
              className="flex w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-navy-950 shadow-sm placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:border-brand-500 dark:border-navy-700 dark:bg-navy-800 dark:text-slate-100"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCustomLetterOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Print Letter</Button>
          </div>
        </form>
      </Modal>

      {detailBooking && messageOpen && (
        <SendMessageModal
          open={messageOpen}
          onClose={() => setMessageOpen(false)}
          defaultPhone={detailBooking.allottee.mobile ?? ""}
          defaultName={detailBooking.allottee.name}
          defaultMessage={`Dear ${detailBooking.allottee.name}, your booking ${detailBooking.booking_ref_no} for unit ${detailBooking.unit.unit_number} has been confirmed. Total price: PKR ${Number(
            detailBooking.total_price,
          ).toLocaleString()}. Thank you — Hamdan Builders and Developers.`}
          relatedType="Booking"
          relatedId={detailBooking.id}
        />
      )}
    </div>
  );
}
