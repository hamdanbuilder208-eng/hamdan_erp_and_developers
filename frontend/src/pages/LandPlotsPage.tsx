import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPin, Pencil, PieChart, Plus, Trash2, Users, Wallet, X } from "lucide-react";
import { api } from "../lib/api";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Input, Label, Select } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import { TableRowsSkeleton } from "../components/ui/Skeleton";
import { toast, apiErrorMessage } from "../lib/toast";
import { confirm } from "../lib/confirm";
import {
  PaymentDetailsFields,
  emptyPaymentDetails,
  paymentDetailsPayload,
  paymentDetailsSummary,
} from "../components/payments/PaymentDetailsFields";
import type {
  LandProperty,
  LandPropertyPaymentDirection,
  LandPropertyStatus,
  PartnerOption,
  PaymentMode,
  ProfitShareMethod,
  PropertyType,
  SizeUnit,
} from "../types";

const propertyTypes: PropertyType[] = ["Plot", "Land", "Commercial Shop", "SR", "Other"];
const sizeUnits: SizeUnit[] = ["Sq. Yd.", "Sq. Ft.", "Marla", "Kanal"];
const statuses: LandPropertyStatus[] = ["Available", "Reserved", "Sold"];
const paymentModes: PaymentMode[] = ["Cash", "Cheque", "Bank Transfer", "Online"];

const emptyPaymentForm = {
  amount: "",
  payment_date: "",
  mode_of_payment: "Cash" as PaymentMode,
  cheque_date: "",
  cheque_clearing_date: "",
  narration: "",
  ...emptyPaymentDetails(),
};
const todayIso = () => new Date().toISOString().slice(0, 10);

const emptyForm = {
  property_type: "Plot" as PropertyType,
  area_location: "",
  plot_file_no: "",
  size_number: "",
  size_unit: "Sq. Yd." as SizeUnit,
  owner_vendor: "",
  purchase_date: "",
  purchase_rate: "",
  purchase_expenses: "",
  sale_rate: "",
  remarks: "",
};

/** "company" = the company's own stake; otherwise a partner id from the pool. */
type OwnerRow = { owner: string; investment: string; profit_percent: string };
const COMPANY = "company";
const COMPANY_NAME = "Hamdan (Company)";
const emptyPartnerRows = (): OwnerRow[] => [
  { owner: COMPANY, investment: "", profit_percent: "" },
  { owner: "", investment: "", profit_percent: "" },
];

const pkr = (n: number) => `Rs ${Math.round(n).toLocaleString()}`;
const pct = (n: number) => `${Math.round(n * 100) / 100}%`;

/** Who gets what when a property sells: profit is split by the agreed
 *  profit share, a loss by investment; each gets their investment back on top. */
function profitDistribution(
  owners: { name: string; investment: number; profit_percent: number }[],
  totalCost: number,
  salePrice: number,
  saleExpenses: number,
) {
  const netSale = salePrice - saleExpenses;
  const profit = netSale - totalCost;
  const totalInvestment = owners.reduce((s, o) => s + o.investment, 0);
  const rows = owners.map((o) => {
    const investmentPercent = totalInvestment > 0 ? (o.investment / totalInvestment) * 100 : 0;
    const sharePercent = profit >= 0 ? o.profit_percent : investmentPercent;
    const profitAmount = (profit * sharePercent) / 100;
    return { ...o, investmentPercent, sharePercent, profitAmount, payout: o.investment + profitAmount };
  });
  return { netSale, profit, totalInvestment, rows };
}

function ownersOf(p: LandProperty) {
  const totalCost = Number(p.purchase_rate ?? 0) + Number(p.purchase_expenses ?? 0);
  return p.partners.length
    ? p.partners.map((o) => ({
        name: o.partner_name,
        investment: Number(o.investment_amount),
        profit_percent: Number(o.profit_share_percent),
      }))
    : [{ name: COMPANY_NAME, investment: totalCost, profit_percent: 100 }];
}

export default function LandPlotsPage() {
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = React.useState(false);
  const [filterType, setFilterType] = React.useState("");
  const [filterStatus, setFilterStatus] = React.useState("");
  const [form, setForm] = React.useState(emptyForm);

  const { data: properties, isLoading } = useQuery({
    queryKey: ["land-properties", filterType, filterStatus],
    queryFn: async () =>
      (
        await api.get<LandProperty[]>("/land-properties/", {
          params: {
            property_type: filterType || undefined,
            status_filter: filterStatus || undefined,
          },
        })
      ).data,
  });

  // The investor/partner pool to pick partners from.
  const { data: partnerOptions } = useQuery({
    queryKey: ["land-partner-options"],
    queryFn: async () => (await api.get<PartnerOption[]>("/land-properties/partner-options")).data,
  });

  // Ownership: the company's alone, or shared with investors.
  const [isPartnership, setIsPartnership] = React.useState(false);
  const [shareMethod, setShareMethod] = React.useState<ProfitShareMethod>("By Investment");
  const [ownerRows, setOwnerRows] = React.useState<OwnerRow[]>(emptyPartnerRows());

  const formTotalCost = (Number(form.purchase_rate) || 0) + (Number(form.purchase_expenses) || 0);
  const ownerInvestmentTotal = ownerRows.reduce((s, r) => s + (Number(r.investment) || 0), 0);
  const ownerProfitTotal = ownerRows.reduce((s, r) => s + (Number(r.profit_percent) || 0), 0);
  const investmentPercentOf = (r: OwnerRow) =>
    ownerInvestmentTotal > 0 ? ((Number(r.investment) || 0) / ownerInvestmentTotal) * 100 : 0;
  const investmentsMatch = formTotalCost <= 0 || Math.abs(ownerInvestmentTotal - formTotalCost) <= 1;
  const sharesMatch = shareMethod === "By Investment" || Math.abs(ownerProfitTotal - 100) <= 0.01;
  const ownershipProblem = !isPartnership
    ? null
    : ownerRows.some((r) => !r.owner)
      ? "Har line ke liye partner chunein"
      : !ownerRows.some((r) => r.owner !== COMPANY)
        ? "Kam se kam ek investor add karein"
        : !investmentsMatch
          ? `Investment ${pkr(ownerInvestmentTotal)} hai, total cost ${pkr(formTotalCost)} — barabar honi chahiye`
          : !sharesMatch
            ? `Profit share ${pct(ownerProfitTotal)} hai — 100% hona chahiye`
            : null;

  // Same form for adding and editing a property (edit fixes rates entered
  // wrong or before the deal was final).
  const [editingId, setEditingId] = React.useState<number | null>(null);
  const openCreate = () => {
    setEditingId(null);
    setForm(emptyForm);
    setIsPartnership(false);
    setShareMethod("By Investment");
    setOwnerRows(emptyPartnerRows());
    setModalOpen(true);
  };
  const openEdit = (p: LandProperty) => {
    setEditingId(p.id);
    setForm({
      property_type: p.property_type,
      area_location: p.area_location,
      plot_file_no: p.plot_file_no ?? "",
      size_number: String(p.size_number ?? ""),
      size_unit: p.size_unit,
      owner_vendor: p.owner_vendor ?? "",
      purchase_date: p.purchase_date ?? "",
      purchase_rate: p.purchase_rate != null ? String(p.purchase_rate) : "",
      purchase_expenses: Number(p.purchase_expenses) ? String(p.purchase_expenses) : "",
      sale_rate: p.sale_rate != null ? String(p.sale_rate) : "",
      remarks: p.remarks ?? "",
    });
    setIsPartnership(p.partners.length > 0);
    setShareMethod(p.profit_share_method);
    setOwnerRows(
      p.partners.length
        ? p.partners.map((o) => ({
            owner: o.partner_id == null ? COMPANY : String(o.partner_id),
            investment: String(o.investment_amount),
            profit_percent: String(o.profit_share_percent),
          }))
        : emptyPartnerRows(),
    );
    setModalOpen(true);
  };

  const saveProperty = useMutation({
    mutationFn: async () => {
      const body = {
        property_type: form.property_type,
        area_location: form.area_location,
        plot_file_no: form.plot_file_no || null,
        size_number: form.size_number ? Number(form.size_number) : 0,
        size_unit: form.size_unit,
        owner_vendor: form.owner_vendor || null,
        purchase_date: form.purchase_date || null,
        purchase_rate: form.purchase_rate ? Number(form.purchase_rate) : null,
        purchase_expenses: Number(form.purchase_expenses) || 0,
        sale_rate: form.sale_rate ? Number(form.sale_rate) : null,
        remarks: form.remarks || null,
        profit_share_method: shareMethod,
        partners: isPartnership
          ? ownerRows.map((r) => ({
              partner_id: r.owner === COMPANY ? null : Number(r.owner),
              investment_amount: Number(r.investment) || 0,
              profit_share_percent: shareMethod === "Custom" ? Number(r.profit_percent) || 0 : null,
            }))
          : [],
      };
      return editingId
        ? (await api.put<LandProperty>(`/land-properties/${editingId}`, body)).data
        : (await api.post<LandProperty>("/land-properties/", body)).data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["land-properties"] });
      setModalOpen(false);
      setForm(emptyForm);
      toast.success(editingId ? "Property updated." : "Property added.");
      setEditingId(null);
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to save property.")),
  });

  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: LandPropertyStatus }) =>
      api.put(`/land-properties/${id}`, { status }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["land-properties"] }),
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to update status.")),
  });

  // Marking Sold asks for the price it actually sold for — it often differs
  // from the rate hoped for at entry (e.g. planned 15 lac, sold at 11 lac) —
  // and shows how the money is split among the partners.
  const [sellProperty, setSellProperty] = React.useState<LandProperty | null>(null);
  const [sellForm, setSellForm] = React.useState({ price: "", expenses: "", buyer: "", date: "" });
  const openSale = (p: LandProperty) => {
    setSellProperty(p);
    setSellForm({
      price: p.sale_rate != null ? String(p.sale_rate) : "",
      expenses: Number(p.sale_expenses) ? String(p.sale_expenses) : "",
      buyer: p.buyer_name ?? "",
      date: p.sale_date ?? todayIso(),
    });
  };
  const changeStatus = (p: LandProperty, status: LandPropertyStatus) => {
    if (status === "Sold") openSale(p);
    else updateStatus.mutate({ id: p.id, status });
  };

  const confirmSale = useMutation({
    mutationFn: async () =>
      api.put(`/land-properties/${sellProperty!.id}`, {
        status: "Sold",
        sale_rate: Number(sellForm.price),
        sale_expenses: Number(sellForm.expenses) || 0,
        buyer_name: sellForm.buyer || null,
        sale_date: sellForm.date || null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["land-properties"] });
      setSellProperty(null);
      toast.success("Sale recorded.");
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to record sale.")),
  });

  const [detailPropertyId, setDetailPropertyId] = React.useState<number | null>(null);
  const detailProperty = properties?.find((p) => p.id === detailPropertyId) ?? null;

  const [paymentModalOpen, setPaymentModalOpen] = React.useState(false);
  const [paymentForm, setPaymentForm] = React.useState(emptyPaymentForm);
  const [paymentError, setPaymentError] = React.useState<string | null>(null);

  const paymentDirection: LandPropertyPaymentDirection =
    detailProperty?.status === "Sold" ? "From Buyer" : "To Seller";

  const recordPayment = useMutation({
    mutationFn: async () =>
      api.post(`/land-properties/${detailProperty!.id}/payments`, {
        direction: paymentDirection,
        amount: Number(paymentForm.amount),
        payment_date: paymentForm.payment_date || todayIso(),
        mode_of_payment: paymentForm.mode_of_payment,
        narration: paymentForm.narration || null,
        ...(paymentForm.mode_of_payment === "Cheque"
          ? {
              cheque_date: paymentForm.cheque_date || null,
              cheque_clearing_date: paymentForm.cheque_clearing_date || null,
            }
          : {}),
        ...paymentDetailsPayload(paymentForm.mode_of_payment, paymentForm),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["land-properties"] });
      queryClient.invalidateQueries({ queryKey: ["pending-cheques"] });
      setPaymentModalOpen(false);
      setPaymentForm(emptyPaymentForm);
      setPaymentError(null);
      toast.success("Payment recorded.");
    },
    onError: (err: unknown) => setPaymentError(apiErrorMessage(err, "Failed to record payment.")),
  });

  const updateLandChequeStatus = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: "Cleared" | "Bounced" }) =>
      api.patch(`/land-properties/payments/${id}/cheque-status`, { status }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["land-properties"] });
      queryClient.invalidateQueries({ queryKey: ["pending-cheques"] });
    },
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to update cheque status.")),
  });

  const deletePayment = useMutation({
    mutationFn: async (paymentId: number) => api.delete(`/land-properties/payments/${paymentId}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["land-properties"] }),
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to delete payment.")),
  });

  const updateDueDate = useMutation({
    mutationFn: async ({ id, field, value }: { id: number; field: string; value: string }) =>
      api.put(`/land-properties/${id}`, { [field]: value || null }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["land-properties"] }),
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to update due date.")),
  });

  const deleteProperty = useMutation({
    mutationFn: async (id: number) => api.delete(`/land-properties/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["land-properties"] }),
    onError: (err: unknown) => {
      toast.error(apiErrorMessage(err, "Failed to delete property."));
    },
  });

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-navy-950 dark:text-white">Land / Plots / Commercial</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Non-flat inventory — open plots, land and commercial shops handled as a dealer.
          </p>
        </div>
        <Button onClick={openCreate}>
          <Plus className="h-4 w-4" />
          New Property
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Select value={filterType} onChange={(e) => setFilterType(e.target.value)} className="w-44">
          <option value="">All Types</option>
          {propertyTypes.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </Select>
        <Select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} className="w-44">
          <option value="">All Statuses</option>
          {statuses.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
      </div>

      <Card className="overflow-hidden">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <tr>
              <th className="px-5 py-3 font-medium">Ref No.</th>
              <th className="px-5 py-3 font-medium">Type</th>
              <th className="px-5 py-3 font-medium">Area / Location</th>
              <th className="px-5 py-3 font-medium">Size</th>
              <th className="px-5 py-3 font-medium">Purchase</th>
              <th className="px-5 py-3 font-medium">Sale Price</th>
              <th className="px-5 py-3 font-medium">Status</th>
              <th className="px-5 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
            {isLoading && <TableRowsSkeleton rows={4} cols={8} />}
            {!isLoading && properties?.length === 0 && (
              <tr>
                <td colSpan={8} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                  No properties yet. Click "New Property" to add plots/land/commercial units.
                </td>
              </tr>
            )}
            {properties?.map((p) => (
              <tr key={p.id} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">
                  {p.property_ref_no}
                  {p.plot_file_no && <span className="block font-sans">{p.plot_file_no}</span>}
                </td>
                <td className="px-5 py-3 text-navy-900 dark:text-slate-100">{p.property_type}</td>
                <td className="px-5 py-3 text-navy-900 dark:text-slate-100">
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500" />
                    {p.area_location}
                  </span>
                  {p.partners.length > 0 && (
                    <span
                      className="mt-0.5 flex items-center gap-1 text-xs text-brand-600"
                      title={p.partners
                        .map((o) => `${o.partner_name}: ${pkr(Number(o.investment_amount))} · ${pct(Number(o.profit_share_percent))}`)
                        .join("\n")}
                    >
                      <Users className="h-3 w-3" />
                      Partnership — {p.partners.map((o) => o.partner_name).join(", ")}
                    </span>
                  )}
                </td>
                <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                  {Number(p.size_number).toLocaleString()} {p.size_unit}
                </td>
                <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                  {p.purchase_rate ? `PKR ${Number(p.purchase_rate).toLocaleString()}` : "—"}
                </td>
                <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                  {p.sale_rate ? `PKR ${Number(p.sale_rate).toLocaleString()}` : "—"}
                  {p.status === "Sold" && p.sale_rate && p.purchase_rate && (() => {
                    const net =
                      Number(p.sale_rate) - Number(p.sale_expenses ?? 0) -
                      Number(p.purchase_rate) - Number(p.purchase_expenses ?? 0);
                    return (
                      <span className={`block text-xs ${net >= 0 ? "text-success-700" : "text-danger-600"}`}>
                        {net >= 0 ? "Profit" : "Loss"} PKR {Math.abs(net).toLocaleString()}
                      </span>
                    );
                  })()}
                </td>
                <td className="px-5 py-3">
                  {p.status === "Rented" ? (
                    <span className="text-xs font-medium text-slate-500 dark:text-slate-400" title="Managed from Rentals">
                      Rented
                    </span>
                  ) : (
                    <Select
                      value={p.status}
                      onChange={(e) => changeStatus(p, e.target.value as LandPropertyStatus)}
                      className="h-8 w-32 text-xs"
                    >
                      {statuses.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </Select>
                  )}
                </td>
                <td className="px-5 py-3 text-right">
                  <div className="flex items-center justify-end gap-1">
                    <button
                      onClick={() => openEdit(p)}
                      title="Edit property"
                      className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    {p.status === "Sold" && (
                      <button
                        onClick={() => openSale(p)}
                        title="Sale & profit distribution"
                        className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-success-50 hover:text-success-700"
                      >
                        <PieChart className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {(p.status === "Reserved" || p.status === "Sold") && (
                      <button
                        onClick={() => setDetailPropertyId(p.id)}
                        title="Payments"
                        className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-slate-100 hover:text-navy-700 dark:hover:bg-navy-800"
                      >
                        <Wallet className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      onClick={async () => {
                        const ok = await confirm(`Delete property "${p.property_ref_no}"?`, {
                          danger: true,
                          confirmLabel: "Delete",
                        });
                        if (ok) deleteProperty.mutate(p.id);
                      }}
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
        onClose={() => setModalOpen(false)}
        title={editingId ? "Edit Property" : "New Property"}
        description={
          editingId
            ? "Correct the details or rates — e.g. set the actual sale price."
            : "Add a plot, land, or commercial unit to inventory."
        }
        className="max-w-3xl"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveProperty.mutate();
          }}
          className="space-y-4"
        >
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="property_type">Property Type</Label>
              <Select
                id="property_type"
                value={form.property_type}
                onChange={(e) => setForm({ ...form, property_type: e.target.value as PropertyType })}
              >
                {propertyTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="area_location">Area / Location</Label>
              <Input
                id="area_location"
                required
                value={form.area_location}
                onChange={(e) => setForm({ ...form, area_location: e.target.value })}
                placeholder="e.g. Korangi Industrial Area"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div>
              <Label htmlFor="plot_file_no">Plot / File No.</Label>
              <Input
                id="plot_file_no"
                value={form.plot_file_no}
                onChange={(e) => setForm({ ...form, plot_file_no: e.target.value })}
                placeholder="e.g. A-125"
              />
            </div>
            <div>
              <Label htmlFor="size_number">Size</Label>
              <Input
                id="size_number"
                type="number"
                value={form.size_number}
                onChange={(e) => setForm({ ...form, size_number: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="size_unit">Unit</Label>
              <Select
                id="size_unit"
                value={form.size_unit}
                onChange={(e) => setForm({ ...form, size_unit: e.target.value as SizeUnit })}
              >
                {sizeUnits.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="owner_vendor">Owner / Vendor</Label>
              <Input
                id="owner_vendor"
                value={form.owner_vendor}
                onChange={(e) => setForm({ ...form, owner_vendor: e.target.value })}
                placeholder="Whose property is being sold/dealt"
              />
            </div>
            <div>
              <Label htmlFor="purchase_date">Purchase Date</Label>
              <Input
                id="purchase_date"
                type="date"
                value={form.purchase_date}
                onChange={(e) => setForm({ ...form, purchase_date: e.target.value })}
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div>
              <Label htmlFor="purchase_rate">Purchase Rate (total)</Label>
              <Input
                id="purchase_rate"
                type="number"
                value={form.purchase_rate}
                onChange={(e) => setForm({ ...form, purchase_rate: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="purchase_expenses">Purchase Expenses</Label>
              <Input
                id="purchase_expenses"
                type="number"
                min="0"
                value={form.purchase_expenses}
                onChange={(e) => setForm({ ...form, purchase_expenses: e.target.value })}
                placeholder="0"
              />
            </div>
            <div>
              <Label htmlFor="sale_rate">Sale Price{editingId ? "" : " (expected)"}</Label>
              <Input
                id="sale_rate"
                type="number"
                value={form.sale_rate}
                onChange={(e) => setForm({ ...form, sale_rate: e.target.value })}
              />
            </div>
          </div>

          <div>
            <Label htmlFor="remarks">Remarks</Label>
            <Input
              id="remarks"
              value={form.remarks}
              onChange={(e) => setForm({ ...form, remarks: e.target.value })}
            />
          </div>

          {/* ---- Ownership ---- */}
          <div className="space-y-3 border-t border-slate-100 pt-4 dark:border-navy-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-navy-900 dark:text-slate-100">Ownership</h4>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={isPartnership ? "secondary" : "primary"}
                  onClick={() => setIsPartnership(false)}
                >
                  Apna (100%)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={isPartnership ? "primary" : "secondary"}
                  onClick={() => setIsPartnership(true)}
                >
                  Investor Partnership
                </Button>
              </div>
            </div>

            {isPartnership && (
              <>
                <div>
                  <Label htmlFor="share_method">Profit Share Ka Tareeqa</Label>
                  <Select
                    id="share_method"
                    value={shareMethod}
                    onChange={(e) => setShareMethod(e.target.value as ProfitShareMethod)}
                  >
                    <option value="By Investment">Investment ke hisab se</option>
                    <option value="Custom">Custom % (deal ke mutabiq)</option>
                  </Select>
                </div>

                <div className="overflow-x-auto rounded-lg border border-slate-100 dark:border-navy-800">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-navy-800/60 dark:text-slate-400">
                      <tr>
                        <th className="px-3 py-2 font-medium">Partner</th>
                        <th className="px-3 py-2 font-medium">Investment (Rs)</th>
                        <th className="px-3 py-2 font-medium">Investment %</th>
                        <th className="px-3 py-2 font-medium">Profit Share %</th>
                        <th className="px-3 py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                      {ownerRows.map((r, i) => {
                        const update = (patch: Partial<OwnerRow>) =>
                          setOwnerRows(ownerRows.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));
                        const takenElsewhere = new Set(ownerRows.filter((_, idx) => idx !== i).map((row) => row.owner));
                        return (
                          <tr key={i}>
                            <td className="px-3 py-2">
                              <Select value={r.owner} onChange={(e) => update({ owner: e.target.value })}>
                                <option value="">Select partner</option>
                                {!takenElsewhere.has(COMPANY) && <option value={COMPANY}>{COMPANY_NAME}</option>}
                                {partnerOptions
                                  ?.filter((po) => !takenElsewhere.has(String(po.id)))
                                  .map((po) => (
                                    <option key={po.id} value={po.id}>
                                      {po.name} ({po.partner_code})
                                    </option>
                                  ))}
                              </Select>
                            </td>
                            <td className="px-3 py-2">
                              <Input
                                type="number"
                                min="0"
                                value={r.investment}
                                onChange={(e) => update({ investment: e.target.value })}
                              />
                            </td>
                            <td className="px-3 py-2 text-slate-600 dark:text-slate-300">
                              {pct(investmentPercentOf(r))}
                            </td>
                            <td className="px-3 py-2">
                              {shareMethod === "Custom" ? (
                                <Input
                                  type="number"
                                  min="0"
                                  max="100"
                                  step="0.01"
                                  value={r.profit_percent}
                                  onChange={(e) => update({ profit_percent: e.target.value })}
                                />
                              ) : (
                                <span className="text-slate-600 dark:text-slate-300">
                                  {pct(investmentPercentOf(r))}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right">
                              {ownerRows.length > 2 && (
                                <button
                                  type="button"
                                  onClick={() => setOwnerRows(ownerRows.filter((_, idx) => idx !== i))}
                                  title="Remove"
                                  className="rounded-md p-1.5 text-slate-400 hover:bg-danger-50 hover:text-danger-500"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      <tr className="font-semibold text-navy-900 dark:text-slate-100">
                        <td className="px-3 py-2">Total</td>
                        <td className="px-3 py-2">{pkr(ownerInvestmentTotal)}</td>
                        <td className="px-3 py-2">{ownerInvestmentTotal > 0 ? "100%" : "0%"}</td>
                        <td className="px-3 py-2">
                          {shareMethod === "Custom" ? pct(ownerProfitTotal) : ownerInvestmentTotal > 0 ? "100%" : "0%"}
                        </td>
                        <td />
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setOwnerRows([...ownerRows, { owner: "", investment: "", profit_percent: "" }])}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Investor
                  </Button>
                  <span className={`text-xs font-medium ${ownershipProblem ? "text-danger-600" : "text-success-700"}`}>
                    {ownershipProblem ?? "Hisab barabar hai"}
                  </span>
                </div>
                {partnerOptions?.length === 0 && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Partners ki list khali hai — pehle Partners page pe investor add karein.
                  </p>
                )}
              </>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saveProperty.isPending || !!ownershipProblem}>
              {editingId ? "Save Changes" : "Add Property"}
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Payments Detail Modal ---- */}
      <Modal
        open={!!detailProperty}
        onClose={() => setDetailPropertyId(null)}
        title={detailProperty ? `Payments — ${detailProperty.property_ref_no}` : ""}
      >
        {detailProperty && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm text-slate-500 dark:text-slate-400">
                {detailProperty.area_location} · {detailProperty.status}
              </span>
              <Button size="sm" onClick={() => setPaymentModalOpen(true)}>
                <Wallet className="h-3.5 w-3.5" />
                {detailProperty.status === "Sold" ? "Record Receipt" : "Record Payment"}
              </Button>
            </div>

            {(() => {
              const isSold = detailProperty.status === "Sold";
              const total = Number((isSold ? detailProperty.sale_rate : detailProperty.purchase_rate) ?? 0);
              const direction: LandPropertyPaymentDirection = isSold ? "From Buyer" : "To Seller";
              const relevantPayments = detailProperty.payments
                .filter((pm) => pm.direction === direction)
                .slice()
                .sort((a, b) => a.payment_date.localeCompare(b.payment_date));
              // A bounced cheque stays listed but was never actually paid.
              const totalMoved = relevantPayments
                .filter((pm) => pm.cheque_status !== "Bounced")
                .reduce((s, pm) => s + Number(pm.amount), 0);
              const remaining = Math.round((total - totalMoved) * 100) / 100;
              const dueField = isSold ? "buyer_payment_due_date" : "seller_payment_due_date";
              const dueValue = (isSold ? detailProperty.buyer_payment_due_date : detailProperty.seller_payment_due_date) ?? "";
              const purchase = Number(detailProperty.purchase_rate ?? 0);
              const profit = total - purchase;

              return (
                <>
                  <div className="grid grid-cols-3 gap-3 text-sm">
                    <div>
                      <p className="flex items-center gap-1 text-xs text-slate-400">
                        {isSold ? "Sale Price" : "Purchase Rate"}
                        <button
                          type="button"
                          onClick={() => openEdit(detailProperty)}
                          title="Edit rate"
                          className="rounded p-0.5 hover:text-brand-600"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      </p>
                      <p className="font-medium text-navy-900 dark:text-slate-100">
                        PKR {total.toLocaleString()}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-400">{isSold ? "Received" : "Paid"}</p>
                      <p className="font-medium text-success-700">PKR {totalMoved.toLocaleString()}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-400">Remaining</p>
                      {remaining > 0 ? (
                        <p className="font-medium text-danger-600">PKR {remaining.toLocaleString()}</p>
                      ) : remaining === 0 ? (
                        <p className="font-medium text-success-700">
                          Fully {isSold ? "received" : "paid"}
                        </p>
                      ) : (
                        <p className="font-medium text-warning-700">
                          Excess PKR {Math.abs(remaining).toLocaleString()}
                        </p>
                      )}
                    </div>
                  </div>

                  {isSold && purchase > 0 && (
                    <p
                      className={`rounded-lg px-3 py-2 text-sm ${
                        profit >= 0 ? "bg-success-50 text-success-700" : "bg-danger-50 text-danger-700"
                      }`}
                    >
                      Bought for PKR {purchase.toLocaleString()}, sold for PKR {total.toLocaleString()} —{" "}
                      <strong>
                        {profit >= 0 ? "Profit" : "Loss"} PKR {Math.abs(profit).toLocaleString()}
                      </strong>
                    </p>
                  )}

                  <div>
                    <Label htmlFor="due_date">
                      Next {isSold ? "receivable" : "payable"} due date
                    </Label>
                    <Input
                      id="due_date"
                      type="date"
                      value={dueValue}
                      onChange={(e) =>
                        updateDueDate.mutate({ id: detailProperty.id, field: dueField, value: e.target.value })
                      }
                    />
                  </div>

                  {relevantPayments.length > 0 && (
                    <div>
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                        {isSold ? "Receipts" : "Payments"}
                      </p>
                      <div className="space-y-1.5">
                        {relevantPayments.map((pm) => (
                          <div
                            key={pm.id}
                            className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-sm dark:border-navy-800"
                          >
                            <span className="text-navy-900 dark:text-slate-100">
                              {pm.payment_date} · PKR {Number(pm.amount).toLocaleString()} · {pm.mode_of_payment}
                              {pm.cheque_status && (
                                <span
                                  className={`ml-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                    pm.cheque_status === "Cleared"
                                      ? "bg-success-50 text-success-700"
                                      : pm.cheque_status === "Bounced"
                                        ? "bg-danger-50 text-danger-700"
                                        : "bg-warning-50 text-warning-700"
                                  }`}
                                >
                                  {pm.cheque_status}
                                  {pm.cheque_clearing_date ? ` · ${pm.cheque_clearing_date}` : ""}
                                </span>
                              )}
                              {paymentDetailsSummary(pm.mode_of_payment, pm) && (
                                <span className="block text-xs text-slate-400">
                                  {paymentDetailsSummary(pm.mode_of_payment, pm)}
                                </span>
                              )}
                              {pm.cheque_status === "Pending" && (
                                <span className="mt-1 flex gap-1.5">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => updateLandChequeStatus.mutate({ id: pm.id, status: "Cleared" })}
                                  >
                                    Mark Cleared
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="danger"
                                    onClick={async () => {
                                      const ok = await confirm(
                                        `Mark cheque ${pm.cheque_no ?? ""} as bounced? It will no longer count as paid.`,
                                        { danger: true, confirmLabel: "Mark Bounced" },
                                      );
                                      if (ok) updateLandChequeStatus.mutate({ id: pm.id, status: "Bounced" });
                                    }}
                                  >
                                    Mark Bounced
                                  </Button>
                                </span>
                              )}
                              {pm.cheque_status === "Bounced" && (
                                <button
                                  type="button"
                                  onClick={() => updateLandChequeStatus.mutate({ id: pm.id, status: "Cleared" })}
                                  className="mt-1 block text-[11px] font-medium text-slate-500 hover:underline"
                                >
                                  Re-presented and cleared? Mark Cleared
                                </button>
                              )}
                            </span>
                            <button
                              onClick={async () => {
                                const ok = await confirm("Delete this entry?", {
                                  danger: true,
                                  confirmLabel: "Delete",
                                });
                                if (ok) deletePayment.mutate(pm.id);
                              }}
                              className="rounded-md p-1 text-slate-400 hover:bg-danger-50 hover:text-danger-500"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        )}
      </Modal>

      {/* ---- Sale & Profit Distribution Modal ---- */}
      <Modal
        open={!!sellProperty}
        onClose={() => setSellProperty(null)}
        title="Sale & Profit Distribution"
        description={
          sellProperty
            ? `${sellProperty.plot_file_no ? `Plot ${sellProperty.plot_file_no}, ` : ""}${sellProperty.area_location} · ${
                sellProperty.partners.length ? "Investor Partnership" : "Apna (100%)"
              }`
            : ""
        }
        className="max-w-3xl"
      >
        {sellProperty &&
          (() => {
            const totalCost = Number(sellProperty.purchase_rate ?? 0) + Number(sellProperty.purchase_expenses ?? 0);
            const salePrice = Number(sellForm.price) || 0;
            const d = profitDistribution(ownersOf(sellProperty), totalCost, salePrice, Number(sellForm.expenses) || 0);
            const isPartnershipSale = sellProperty.partners.length > 0;
            const custom = sellProperty.profit_share_method === "Custom";
            return (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  confirmSale.mutate();
                }}
                className="space-y-4"
              >
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label htmlFor="sell_price">Actual Sale Price</Label>
                    <Input
                      id="sell_price"
                      type="number"
                      min="1"
                      step="0.01"
                      required
                      autoFocus
                      value={sellForm.price}
                      onChange={(e) => setSellForm({ ...sellForm, price: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label htmlFor="sell_expenses">Sale Expenses (commission, transfer etc.)</Label>
                    <Input
                      id="sell_expenses"
                      type="number"
                      min="0"
                      value={sellForm.expenses}
                      onChange={(e) => setSellForm({ ...sellForm, expenses: e.target.value })}
                      placeholder="0"
                    />
                  </div>
                  <div>
                    <Label htmlFor="sell_buyer">Buyer Name</Label>
                    <Input
                      id="sell_buyer"
                      value={sellForm.buyer}
                      onChange={(e) => setSellForm({ ...sellForm, buyer: e.target.value })}
                      placeholder="Buyer"
                    />
                  </div>
                  <div>
                    <Label htmlFor="sell_date">Sale Date</Label>
                    <Input
                      id="sell_date"
                      type="date"
                      value={sellForm.date}
                      onChange={(e) => setSellForm({ ...sellForm, date: e.target.value })}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3 rounded-lg border border-slate-100 p-4 dark:border-navy-800">
                  <div>
                    <p className="text-xs text-slate-400">Total Cost</p>
                    <p className="text-lg font-semibold text-navy-900 dark:text-slate-100">{pkr(totalCost)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-400">Net Sale (price − expenses)</p>
                    <p className="text-lg font-semibold text-navy-900 dark:text-slate-100">{pkr(d.netSale)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-400">Net {d.profit >= 0 ? "Profit" : "Loss"}</p>
                    <p
                      className={`text-lg font-semibold ${d.profit >= 0 ? "text-success-700" : "text-danger-600"}`}
                    >
                      {pkr(Math.abs(d.profit))}
                    </p>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-lg border border-slate-100 dark:border-navy-800">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-navy-800/60 dark:text-slate-400">
                      <tr>
                        <th className="px-3 py-2 font-medium">Partner</th>
                        <th className="px-3 py-2 font-medium">Investment</th>
                        <th className="px-3 py-2 font-medium">Share %</th>
                        <th className="px-3 py-2 font-medium">Profit / Loss</th>
                        <th className="px-3 py-2 font-medium">Total Payout</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                      {d.rows.map((r) => (
                        <tr key={r.name} className="text-navy-900 dark:text-slate-100">
                          <td className="px-3 py-2 font-medium">{r.name}</td>
                          <td className="px-3 py-2">{pkr(r.investment)}</td>
                          <td className="px-3 py-2">{pct(r.sharePercent)}</td>
                          <td className={`px-3 py-2 ${r.profitAmount < 0 ? "text-danger-600" : ""}`}>
                            {r.profitAmount < 0 ? "−" : ""}
                            {pkr(Math.abs(r.profitAmount))}
                          </td>
                          <td className="px-3 py-2">{pkr(r.payout)}</td>
                        </tr>
                      ))}
                      <tr className="font-semibold text-navy-900 dark:text-slate-100">
                        <td className="px-3 py-2">Total</td>
                        <td className="px-3 py-2">{pkr(d.totalInvestment)}</td>
                        <td className="px-3 py-2">100%</td>
                        <td className={`px-3 py-2 ${d.profit < 0 ? "text-danger-600" : ""}`}>
                          {d.profit < 0 ? "−" : ""}
                          {pkr(Math.abs(d.profit))}
                        </td>
                        <td className="px-3 py-2">{pkr(d.rows.reduce((s, r) => s + r.payout, 0))}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {isPartnershipSale && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {custom
                      ? `Profit par deal wala share lagta hai (${d.rows.map((r) => pct(r.profit_percent)).join(" / ")}). Loss ho to investment ke hisab se (${d.rows
                          .map((r) => pct(r.investmentPercent))
                          .join(" / ")}).`
                      : `Profit aur loss dono investment ke hisab se (${d.rows
                          .map((r) => pct(r.investmentPercent))
                          .join(" / ")}).`}
                  </p>
                )}

                <div className="flex justify-end gap-2 pt-2">
                  <Button type="button" variant="secondary" onClick={() => setSellProperty(null)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={confirmSale.isPending || !(salePrice > 0)}>
                    {sellProperty.status === "Sold" ? "Save Sale" : "Confirm Sale"}
                  </Button>
                </div>
              </form>
            );
          })()}
      </Modal>

      {/* ---- Record Payment Modal ---- */}
      <Modal
        open={paymentModalOpen}
        onClose={() => {
          setPaymentModalOpen(false);
          setPaymentError(null);
        }}
        title={detailProperty?.status === "Sold" ? "Record Receipt from Buyer" : "Record Payment to Seller"}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            recordPayment.mutate();
          }}
          className="space-y-4"
        >
          {paymentError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">{paymentError}</p>
          )}
          <div>
            <Label htmlFor="payment_amount">Amount (PKR)</Label>
            <Input
              id="payment_amount"
              type="number"
              required
              value={paymentForm.amount}
              onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="payment_date">Date</Label>
              <Input
                id="payment_date"
                type="date"
                required
                value={paymentForm.payment_date || todayIso()}
                onChange={(e) => setPaymentForm({ ...paymentForm, payment_date: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="payment_mode">Mode of Payment</Label>
              <Select
                id="payment_mode"
                value={paymentForm.mode_of_payment}
                onChange={(e) =>
                  setPaymentForm({ ...paymentForm, mode_of_payment: e.target.value as PaymentMode })
                }
              >
                {paymentModes.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <PaymentDetailsFields
            idPrefix="lp"
            mode={paymentForm.mode_of_payment}
            value={paymentForm}
            onChange={(patch) => setPaymentForm({ ...paymentForm, ...patch })}
          />
          {paymentForm.mode_of_payment === "Cheque" && (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="lp_cheque_date">Cheque Date</Label>
                <Input
                  id="lp_cheque_date"
                  type="date"
                  value={paymentForm.cheque_date}
                  onChange={(e) => setPaymentForm({ ...paymentForm, cheque_date: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor="lp_cash_date">Cash Date (reminder)</Label>
                <Input
                  id="lp_cash_date"
                  type="date"
                  required
                  value={paymentForm.cheque_clearing_date}
                  onChange={(e) => setPaymentForm({ ...paymentForm, cheque_clearing_date: e.target.value })}
                />
              </div>
            </div>
          )}
          <div>
            <Label htmlFor="payment_narration">Narration (optional)</Label>
            <Input
              id="payment_narration"
              value={paymentForm.narration}
              onChange={(e) => setPaymentForm({ ...paymentForm, narration: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setPaymentModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={recordPayment.isPending}>
              Record
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
