import * as React from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  History,
  PackagePlus,
  Plus,
  Printer,
  QrCode,
  ScanLine,
  Trash2,
} from "lucide-react";
import { api } from "../lib/api";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Input, Label, Select } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import {
  PaymentModeSection,
  emptyPaymentMode,
  paymentModePayload,
} from "../components/payments/PaymentDetailsFields";
import { QrImage, printQrLabel } from "../components/ui/QrImage";
import { QrScannerModal } from "../components/ui/QrScannerModal";
import { Badge, PurchaseOrderStatusBadge, MaterialIssueStatusBadge } from "../components/ui/Badge";
import { TableRowsSkeleton } from "../components/ui/Skeleton";
import { toast } from "../lib/toast";
import { confirm } from "../lib/confirm";
import type {
  Account,
  GRN,
  Material,
  MaterialIssue,
  MaterialIssueReason,
  MaterialTransfer,
  OpeningStock,
  PettyCashExpense,
  Project,
  ProjectStock,
  PurchaseOrder,
  StockBalance,
  Vendor,
  VendorPayment,
  Warehouse,
} from "../types";

type InventoryTab =
  | "vendors"
  | "warehouses"
  | "materials"
  | "purchase-orders"
  | "grn"
  | "vendor-payments"
  | "issues"
  | "stock";

const todayIso = () => new Date().toISOString().slice(0, 10);
// Today on the user's own clock (todayIso is UTC, a day behind before 5 am in Pakistan).
const localTodayIso = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

const errorMessage = (err: unknown, fallback: string) => {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  if (Array.isArray(detail)) return detail.map((d: { msg?: string }) => d.msg).join(", ");
  return typeof detail === "string" ? detail : fallback;
};

interface QtyRateLine {
  material_id: string;
  quantity: string;
  rate: string;
}

const emptyLine = (): QtyRateLine => ({ material_id: "", quantity: "", rate: "" });

type GrnPaymentChoice = GRN["payment_status"];

function GrnPaymentBadge({ g }: { g: GRN }) {
  const tone =
    g.payment_status === "Paid"
      ? "bg-success-50 text-success-700"
      : g.payment_status === "Partially Paid"
        ? "bg-warning-50 text-warning-700"
        : "bg-danger-50 text-danger-700";
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${tone}`}>{g.payment_status}</span>
  );
}

export default function MaterialInventoryPage() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [tab, setTab] = React.useState<InventoryTab>(
    (searchParams.get("tab") as InventoryTab | null) || "vendors"
  );
  const [vendorSearch, setVendorSearch] = React.useState("");
  const [materialSearch, setMaterialSearch] = React.useState("");
  const matches = (q: string, ...fields: (string | null | undefined)[]) => {
    const needle = q.trim().toLowerCase();
    return !needle || fields.some((f) => f?.toLowerCase().includes(needle));
  };
  // A material's QR code deep-links here — jump straight to its stock and
  // pre-filter to just that material instead of landing on a blank tab.
  const [qrMaterial, setQrMaterial] = React.useState<Material | null>(null);
  const [stockMaterialFilter, setStockMaterialFilter] = React.useState(
    searchParams.get("material") || ""
  );

  const { data: projects } = useQuery({
    queryKey: ["projects"],
    queryFn: async () => (await api.get<Project[]>("/projects/")).data,
  });
  const { data: accounts } = useQuery({
    queryKey: ["accounts"],
    queryFn: async () => (await api.get<Account[]>("/accounts/")).data,
  });
  const { data: vendors } = useQuery({
    queryKey: ["vendors"],
    queryFn: async () => (await api.get<Vendor[]>("/inventory/vendors")).data,
  });
  const { data: warehouses } = useQuery({
    queryKey: ["warehouses"],
    queryFn: async () => (await api.get<Warehouse[]>("/inventory/warehouses")).data,
  });
  const { data: materials } = useQuery({
    queryKey: ["materials"],
    queryFn: async () => (await api.get<Material[]>("/inventory/materials")).data,
  });

  const paymentAccounts = accounts?.filter((a) => !a.is_control) ?? [];

  // ---- Vendors ----
  const [vendorModalOpen, setVendorModalOpen] = React.useState(false);
  const [vendorForm, setVendorForm] = React.useState({
    name: "",
    ntn_cnic: "",
    phone: "",
    address: "",
  });

  const createVendor = useMutation({
    mutationFn: async () =>
      (
        await api.post<Vendor>("/inventory/vendors", {
          name: vendorForm.name,
          ntn_cnic: vendorForm.ntn_cnic || null,
          phone: vendorForm.phone || null,
          address: vendorForm.address || null,
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["vendors"] });
      setVendorModalOpen(false);
      setVendorForm({ name: "", ntn_cnic: "", phone: "", address: "" });
    },
  });

  const deleteVendor = useMutation({
    mutationFn: async (id: number) => api.delete(`/inventory/vendors/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["vendors"] }),
    onError: (err: unknown) => toast.error(errorMessage(err, "Failed to delete vendor.")),
  });

  // ---- Warehouses ----
  const [warehouseModalOpen, setWarehouseModalOpen] = React.useState(false);
  const [warehouseForm, setWarehouseForm] = React.useState({ name: "", location: "" });

  const createWarehouse = useMutation({
    mutationFn: async () =>
      (
        await api.post<Warehouse>("/inventory/warehouses", {
          name: warehouseForm.name,
          location: warehouseForm.location || null,
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["warehouses"] });
      setWarehouseModalOpen(false);
      setWarehouseForm({ name: "", location: "" });
    },
  });

  const deleteWarehouse = useMutation({
    mutationFn: async (id: number) => api.delete(`/inventory/warehouses/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["warehouses"] }),
    onError: (err: unknown) => toast.error(errorMessage(err, "Failed to delete warehouse.")),
  });


  // ---- Materials ----
  const [materialModalOpen, setMaterialModalOpen] = React.useState(false);
  const [materialForm, setMaterialForm] = React.useState({ name: "", unit_of_measure: "", category: "" });

  const createMaterial = useMutation({
    mutationFn: async () =>
      (
        await api.post<Material>("/inventory/materials", {
          name: materialForm.name,
          unit_of_measure: materialForm.unit_of_measure,
          category: materialForm.category || null,
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["materials"] });
      setMaterialModalOpen(false);
      setMaterialForm({ name: "", unit_of_measure: "", category: "" });
    },
    onError: (err: unknown) => toast.error(errorMessage(err, "Failed to add material")),
  });
  // Same name already on record (ignoring case/extra spaces) — warn while typing.
  const duplicateMaterial = React.useMemo(() => {
    const key = materialForm.name.split(/\s+/).filter(Boolean).join(" ").toLowerCase();
    if (!key) return undefined;
    return materials?.find((m) => m.name.split(/\s+/).filter(Boolean).join(" ").toLowerCase() === key);
  }, [materialForm.name, materials]);

  const deleteMaterial = useMutation({
    mutationFn: async (id: number) => api.delete(`/inventory/materials/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["materials"] }),
    onError: (err: unknown) => toast.error(errorMessage(err, "Failed to delete material.")),
  });

  const [historyMaterial, setHistoryMaterial] = React.useState<Material | null>(null);

  // ---- Purchase Orders ----
  const [poModalOpen, setPoModalOpen] = React.useState(false);
  const [poForm, setPoForm] = React.useState({ vendor_id: "", project_id: "", narration: "" });
  const [poLines, setPoLines] = React.useState<QtyRateLine[]>([emptyLine()]);
  const [poError, setPoError] = React.useState<string | null>(null);

  const { data: purchaseOrders, isLoading: poLoading } = useQuery({
    queryKey: ["purchase-orders"],
    queryFn: async () => (await api.get<PurchaseOrder[]>("/inventory/purchase-orders")).data,
  });
  const receivablePos = purchaseOrders?.filter((po) => po.status === "Draft" || po.status === "Approved") ?? [];

  const poTotal = poLines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.rate) || 0), 0);

  const resetPoForm = () => {
    setPoForm({ vendor_id: "", project_id: "", narration: "" });
    setPoLines([emptyLine()]);
    setPoError(null);
  };

  const createPo = useMutation({
    mutationFn: async () =>
      (
        await api.post<PurchaseOrder>("/inventory/purchase-orders", {
          po_date: todayIso(),
          vendor_id: Number(poForm.vendor_id),
          project_id: poForm.project_id ? Number(poForm.project_id) : null,
          narration: poForm.narration || null,
          lines: poLines
            .filter((l) => l.material_id)
            .map((l) => ({
              material_id: Number(l.material_id),
              quantity: Number(l.quantity) || 0,
              rate: Number(l.rate) || 0,
            })),
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["purchase-orders"] });
      setPoModalOpen(false);
      resetPoForm();
    },
    onError: (err: unknown) => setPoError(errorMessage(err, "Failed to save purchase order")),
  });

  const deletePo = useMutation({
    mutationFn: async (id: number) => api.delete(`/inventory/purchase-orders/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["purchase-orders"] }),
    onError: (err: unknown) => toast.error(errorMessage(err, "Failed to delete purchase order.")),
  });

  // ---- GRN ----
  const [grnModalOpen, setGrnModalOpen] = React.useState(false);
  const emptyGrnForm = () => ({
    vendor_id: "",
    warehouse_id: "",
    project_id: "",
    payment_account_id: "",
    grn_date: localTodayIso(),
    received_by: "",
    narration: "",
    po_id: "",
    // Paid in full now, partly (amount_paid), or on credit; the rest is owed to the vendor.
    payment_status: "Paid" as GrnPaymentChoice,
    amount_paid: "",
    payment_due_date: "",
    ...emptyPaymentMode(),
  });
  const [grnForm, setGrnForm] = React.useState(emptyGrnForm);
  const [grnLines, setGrnLines] = React.useState<QtyRateLine[]>([emptyLine()]);
  const [grnError, setGrnError] = React.useState<string | null>(null);

  const { data: grns, isLoading: grnLoading } = useQuery({
    queryKey: ["grns"],
    queryFn: async () => (await api.get<GRN[]>("/inventory/grn")).data,
  });

  // Material bought from a petty cash float goes into stock without a GRN, so
  // it's listed alongside the GRNs (and in purchase history) to not go missing.
  const { data: pettyCashExpenses } = useQuery({
    queryKey: ["petty-cash-expenses"],
    queryFn: async () => (await api.get<PettyCashExpense[]>("/petty-cash/expenses")).data,
    enabled: tab === "grn" || historyMaterial !== null,
  });
  const pettyCashPurchases = (pettyCashExpenses ?? [])
    .filter((e) => e.material_id !== null)
    .sort((a, b) => (a.expense_date < b.expense_date ? 1 : a.expense_date > b.expense_date ? -1 : b.id - a.id));

  const grnTotal = grnLines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.rate) || 0), 0);

  const resetGrnForm = () => {
    setGrnForm(emptyGrnForm());
    setGrnLines([emptyLine()]);
    setGrnError(null);
  };

  const applyPoToGrn = (poId: string) => {
    const po = purchaseOrders?.find((p) => p.id === Number(poId));
    if (!po) {
      setGrnForm((f) => ({ ...f, po_id: "" }));
      return;
    }
    setGrnForm((f) => ({
      ...f,
      po_id: poId,
      vendor_id: String(po.vendor_id),
      project_id: po.project_id ? String(po.project_id) : "",
      narration: `Against ${po.po_no}`,
    }));
    setGrnLines(
      po.lines.map((l) => ({
        material_id: String(l.material_id),
        quantity: String(l.quantity),
        rate: String(l.rate),
      })),
    );
  };

  const openReceivePo = (po: PurchaseOrder) => {
    applyPoToGrn(String(po.id));
    setGrnError(null);
    setGrnModalOpen(true);
  };

  const createGrn = useMutation({
    mutationFn: async () =>
      (
        await api.post<GRN>("/inventory/grn", {
          grn_date: grnForm.grn_date || localTodayIso(),
          vendor_id: Number(grnForm.vendor_id),
          warehouse_id: grnForm.warehouse_id ? Number(grnForm.warehouse_id) : null,
          project_id: grnForm.project_id ? Number(grnForm.project_id) : null,
          po_id: grnForm.po_id ? Number(grnForm.po_id) : null,
          payment_account_id:
            grnForm.payment_status !== "Unpaid" && grnForm.payment_account_id
              ? Number(grnForm.payment_account_id)
              : null,
          amount_paid:
            grnForm.payment_status === "Paid"
              ? null
              : grnForm.payment_status === "Unpaid"
                ? 0
                : Number(grnForm.amount_paid) || 0,
          payment_due_date: grnForm.payment_status !== "Paid" ? grnForm.payment_due_date || null : null,
          received_by: grnForm.received_by.trim() || null,
          narration: grnForm.narration || null,
          ...paymentModePayload(grnForm),
          lines: grnLines
            .filter((l) => l.material_id)
            .map((l) => ({
              material_id: Number(l.material_id),
              quantity: Number(l.quantity) || 0,
              rate: Number(l.rate) || 0,
            })),
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["grns"] });
      queryClient.invalidateQueries({ queryKey: ["purchase-orders"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["stock"] });
      queryClient.invalidateQueries({ queryKey: ["stock-by-project"] });
      setGrnModalOpen(false);
      resetGrnForm();
    },
    onError: (err: unknown) => setGrnError(errorMessage(err, "Failed to save GRN")),
  });

  // ---- Paying the vendor later for a GRN bought on credit ----
  const [payGrn, setPayGrn] = React.useState<GRN | null>(null);
  const [payForm, setPayForm] = React.useState({
    payment_date: todayIso(),
    amount: "",
    payment_account_id: "",
    narration: "",
    ...emptyPaymentMode(),
  });
  const openPayGrn = (g: GRN) => {
    setPayForm({
      payment_date: todayIso(),
      amount: String(g.balance),
      payment_account_id: "",
      narration: "",
      ...emptyPaymentMode(),
    });
    setPayGrn(g);
  };
  const invalidateGrnMoney = () => {
    queryClient.invalidateQueries({ queryKey: ["grns"] });
    queryClient.invalidateQueries({ queryKey: ["accounts"] });
  };
  const payGrnMutation = useMutation({
    mutationFn: async () =>
      (
        await api.post<GRN>(`/inventory/grn/${payGrn!.id}/payments`, {
          payment_date: payForm.payment_date,
          amount: Number(payForm.amount),
          payment_account_id: Number(payForm.payment_account_id),
          narration: payForm.narration || null,
          ...paymentModePayload(payForm),
        })
      ).data,
    onSuccess: (g) => {
      invalidateGrnMoney();
      toast.success(g.balance > 0 ? `Paid. PKR ${g.balance.toLocaleString()} still owed.` : "Paid in full.");
      setPayGrn(null);
    },
    onError: (err: unknown) => toast.error(errorMessage(err, "Failed to record payment.")),
  });
  const deleteGrnPayment = useMutation({
    mutationFn: async (id: number) => api.delete(`/inventory/grn-payments/${id}`),
    onSuccess: () => {
      invalidateGrnMoney();
      queryClient.invalidateQueries({ queryKey: ["vendor-payments"] });
    },
    onError: (err: unknown) => toast.error(errorMessage(err, "Failed to delete payment.")),
  });

  // What's still owed to each vendor across their GRNs.
  const vendorPayable = (vendorId: number) =>
    (grns ?? []).filter((g) => g.vendor_id === vendorId).reduce((s, g) => s + Number(g.balance), 0);

  // ---- Vendor Payments tab: pay a vendor a lump sum, settled oldest GRN first ----
  const [vpVendorId, setVpVendorId] = React.useState("");
  const emptyVpForm = () => ({
    payment_date: todayIso(),
    amount: "",
    payment_account_id: "",
    narration: "",
    ...emptyPaymentMode(),
  });
  const [vpForm, setVpForm] = React.useState(emptyVpForm);
  const vpUnpaidGrns = (grns ?? [])
    .filter((g) => g.vendor_id === Number(vpVendorId) && g.balance > 0)
    .sort((a, b) => a.grn_date.localeCompare(b.grn_date) || a.id - b.id);
  const vpOwed = vpUnpaidGrns.reduce((s, g) => s + Number(g.balance), 0);

  const { data: vendorPayments } = useQuery({
    queryKey: ["vendor-payments", vpVendorId],
    queryFn: async () =>
      (
        await api.get<VendorPayment[]>("/inventory/vendor-payments", {
          params: { vendor_id: vpVendorId || undefined },
        })
      ).data,
    enabled: tab === "vendor-payments",
  });

  const payVendor = useMutation({
    mutationFn: async () =>
      (
        await api.post<VendorPayment[]>(`/inventory/vendors/${vpVendorId}/payments`, {
          payment_date: vpForm.payment_date,
          amount: Number(vpForm.amount),
          payment_account_id: Number(vpForm.payment_account_id),
          narration: vpForm.narration || null,
          ...paymentModePayload(vpForm),
        })
      ).data,
    onSuccess: (made) => {
      invalidateGrnMoney();
      queryClient.invalidateQueries({ queryKey: ["vendor-payments"] });
      toast.success(`Payment saved against ${made.map((p) => p.grn_no).join(", ")}.`);
      setVpForm(emptyVpForm());
    },
    onError: (err: unknown) => toast.error(errorMessage(err, "Failed to record payment.")),
  });

  const deleteGrn = useMutation({
    mutationFn: async (id: number) => api.delete(`/inventory/grn/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["grns"] });
      queryClient.invalidateQueries({ queryKey: ["purchase-orders"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["stock"] });
      queryClient.invalidateQueries({ queryKey: ["stock-by-project"] });
    },
    onError: (err: unknown) => toast.error(errorMessage(err, "Failed to delete GRN.")),
  });

  // ---- Material Issues ----
  const [issueModalOpen, setIssueModalOpen] = React.useState(false);
  const [issueForm, setIssueForm] = React.useState({
    project_id: "",
    warehouse_id: "",
    // true = issuing from the project's own site stock rather than a warehouse.
    from_site: false,
    reason: "Site Consumption" as MaterialIssueReason,
    issued_to: "",
    narration: "",
  });
  const [issueLines, setIssueLines] = React.useState<{ material_id: string; quantity: string }[]>([
    { material_id: "", quantity: "" },
  ]);
  const [issueError, setIssueError] = React.useState<string | null>(null);

  const { data: issues, isLoading: issuesLoading } = useQuery({
    queryKey: ["material-issues"],
    queryFn: async () => (await api.get<MaterialIssue[]>("/inventory/issues")).data,
    enabled: tab === "issues",
  });

  // What's on hand at the chosen "From" location, so each line can show how
  // much of its material is in stock before it's issued.
  const issueFromWarehouseId = issueForm.from_site ? "" : issueForm.warehouse_id;
  const issueFromProjectId = issueForm.from_site ? issueForm.project_id : "";
  const { data: issueFromWarehouseStock } = useQuery({
    queryKey: ["stock", "issue-from", issueFromWarehouseId],
    queryFn: async () =>
      (await api.get<StockBalance[]>("/inventory/stock", { params: { warehouse_id: issueFromWarehouseId } })).data,
    enabled: issueModalOpen && !!issueFromWarehouseId,
  });
  const { data: issueFromProjectStock } = useQuery({
    queryKey: ["stock-by-project", "issue-from", issueFromProjectId],
    queryFn: async () =>
      (await api.get<ProjectStock[]>("/inventory/stock/by-project", { params: { project_id: issueFromProjectId } }))
        .data,
    enabled: issueModalOpen && !!issueFromProjectId,
  });
  const issueFromSelected = !!issueFromWarehouseId || !!issueFromProjectId;
  const issueFromStockLoaded = issueFromWarehouseId ? !!issueFromWarehouseStock : !!issueFromProjectStock;
  const issueAvailableQty = (materialId: string): number => {
    const rows: { material_id: number; balance_qty: number }[] =
      (issueFromWarehouseId ? issueFromWarehouseStock : issueFromProjectStock) ?? [];
    return rows
      .filter((r) => r.material_id === Number(materialId))
      .reduce((s, r) => s + Number(r.balance_qty), 0);
  };

  const resetIssueForm = () => {
    setIssueForm({
      project_id: "",
      warehouse_id: "",
      from_site: false,
      reason: "Site Consumption",
      issued_to: "",
      narration: "",
    });
    setIssueLines([{ material_id: "", quantity: "" }]);
    setIssueError(null);
  };

  const createIssue = useMutation({
    mutationFn: async () =>
      (
        await api.post<MaterialIssue>("/inventory/issues", {
          issue_date: todayIso(),
          project_id: Number(issueForm.project_id),
          warehouse_id: issueForm.from_site ? null : Number(issueForm.warehouse_id),
          reason: issueForm.reason,
          issued_to: issueForm.issued_to || null,
          narration: issueForm.narration || null,
          lines: issueLines
            .filter((l) => l.material_id)
            .map((l) => ({
              material_id: Number(l.material_id),
              quantity: Number(l.quantity) || 0,
            })),
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["material-issues"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["stock"] });
      queryClient.invalidateQueries({ queryKey: ["stock-by-project"] });
      setIssueModalOpen(false);
      resetIssueForm();
    },
    onError: (err: unknown) => setIssueError(errorMessage(err, "Failed to save material issue")),
  });

  const deleteIssue = useMutation({
    mutationFn: async (id: number) => api.delete(`/inventory/issues/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["material-issues"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["stock"] });
      queryClient.invalidateQueries({ queryKey: ["stock-by-project"] });
    },
    onError: (err: unknown) => toast.error(errorMessage(err, "Failed to delete material issue.")),
  });

  const [resolveIssue, setResolveIssue] = React.useState<MaterialIssue | null>(null);
  const [resolutionNote, setResolutionNote] = React.useState("");
  const [resolveRestock, setResolveRestock] = React.useState(false);
  const [resolveError, setResolveError] = React.useState<string | null>(null);

  const resolveMutation = useMutation({
    mutationFn: async () =>
      (
        await api.put<MaterialIssue>(`/inventory/issues/${resolveIssue!.id}/resolve`, {
          resolution_note: resolutionNote || null,
          restock: resolveRestock,
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["material-issues"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["stock"] });
      queryClient.invalidateQueries({ queryKey: ["stock-by-project"] });
      setResolveIssue(null);
      setResolutionNote("");
      setResolveRestock(false);
      setResolveError(null);
    },
    onError: (err: unknown) => setResolveError(errorMessage(err, "Failed to resolve issue")),
  });

  const [receiveIssue, setReceiveIssue] = React.useState<MaterialIssue | null>(null);
  const [receivedByInput, setReceivedByInput] = React.useState("");
  const [receiveError, setReceiveError] = React.useState<string | null>(null);

  const receiveMutation = useMutation({
    mutationFn: async () =>
      (
        await api.put<MaterialIssue>(`/inventory/issues/${receiveIssue!.id}/receive`, {
          received_by: receivedByInput,
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["material-issues"] });
      setReceiveIssue(null);
      setReceivedByInput("");
      setReceiveError(null);
    },
    onError: (err: unknown) => setReceiveError(errorMessage(err, "Failed to confirm receipt")),
  });

  // ---- Stock ---- one combined filter: "" (all), "w:<id>" (a warehouse) or "p:<id>" (a project)
  const [stockFilter, setStockFilter] = React.useState("");
  const stockFilterWarehouseId = stockFilter.startsWith("w:") ? stockFilter.slice(2) : "";
  const stockFilterProjectId = stockFilter.startsWith("p:") ? stockFilter.slice(2) : "";
  const showWarehouseStock = stockFilter === "" || stockFilter.startsWith("w:");
  const showProjectStock = stockFilter === "" || stockFilter.startsWith("p:");

  const { data: stock, isLoading: stockLoading } = useQuery({
    queryKey: ["stock", stockFilterWarehouseId, stockMaterialFilter],
    queryFn: async () =>
      (
        await api.get<StockBalance[]>("/inventory/stock", {
          params: {
            warehouse_id: stockFilterWarehouseId || undefined,
            material_id: stockMaterialFilter || undefined,
          },
        })
      ).data,
    enabled: tab === "stock" && showWarehouseStock,
  });

  const { data: projectStock, isLoading: projectStockLoading } = useQuery({
    queryKey: ["stock-by-project", stockFilterProjectId, stockMaterialFilter],
    queryFn: async () =>
      (
        await api.get<ProjectStock[]>("/inventory/stock/by-project", {
          params: {
            project_id: stockFilterProjectId || undefined,
            material_id: stockMaterialFilter || undefined,
          },
        })
      ).data,
    enabled: tab === "stock" && showProjectStock,
  });

  const stockIsLoading = (showWarehouseStock && stockLoading) || (showProjectStock && projectStockLoading);
  const combinedStockRows = [
    ...(showWarehouseStock ? stock ?? [] : []).map((s) => ({
      key: `w-${s.material_id}-${s.warehouse_id}`,
      material_name: s.material_name,
      unit_of_measure: s.unit_of_measure,
      location: s.warehouse_name ?? "—",
      balance_qty: s.balance_qty,
      balance_value: s.balance_value,
    })),
    ...(showProjectStock ? projectStock ?? [] : []).map((s) => ({
      key: `p-${s.material_id}-${s.project_id}`,
      material_name: s.material_name,
      unit_of_measure: s.unit_of_measure,
      location: `${s.project_name ?? "—"} (Project)`,
      balance_qty: s.balance_qty,
      balance_value: s.balance_value,
    })),
  ].sort((a, b) => a.material_name.localeCompare(b.material_name));

  // ---- Opening Stock (seed a warehouse/project with material already on hand) ----
  const [openingWarehouse, setOpeningWarehouse] = React.useState<Warehouse | null>(null);
  const [openingForm, setOpeningForm] = React.useState({
    material_id: "",
    quantity: "",
    rate: "",
    narration: "",
  });
  const [openingError, setOpeningError] = React.useState<string | null>(null);

  const resetOpeningForm = () => {
    setOpeningForm({ material_id: "", quantity: "", rate: "", narration: "" });
    setOpeningError(null);
  };

  // Quantity isn't a free guess — it's pulled from what the system already
  // knows is sitting in this warehouse for the chosen material, so opening
  // stock reflects the recorded balance rather than the admin's own figure.
  const { data: openingMaterialStock } = useQuery({
    queryKey: ["stock", "opening-current", openingWarehouse?.id, openingForm.material_id],
    queryFn: async () =>
      (
        await api.get<StockBalance[]>("/inventory/stock", {
          params: { warehouse_id: openingWarehouse?.id, material_id: openingForm.material_id },
        })
      ).data,
    enabled: !!openingWarehouse && !!openingForm.material_id,
  });
  const openingCurrentBalance = openingMaterialStock?.[0]?.balance_qty ?? 0;

  React.useEffect(() => {
    if (!openingWarehouse || !openingForm.material_id || openingMaterialStock === undefined) return;
    setOpeningForm((f) => (f.material_id === openingForm.material_id ? { ...f, quantity: String(openingCurrentBalance) } : f));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openingMaterialStock, openingWarehouse, openingForm.material_id]);

  const createOpeningStock = useMutation({
    mutationFn: async () =>
      (
        await api.post<OpeningStock>("/inventory/opening-stock", {
          opening_date: todayIso(),
          material_id: Number(openingForm.material_id),
          quantity: Number(openingForm.quantity) || 0,
          rate: Number(openingForm.rate) || 0,
          warehouse_id: openingWarehouse?.id,
          narration: openingForm.narration || null,
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["stock"] });
      queryClient.invalidateQueries({ queryKey: ["stock-by-project"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      setOpeningWarehouse(null);
      resetOpeningForm();
    },
    onError: (err: unknown) => setOpeningError(errorMessage(err, "Failed to add opening stock")),
  });

  // ---- Material Transfer (shift stock between two warehouses/projects) ----
  // Gated behind a QR scan — the material field is never hand-picked, it's
  // whatever the scanned QR resolves to, so a shift can't be logged against
  // the wrong physical item.
  const [qrScannerOpen, setQrScannerOpen] = React.useState(false);
  const [transferModalOpen, setTransferModalOpen] = React.useState(false);
  const [transferForm, setTransferForm] = React.useState({
    material_id: "",
    quantity: "",
    from: "",
    to: "",
    narration: "",
  });
  const [transferError, setTransferError] = React.useState<string | null>(null);

  const parseMaterialIdFromQr = (text: string): number | null => {
    try {
      const url = new URL(text);
      const id = url.searchParams.get("material");
      return id ? Number(id) : null;
    } catch {
      return null;
    }
  };

  const handleTransferScan = React.useCallback(
    (text: string) => {
      const materialId = parseMaterialIdFromQr(text);
      const material = materials?.find((m) => m.id === materialId);
      if (!material) {
        toast.error("That doesn't look like a material QR code — try scanning again.");
        return;
      }
      setTransferForm({ material_id: String(material.id), quantity: "", from: "", to: "", narration: "" });
      setTransferError(null);
      setQrScannerOpen(false);
      setTransferModalOpen(true);
    },
    [materials],
  );

  const locationLabel = (value: string) => {
    const [kind, id] = value.split(":");
    if (kind === "w") {
      const w = warehouses?.find((wh) => wh.id === Number(id));
      return w ? `${w.warehouse_code} — ${w.name}` : "warehouse";
    }
    if (kind === "p") {
      return projects?.find((p) => p.id === Number(id))?.project_name ?? "project";
    }
    return "—";
  };

  const resetTransferForm = () => {
    setTransferForm({ material_id: "", quantity: "", from: "", to: "", narration: "" });
    setTransferError(null);
  };

  // How much of the selected material is currently at the chosen "From"
  // location — looked up fresh (independent of the Stock Balance table's own
  // filter) so it's always accurate no matter what's shown behind the modal.
  const [transferFromKind, transferFromId] = transferForm.from.split(":");
  const { data: transferFromWarehouseStock } = useQuery({
    queryKey: ["stock", "transfer-from", transferFromId, transferForm.material_id],
    queryFn: async () =>
      (
        await api.get<StockBalance[]>("/inventory/stock", {
          params: { warehouse_id: transferFromId, material_id: transferForm.material_id },
        })
      ).data,
    enabled: transferModalOpen && transferFromKind === "w" && !!transferFromId && !!transferForm.material_id,
  });
  const { data: transferFromProjectStock } = useQuery({
    queryKey: ["stock-by-project", "transfer-from", transferFromId, transferForm.material_id],
    queryFn: async () =>
      (
        await api.get<ProjectStock[]>("/inventory/stock/by-project", {
          params: { project_id: transferFromId, material_id: transferForm.material_id },
        })
      ).data,
    enabled: transferModalOpen && transferFromKind === "p" && !!transferFromId && !!transferForm.material_id,
  });
  const transferFromAvailable =
    transferFromKind === "w"
      ? transferFromWarehouseStock?.[0]
      : transferFromKind === "p"
        ? transferFromProjectStock?.[0]
        : undefined;
  const transferFromAvailableQty = transferFromAvailable?.balance_qty ?? (transferFromId ? 0 : null);
  const transferFromUnit =
    transferFromAvailable?.unit_of_measure ??
    materials?.find((m) => m.id === Number(transferForm.material_id))?.unit_of_measure ??
    "";

  const createTransfer = useMutation({
    mutationFn: async () => {
      const [fromKind, fromId] = transferForm.from.split(":");
      const [toKind, toId] = transferForm.to.split(":");
      return (
        await api.post<MaterialTransfer>("/inventory/transfers", {
          transfer_date: todayIso(),
          material_id: Number(transferForm.material_id),
          quantity: Number(transferForm.quantity) || 0,
          from_warehouse_id: fromKind === "w" ? Number(fromId) : null,
          from_project_id: fromKind === "p" ? Number(fromId) : null,
          to_warehouse_id: toKind === "w" ? Number(toId) : null,
          to_project_id: toKind === "p" ? Number(toId) : null,
          narration: transferForm.narration || null,
        })
      ).data;
    },
    onSuccess: () => {
      const materialName = materials?.find((m) => m.id === Number(transferForm.material_id))?.name ?? "Material";
      toast.success(
        `${materialName} has been transferred from ${locationLabel(transferForm.from)} to ${locationLabel(transferForm.to)}.`,
      );
      queryClient.invalidateQueries({ queryKey: ["stock"] });
      queryClient.invalidateQueries({ queryKey: ["stock-by-project"] });
      setTransferModalOpen(false);
      resetTransferForm();
    },
    onError: (err: unknown) => setTransferError(errorMessage(err, "Failed to shift material")),
  });

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-navy-950 dark:text-white">Material &amp; Inventory</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Vendors, warehouses, materials, purchase orders, goods receipt and site consumption — with
          running per-warehouse stock.
        </p>
      </div>

      <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-navy-700">
        {(
          [
            // The order things are set up and then used in.
            { key: "vendors", label: "Vendors" },
            { key: "materials", label: "Materials" },
            { key: "warehouses", label: "Warehouses" },
            { key: "purchase-orders", label: "Purchase Orders" },
            { key: "grn", label: "GRN" },
            { key: "vendor-payments", label: "Vendor Payments" },
            { key: "stock", label: "Stock Balance" },
            { key: "issues", label: "Material Issues" },
          ] as { key: InventoryTab; label: string }[]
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

      {tab === "vendors" && (
        <Card>
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-navy-800 px-5 py-4">
            <h3 className="text-sm font-semibold text-navy-900 dark:text-slate-100">Vendors</h3>
            <div className="flex items-center gap-2">
              <Input
                value={vendorSearch}
                onChange={(e) => setVendorSearch(e.target.value)}
                placeholder="Search name, phone, CNIC, code…"
                className="w-64"
              />
              <Button size="sm" onClick={() => setVendorModalOpen(true)}>
                <Plus className="h-4 w-4" />
                New Vendor
              </Button>
            </div>
          </div>
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">Vendor #</th>
                <th className="px-5 py-3 font-medium">Name</th>
                <th className="px-5 py-3 font-medium">CNIC / NTN</th>
                <th className="px-5 py-3 font-medium">Phone</th>
                <th className="px-5 py-3 font-medium">Address</th>
                <th className="px-5 py-3 text-right font-medium">Payable</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
              {vendors?.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                    No vendors yet.
                  </td>
                </tr>
              )}
              {vendors?.length !== 0 &&
                vendorSearch.trim() &&
                !vendors?.some((v) => matches(vendorSearch, v.name, v.vendor_code, v.phone, v.ntn_cnic, v.address)) && (
                  <tr>
                    <td colSpan={7} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                      No vendors match "{vendorSearch}".
                    </td>
                  </tr>
                )}
              {vendors
                ?.filter((v) => matches(vendorSearch, v.name, v.vendor_code, v.phone, v.ntn_cnic, v.address))
                .map((v) => (
                <tr key={v.id} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                  <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">
                    {v.vendor_code}
                  </td>
                  <td className="px-5 py-3 text-navy-900 dark:text-slate-100">{v.name}</td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                    {v.ntn_cnic ?? "—"}
                  </td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{v.phone ?? "—"}</td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{v.address ?? "—"}</td>
                  <td
                    className={`px-5 py-3 text-right tabular-nums ${
                      vendorPayable(v.id) > 0 ? "font-medium text-danger-600" : "text-slate-400"
                    }`}
                  >
                    {vendorPayable(v.id) > 0 ? `PKR ${vendorPayable(v.id).toLocaleString()}` : "—"}
                  </td>
                  <td className="px-5 py-3 text-right">
                    <button
                      onClick={async () => {
                        const ok = await confirm(`Delete vendor "${v.name}"?`, { danger: true, confirmLabel: "Delete" });
                        if (ok) deleteVendor.mutate(v.id);
                      }}
                      className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-danger-50 hover:text-danger-500"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </Card>
      )}

      {tab === "warehouses" && (
        <Card>
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-navy-800 px-5 py-4">
            <h3 className="text-sm font-semibold text-navy-900 dark:text-slate-100">Warehouses</h3>
            <Button size="sm" onClick={() => setWarehouseModalOpen(true)}>
              <Plus className="h-4 w-4" />
              New Warehouse
            </Button>
          </div>
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">Warehouse #</th>
                <th className="px-5 py-3 font-medium">Name</th>
                <th className="px-5 py-3 font-medium">Location</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
              {warehouses?.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                    No warehouses yet. Click "New Warehouse" to add your first storage location.
                  </td>
                </tr>
              )}
              {warehouses?.map((w) => (
                <tr key={w.id} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                  <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">
                    {w.warehouse_code}
                  </td>
                  <td className="px-5 py-3 text-navy-900 dark:text-slate-100">{w.name}</td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{w.location ?? "—"}</td>
                  <td className="px-5 py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <button
                        onClick={() => {
                          resetOpeningForm();
                          setOpeningWarehouse(w);
                        }}
                        title="Opening Stock"
                        className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                      >
                        <PackagePlus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={async () => {
                          const ok = await confirm(`Delete warehouse "${w.name}"?`, {
                            danger: true,
                            confirmLabel: "Delete",
                          });
                          if (ok) deleteWarehouse.mutate(w.id);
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
          </div>
        </Card>
      )}

      {tab === "materials" && (
        <Card>
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-navy-800 px-5 py-4">
            <h3 className="text-sm font-semibold text-navy-900 dark:text-slate-100">Materials</h3>
            <div className="flex items-center gap-2">
              <Input
                value={materialSearch}
                onChange={(e) => setMaterialSearch(e.target.value)}
                placeholder="Search name, code, category…"
                className="w-64"
              />
              <Button size="sm" onClick={() => setMaterialModalOpen(true)}>
                <Plus className="h-4 w-4" />
                New Material
              </Button>
            </div>
          </div>
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">Material #</th>
                <th className="px-5 py-3 font-medium">Name</th>
                <th className="px-5 py-3 font-medium">Unit</th>
                <th className="px-5 py-3 font-medium">Category</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
              {materials?.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                    No materials yet.
                  </td>
                </tr>
              )}
              {materials?.length !== 0 &&
                materialSearch.trim() &&
                !materials?.some((m) => matches(materialSearch, m.name, m.material_code, m.category, m.unit_of_measure)) && (
                  <tr>
                    <td colSpan={5} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                      No materials match "{materialSearch}".
                    </td>
                  </tr>
                )}
              {materials
                ?.filter((m) => matches(materialSearch, m.name, m.material_code, m.category, m.unit_of_measure))
                .map((m) => {
                return (
                  <tr key={m.id} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                    <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">
                      {m.material_code}
                    </td>
                    <td className="px-5 py-3 text-navy-900 dark:text-slate-100">{m.name}</td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{m.unit_of_measure}</td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{m.category ?? "—"}</td>
                    <td className="px-5 py-3 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          onClick={() => setQrMaterial(m)}
                          className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                          title="QR code"
                        >
                          <QrCode className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => setHistoryMaterial(m)}
                          className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                          title="Purchase history"
                        >
                          <History className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={async () => {
                            const ok = await confirm(`Delete material "${m.name}"?`, { danger: true, confirmLabel: "Delete" });
                            if (ok) deleteMaterial.mutate(m.id);
                          }}
                          className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-danger-50 hover:text-danger-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </Card>
      )}

      {tab === "purchase-orders" && (
        <Card>
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-navy-800 px-5 py-4">
            <h3 className="text-sm font-semibold text-navy-900 dark:text-slate-100">Purchase Orders</h3>
            <Button size="sm" onClick={() => setPoModalOpen(true)}>
              <Plus className="h-4 w-4" />
              New Purchase Order
            </Button>
          </div>
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">PO #</th>
                <th className="px-5 py-3 font-medium">Date</th>
                <th className="px-5 py-3 font-medium">Vendor</th>
                <th className="px-5 py-3 font-medium">Project</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 text-right font-medium">Amount</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
              {poLoading && (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-slate-400 dark:text-slate-500">
                    Loading...
                  </td>
                </tr>
              )}
              {!poLoading && purchaseOrders?.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                    No purchase orders yet.
                  </td>
                </tr>
              )}
              {purchaseOrders?.map((po) => {
                const total = po.lines.reduce((s, l) => s + l.amount, 0);
                return (
                  <tr key={po.id} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                    <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">
                      {po.po_no}
                    </td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{po.po_date}</td>
                    <td className="px-5 py-3 text-navy-900 dark:text-slate-100">{po.vendor.name}</td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                      {po.project?.project_name ?? "—"}
                    </td>
                    <td className="px-5 py-3">
                      <PurchaseOrderStatusBadge status={po.status} />
                    </td>
                    <td className="px-5 py-3 text-right text-navy-900 dark:text-slate-100">
                      PKR {total.toLocaleString()}
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex items-center justify-end gap-1">
                        {(po.status === "Draft" || po.status === "Approved") && (
                          <Button size="sm" variant="secondary" onClick={() => openReceivePo(po)}>
                            Receive
                          </Button>
                        )}
                        <button
                          onClick={() => window.open(`/inventory/po/${po.id}/print`, "_blank")}
                          className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                        >
                          <Printer className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={async () => {
                            const ok = await confirm(`Delete purchase order "${po.po_no}"?`, {
                              danger: true,
                              confirmLabel: "Delete",
                            });
                            if (ok) deletePo.mutate(po.id);
                          }}
                          className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-danger-50 hover:text-danger-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </Card>
      )}

      {tab === "grn" && (
        <Card>
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-navy-800 px-5 py-4">
            <h3 className="text-sm font-semibold text-navy-900 dark:text-slate-100">
              Goods Receipt Notes (GRN)
            </h3>
            <Button size="sm" onClick={() => setGrnModalOpen(true)}>
              <Plus className="h-4 w-4" />
              New GRN
            </Button>
          </div>
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">GRN #</th>
                <th className="px-5 py-3 font-medium">Date</th>
                <th className="px-5 py-3 font-medium">Vendor</th>
                <th className="px-5 py-3 font-medium">Received Into</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 font-medium">Payment</th>
                <th className="px-5 py-3 text-right font-medium">Amount</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
              {grnLoading && (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center text-slate-400 dark:text-slate-500">
                    Loading...
                  </td>
                </tr>
              )}
              {!grnLoading && grns?.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                    No GRNs yet.
                  </td>
                </tr>
              )}
              {grns?.map((g) => (
                <tr key={g.id} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                  <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">
                    {g.grn_no}
                  </td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{g.grn_date}</td>
                  <td className="px-5 py-3 text-navy-900 dark:text-slate-100">{g.vendor.name}</td>
                  <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                    {g.warehouse
                      ? g.warehouse.name
                      : g.project
                        ? `${g.project.project_name} (direct to site)`
                        : "—"}
                    {g.received_by && (
                      <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
                        Received by {g.received_by}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3">
                    <Badge tone={g.voucher_id ? "success" : "warning"}>
                      {g.voucher_id ? "Received" : "Pending"}
                    </Badge>
                  </td>
                  <td className="px-5 py-3">
                    <GrnPaymentBadge g={g} />
                    {g.balance > 0 && (
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        PKR {g.balance.toLocaleString()} owed
                        {g.payment_due_date ? ` · due ${g.payment_due_date}` : ""}
                      </p>
                    )}
                    {g.payments.map((p) => (
                      <p key={p.id} className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-400">
                        {p.payment_no} · {p.payment_date} · PKR {Number(p.amount).toLocaleString()} ·{" "}
                        {p.mode_of_payment}
                        <button
                          onClick={async () => {
                            const ok = await confirm(`Delete payment ${p.payment_no}? It will be owed again.`, {
                              danger: true,
                              confirmLabel: "Delete",
                            });
                            if (ok) deleteGrnPayment.mutate(p.id);
                          }}
                          title="Delete payment"
                          className="text-slate-400 hover:text-danger-500"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </p>
                    ))}
                  </td>
                  <td className="px-5 py-3 text-right text-navy-900 dark:text-slate-100">
                    PKR {g.total_amount.toLocaleString()}
                  </td>
                  <td className="px-5 py-3">
                    <div className="flex items-center justify-end gap-1">
                      {g.balance > 0 && (
                        <Button size="sm" variant="secondary" onClick={() => openPayGrn(g)}>
                          Pay
                        </Button>
                      )}
                      <button
                        onClick={() => window.open(`/inventory/grn/${g.id}/print`, "_blank")}
                        className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                      >
                        <Printer className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={async () => {
                          const ok = await confirm(`Delete GRN "${g.grn_no}"?`, { danger: true, confirmLabel: "Delete" });
                          if (ok) deleteGrn.mutate(g.id);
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
          </div>
          {pettyCashPurchases.length > 0 && (
            <>
              <div className="border-t border-slate-100 px-5 py-4 dark:border-navy-800">
                <h3 className="text-sm font-semibold text-navy-900 dark:text-slate-100">
                  Material bought through Petty Cash
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  These purchases are in stock but have no GRN, because they were paid from a petty cash float.
                  Edit or delete them on the Petty Cash page.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-5 py-3 font-medium">Expense #</th>
                      <th className="px-5 py-3 font-medium">Date</th>
                      <th className="px-5 py-3 font-medium">Material</th>
                      <th className="px-5 py-3 font-medium">Received Into</th>
                      <th className="px-5 py-3 font-medium">Paid By</th>
                      <th className="px-5 py-3 text-right font-medium">Qty</th>
                      <th className="px-5 py-3 text-right font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                    {pettyCashPurchases.map((e) => (
                      <tr key={e.id} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                        <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">
                          {e.expense_no}
                          <div className="mt-0.5">
                            <Badge tone="warning">Petty Cash</Badge>
                          </div>
                        </td>
                        <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{e.expense_date}</td>
                        <td className="px-5 py-3 text-navy-900 dark:text-slate-100">
                          {e.material?.name ?? "—"}
                          {e.description && (
                            <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">{e.description}</div>
                          )}
                        </td>
                        <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                          {e.warehouse
                            ? e.warehouse.name
                            : e.project
                              ? `${e.project.project_name} (direct to site)`
                              : "—"}
                        </td>
                        <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{e.float?.holder_name ?? "—"}</td>
                        <td className="px-5 py-3 text-right text-navy-900 dark:text-slate-100">
                          {Number(e.quantity ?? 0).toLocaleString()} {e.material?.unit_of_measure ?? ""}
                        </td>
                        <td className="px-5 py-3 text-right text-navy-900 dark:text-slate-100">
                          PKR {Number(e.amount).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      )}

      {tab === "vendor-payments" && (
        <div className="space-y-4">
          <Card>
            <div className="border-b border-slate-100 px-5 py-4 dark:border-navy-800">
              <h3 className="text-sm font-semibold text-navy-900 dark:text-slate-100">Pay a Vendor</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Pick the vendor, see what's pending, and record whatever you pay now — it's applied to their
                oldest unpaid GRN first and the balances update by themselves.
              </p>
            </div>
            <div className="space-y-4 px-5 py-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[2fr_1fr]">
                <div>
                  <Label htmlFor="vp_vendor">Vendor</Label>
                  <Select
                    id="vp_vendor"
                    value={vpVendorId}
                    onChange={(e) => {
                      setVpVendorId(e.target.value);
                      setVpForm(emptyVpForm());
                    }}
                  >
                    <option value="">Select vendor</option>
                    {vendors?.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                        {vendorPayable(v.id) > 0 ? ` — PKR ${vendorPayable(v.id).toLocaleString()} pending` : ""}
                      </option>
                    ))}
                  </Select>
                </div>
                {vpVendorId && (
                  <div className="rounded-lg bg-slate-50 px-4 py-2 dark:bg-navy-800/60">
                    <p className="text-xs text-slate-500 dark:text-slate-400">Pending</p>
                    <p
                      className={`text-lg font-semibold tabular-nums ${
                        vpOwed > 0 ? "text-danger-600" : "text-success-700"
                      }`}
                    >
                      PKR {vpOwed.toLocaleString()}
                    </p>
                  </div>
                )}
              </div>

              {vpVendorId && vpUnpaidGrns.length > 0 && (
                <>
                  <table className="w-full text-left text-sm">
                    <thead className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="py-2 font-medium">GRN</th>
                        <th className="py-2 font-medium">Date</th>
                        <th className="py-2 text-right font-medium">Total</th>
                        <th className="py-2 text-right font-medium">Paid</th>
                        <th className="py-2 text-right font-medium">Pending</th>
                        <th className="py-2 font-medium">Due</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                      {vpUnpaidGrns.map((g) => (
                        <tr key={g.id}>
                          <td className="py-2 font-mono text-xs text-slate-500">{g.grn_no}</td>
                          <td className="py-2 text-slate-500 dark:text-slate-400">{g.grn_date}</td>
                          <td className="py-2 text-right tabular-nums">{g.total_amount.toLocaleString()}</td>
                          <td className="py-2 text-right tabular-nums text-success-700">
                            {g.paid_amount.toLocaleString()}
                          </td>
                          <td className="py-2 text-right font-medium tabular-nums text-danger-600">
                            {g.balance.toLocaleString()}
                          </td>
                          <td className="py-2 text-slate-500 dark:text-slate-400">{g.payment_due_date ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <form
                    className="space-y-4 border-t border-slate-100 pt-4 dark:border-navy-800"
                    onSubmit={(e) => {
                      e.preventDefault();
                      payVendor.mutate();
                    }}
                  >
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                      <div>
                        <Label htmlFor="vp_amount">Amount Paying (PKR)</Label>
                        <Input
                          id="vp_amount"
                          type="number"
                          min="0.01"
                          step="0.01"
                          max={vpOwed}
                          required
                          placeholder={String(vpOwed)}
                          value={vpForm.amount}
                          onChange={(e) => setVpForm({ ...vpForm, amount: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="vp_date">Date</Label>
                        <Input
                          id="vp_date"
                          type="date"
                          required
                          value={vpForm.payment_date}
                          onChange={(e) => setVpForm({ ...vpForm, payment_date: e.target.value })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="vp_account">Paid From</Label>
                        <Select
                          id="vp_account"
                          required
                          value={vpForm.payment_account_id}
                          onChange={(e) => setVpForm({ ...vpForm, payment_account_id: e.target.value })}
                        >
                          <option value="">Select account</option>
                          {paymentAccounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.code} — {a.name}
                            </option>
                          ))}
                        </Select>
                      </div>
                    </div>
                    <PaymentModeSection
                      idPrefix="vp"
                      value={vpForm}
                      onChange={(patch) => setVpForm({ ...vpForm, ...patch })}
                    />
                    <div>
                      <Label htmlFor="vp_narration">Narration (optional)</Label>
                      <Input
                        id="vp_narration"
                        value={vpForm.narration}
                        onChange={(e) => setVpForm({ ...vpForm, narration: e.target.value })}
                      />
                    </div>
                    {Number(vpForm.amount) > 0 && (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        After this, PKR {Math.max(vpOwed - Number(vpForm.amount), 0).toLocaleString()} will still be
                        pending.
                      </p>
                    )}
                    <div className="flex justify-end">
                      <Button type="submit" disabled={payVendor.isPending}>
                        Save Payment
                      </Button>
                    </div>
                  </form>
                </>
              )}
              {vpVendorId && vpUnpaidGrns.length === 0 && (
                <p className="text-sm text-success-700">Nothing pending — this vendor is fully paid.</p>
              )}
            </div>
          </Card>

          <Card className="overflow-hidden">
            <div className="border-b border-slate-100 px-5 py-4 dark:border-navy-800">
              <h3 className="text-sm font-semibold text-navy-900 dark:text-slate-100">
                Payment History{vpVendorId ? ` — ${vendors?.find((v) => v.id === Number(vpVendorId))?.name ?? ""}` : ""}
              </h3>
            </div>
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-navy-800/60 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-3 font-medium">Payment #</th>
                  <th className="px-5 py-3 font-medium">Date</th>
                  <th className="px-5 py-3 font-medium">Vendor</th>
                  <th className="px-5 py-3 font-medium">Against GRN</th>
                  <th className="px-5 py-3 font-medium">Mode</th>
                  <th className="px-5 py-3 text-right font-medium">Amount</th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                {(vendorPayments ?? []).length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-5 py-8 text-center text-slate-400 dark:text-slate-500">
                      No vendor payments yet.
                    </td>
                  </tr>
                )}
                {vendorPayments?.map((p) => (
                  <tr key={p.id}>
                    <td className="px-5 py-3 font-mono text-xs text-slate-500">{p.payment_no}</td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{p.payment_date}</td>
                    <td className="px-5 py-3 text-navy-900 dark:text-slate-100">{p.vendor_name}</td>
                    <td className="px-5 py-3 font-mono text-xs text-slate-500">{p.grn_no}</td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                      {p.mode_of_payment} · {p.payment_account.name}
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums text-navy-900 dark:text-slate-100">
                      PKR {Number(p.amount).toLocaleString()}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <button
                        onClick={async () => {
                          const ok = await confirm(`Delete payment ${p.payment_no}? It will be pending again.`, {
                            danger: true,
                            confirmLabel: "Delete",
                          });
                          if (ok) deleteGrnPayment.mutate(p.id);
                        }}
                        title="Delete payment"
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

      {tab === "issues" && (
        <Card>
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-navy-800 px-5 py-4">
            <h3 className="text-sm font-semibold text-navy-900 dark:text-slate-100">Material Issues</h3>
            <Button size="sm" onClick={() => setIssueModalOpen(true)}>
              <Plus className="h-4 w-4" />
              New Issue
            </Button>
          </div>
          <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">Issue #</th>
                <th className="px-5 py-3 font-medium">Date</th>
                <th className="px-5 py-3 font-medium">Warehouse</th>
                <th className="px-5 py-3 font-medium">Project</th>
                <th className="px-5 py-3 font-medium">Reason</th>
                <th className="px-5 py-3 font-medium">Issued To</th>
                <th className="px-5 py-3 font-medium">Delivery</th>
                <th className="px-5 py-3 font-medium">Resolution</th>
                <th className="px-5 py-3 text-right font-medium">Amount</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
              {issuesLoading && <TableRowsSkeleton rows={4} cols={10} />}
              {!issuesLoading && issues?.length === 0 && (
                <tr>
                  <td colSpan={10} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                    No material issues yet.
                  </td>
                </tr>
              )}
              {issues?.map((iss) => {
                const total = iss.lines.reduce((s, l) => s + l.amount, 0);
                const isDamaged = iss.reason === "Damaged / Wastage";
                return (
                  <tr key={iss.id} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                    <td className="px-5 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">
                      {iss.issue_no}
                    </td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{iss.issue_date}</td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                      {iss.warehouse?.name ?? "Site stock"}
                    </td>
                    <td className="px-5 py-3 text-navy-900 dark:text-slate-100">
                      {iss.project.project_name}
                    </td>
                    <td className="px-5 py-3">
                      <Badge tone={isDamaged ? "danger" : "neutral"}>{iss.reason}</Badge>
                    </td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                      {iss.issued_to ?? "—"}
                    </td>
                    <td className="px-5 py-3">
                      {isDamaged ? (
                        <span className="text-slate-300 dark:text-slate-600">—</span>
                      ) : (
                        <button
                          disabled={iss.status === "Received"}
                          onClick={() => iss.status === "Dispatched" && setReceiveIssue(iss)}
                          title={
                            iss.status === "Received"
                              ? `Received by ${iss.received_by ?? "—"} on ${iss.received_date ?? ""}`
                              : "Mark as received at site"
                          }
                        >
                          <MaterialIssueStatusBadge status={iss.status} />
                        </button>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      {isDamaged ? (
                        <button
                          disabled={iss.resolved}
                          onClick={() => !iss.resolved && setResolveIssue(iss)}
                          title={iss.resolution_note ?? undefined}
                        >
                          <Badge tone={iss.resolved ? "success" : "warning"}>
                            {iss.resolved
                              ? `Resolved${iss.resolved_date ? ` · ${iss.resolved_date}` : ""}${iss.restocked ? " · Restocked" : ""}`
                              : "Mark Resolved"}
                          </Badge>
                        </button>
                      ) : (
                        <span className="text-slate-300 dark:text-slate-600">—</span>
                      )}
                    </td>
                    <td className="px-5 py-3 text-right text-navy-900 dark:text-slate-100">
                      PKR {total.toLocaleString()}
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          onClick={() => window.open(`/inventory/issue/${iss.id}/print`, "_blank")}
                          className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                        >
                          <Printer className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={async () => {
                            const ok = await confirm(`Delete material issue "${iss.issue_no}"?`, {
                              danger: true,
                              confirmLabel: "Delete",
                            });
                            if (ok) deleteIssue.mutate(iss.id);
                          }}
                          className="rounded-md p-1.5 text-slate-400 dark:text-slate-500 hover:bg-danger-50 hover:text-danger-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </Card>
      )}

      {tab === "stock" && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-navy-800 px-5 py-4">
            <h3 className="text-sm font-semibold text-navy-900 dark:text-slate-100">Stock Balance</h3>
            <div className="flex items-center gap-3">
              <Button size="sm" variant="secondary" onClick={() => setQrScannerOpen(true)}>
                <ScanLine className="h-4 w-4" />
                Material Shift
              </Button>
              <Select
                value={stockMaterialFilter}
                onChange={(e) => setStockMaterialFilter(e.target.value)}
                className="w-56"
              >
                <option value="">All Materials</option>
                {materials?.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
              <Select
                value={stockFilter}
                onChange={(e) => setStockFilter(e.target.value)}
                className="w-64"
              >
              <option value="">All Stock</option>
              <optgroup label="Warehouses">
                {warehouses?.map((w) => (
                  <option key={`w-${w.id}`} value={`w:${w.id}`}>
                    {w.warehouse_code} — {w.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Projects">
                {projects?.map((p) => (
                  <option key={`p-${p.id}`} value={`p:${p.id}`}>
                    {p.project_name}
                  </option>
                ))}
              </optgroup>
              </Select>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-3 font-medium">Material</th>
                  <th className="px-5 py-3 font-medium">Location</th>
                  <th className="px-5 py-3 text-right font-medium">Quantity</th>
                  <th className="px-5 py-3 text-right font-medium">Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                {stockIsLoading && (
                  <tr>
                    <td colSpan={4} className="px-5 py-8 text-center text-slate-400 dark:text-slate-500">
                      Loading...
                    </td>
                  </tr>
                )}
                {!stockIsLoading && combinedStockRows.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-5 py-10 text-center text-slate-400 dark:text-slate-500">
                      No stock recorded yet.
                    </td>
                  </tr>
                )}
                {combinedStockRows.map((s) => (
                  <tr key={s.key} className="transition-colors hover:bg-slate-100 dark:hover:bg-navy-800">
                    <td className="px-5 py-3 text-navy-900 dark:text-slate-100">{s.material_name}</td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400">{s.location}</td>
                    <td className="px-5 py-3 text-right text-navy-900 dark:text-slate-100">
                      {s.balance_qty.toLocaleString()} {s.unit_of_measure}
                    </td>
                    <td className="px-5 py-3 text-right text-navy-900 dark:text-slate-100">
                      PKR {s.balance_value.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* ---- Material Shift Modal ---- */}
      <Modal
        open={transferModalOpen}
        onClose={() => setTransferModalOpen(false)}
        title="Material Shift"
        description="Move existing stock from one warehouse or project to another — no purchase, no accounting entry, just relocates what's already on hand."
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
            <Label>Material (scanned)</Label>
            <div className="flex items-center justify-between rounded-lg border border-success-100 bg-success-50 px-3 py-2 text-sm dark:border-success-100/20 dark:bg-success-100/10">
              <span className="flex items-center gap-2 font-medium text-success-700">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                {materials?.find((m) => m.id === Number(transferForm.material_id))?.name ?? "—"}
              </span>
              <button
                type="button"
                onClick={() => {
                  setTransferModalOpen(false);
                  setQrScannerOpen(true);
                }}
                className="text-xs font-medium text-brand-600 hover:underline"
              >
                Rescan
              </button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="transfer_from">From</Label>
              <Select
                id="transfer_from"
                required
                value={transferForm.from}
                onChange={(e) => setTransferForm({ ...transferForm, from: e.target.value })}
              >
                <option value="">Select warehouse or project</option>
                <optgroup label="Warehouses">
                  {warehouses?.map((w) => (
                    <option key={`w-${w.id}`} value={`w:${w.id}`}>
                      {w.warehouse_code} — {w.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Projects">
                  {projects?.map((p) => (
                    <option key={`p-${p.id}`} value={`p:${p.id}`}>
                      {p.project_name}
                    </option>
                  ))}
                </optgroup>
              </Select>
              {transferForm.material_id && transferForm.from && (
                <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
                  Available: {(transferFromAvailableQty ?? 0).toLocaleString()} {transferFromUnit}
                </p>
              )}
            </div>
            <div>
              <Label htmlFor="transfer_to">To</Label>
              <Select
                id="transfer_to"
                required
                value={transferForm.to}
                onChange={(e) => setTransferForm({ ...transferForm, to: e.target.value })}
              >
                <option value="">Select warehouse or project</option>
                <optgroup label="Warehouses">
                  {warehouses?.map((w) => (
                    <option key={`w-${w.id}`} value={`w:${w.id}`}>
                      {w.warehouse_code} — {w.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Projects">
                  {projects?.map((p) => (
                    <option key={`p-${p.id}`} value={`p:${p.id}`}>
                      {p.project_name}
                    </option>
                  ))}
                </optgroup>
              </Select>
            </div>
          </div>
          <div>
            <Label htmlFor="transfer_qty">Quantity</Label>
            <Input
              id="transfer_qty"
              type="number"
              step="0.01"
              min="0.01"
              max={transferFromAvailableQty ?? undefined}
              required
              value={transferForm.quantity}
              onChange={(e) => setTransferForm({ ...transferForm, quantity: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="transfer_narration">Narration</Label>
            <Input
              id="transfer_narration"
              value={transferForm.narration}
              onChange={(e) => setTransferForm({ ...transferForm, narration: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setTransferModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createTransfer.isPending}>
              Shift Material
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Scan-to-Shift QR Modal ---- */}
      <QrScannerModal
        open={qrScannerOpen}
        onClose={() => setQrScannerOpen(false)}
        title="Scan Material to Shift"
        description="A shift can only be logged by scanning the material's QR code first — this confirms it's the right physical item."
        onScan={handleTransferScan}
      />

      {/* ---- Vendor Modal ---- */}
      <Modal
        open={vendorModalOpen}
        onClose={() => setVendorModalOpen(false)}
        title="New Vendor"
        description="Add a supplier for material purchases."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createVendor.mutate();
          }}
          className="space-y-4"
        >
          <div>
            <Label htmlFor="vendor_name">Name</Label>
            <Input
              id="vendor_name"
              required
              value={vendorForm.name}
              onChange={(e) => setVendorForm({ ...vendorForm, name: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="vendor_ntn">CNIC / NTN</Label>
              <Input
                id="vendor_ntn"
                value={vendorForm.ntn_cnic}
                onChange={(e) => setVendorForm({ ...vendorForm, ntn_cnic: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="vendor_phone">Phone</Label>
              <Input
                id="vendor_phone"
                value={vendorForm.phone}
                onChange={(e) => setVendorForm({ ...vendorForm, phone: e.target.value })}
              />
            </div>
          </div>
          <div>
            <Label htmlFor="vendor_address">Address</Label>
            <Input
              id="vendor_address"
              value={vendorForm.address}
              onChange={(e) => setVendorForm({ ...vendorForm, address: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setVendorModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createVendor.isPending}>
              Add Vendor
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Warehouse Modal ---- */}
      <Modal
        open={warehouseModalOpen}
        onClose={() => setWarehouseModalOpen(false)}
        title="New Warehouse"
        description="Add a physical storage location — material lands here via GRN and is issued out to sites from here."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createWarehouse.mutate();
          }}
          className="space-y-4"
        >
          <div>
            <Label htmlFor="warehouse_name">Name</Label>
            <Input
              id="warehouse_name"
              required
              value={warehouseForm.name}
              onChange={(e) => setWarehouseForm({ ...warehouseForm, name: e.target.value })}
              placeholder="e.g. Main Godown — Orangi Town"
            />
          </div>
          <div>
            <Label htmlFor="warehouse_location">Location</Label>
            <Input
              id="warehouse_location"
              value={warehouseForm.location}
              onChange={(e) => setWarehouseForm({ ...warehouseForm, location: e.target.value })}
              placeholder="Address / area"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setWarehouseModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createWarehouse.isPending}>
              Add Warehouse
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Opening Stock Modal ---- */}
      <Modal
        open={!!openingWarehouse}
        onClose={() => setOpeningWarehouse(null)}
        title={openingWarehouse ? `Opening Stock — ${openingWarehouse.name}` : "Opening Stock"}
        description="Seed this warehouse with material it already physically holds — no vendor, just a starting count."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createOpeningStock.mutate();
          }}
          className="space-y-4"
        >
          {openingError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">{openingError}</p>
          )}
          <div>
            <Label htmlFor="opening_material">Material</Label>
            <Select
              id="opening_material"
              required
              value={openingForm.material_id}
              onChange={(e) => setOpeningForm({ ...openingForm, material_id: e.target.value })}
            >
              <option value="">Select material</option>
              {materials?.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.unit_of_measure})
                </option>
              ))}
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="opening_qty">Quantity</Label>
              <Input
                id="opening_qty"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={openingForm.quantity}
                onChange={(e) => setOpeningForm({ ...openingForm, quantity: e.target.value })}
              />
              {openingForm.material_id && (
                <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
                  Current recorded balance here: {openingCurrentBalance}
                </p>
              )}
            </div>
            <div>
              <Label htmlFor="opening_rate">Rate (per unit)</Label>
              <Input
                id="opening_rate"
                type="number"
                step="0.01"
                min="0"
                required
                value={openingForm.rate}
                onChange={(e) => setOpeningForm({ ...openingForm, rate: e.target.value })}
              />
            </div>
          </div>
          {Number(openingForm.quantity) > 0 && Number(openingForm.rate) > 0 && (
            <p className="text-xs text-slate-400 dark:text-slate-500">
              Value: PKR {(Number(openingForm.quantity) * Number(openingForm.rate)).toLocaleString()}
            </p>
          )}
          <div>
            <Label htmlFor="opening_narration">Narration</Label>
            <Input
              id="opening_narration"
              value={openingForm.narration}
              onChange={(e) => setOpeningForm({ ...openingForm, narration: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setOpeningWarehouse(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createOpeningStock.isPending}>
              Add Opening Stock
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Material Modal ---- */}
      <Modal
        open={materialModalOpen}
        onClose={() => setMaterialModalOpen(false)}
        title="New Material"
        description="Add an item to the material catalog."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMaterial.mutate();
          }}
          className="space-y-4"
        >
          <div>
            <Label htmlFor="material_name">Name</Label>
            <Input
              id="material_name"
              required
              value={materialForm.name}
              onChange={(e) => setMaterialForm({ ...materialForm, name: e.target.value })}
              placeholder="e.g. Cement"
            />
            {duplicateMaterial && (
              <p className="mt-1 text-xs text-danger-600">
                "{duplicateMaterial.name}" already exists ({duplicateMaterial.material_code}) — use that one instead.
              </p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="material_uom">Unit of Measure</Label>
              <Input
                id="material_uom"
                required
                value={materialForm.unit_of_measure}
                onChange={(e) => setMaterialForm({ ...materialForm, unit_of_measure: e.target.value })}
                placeholder="e.g. Bag, Ton, Cft"
              />
            </div>
            <div>
              <Label htmlFor="material_category">Category</Label>
              <Input
                id="material_category"
                value={materialForm.category}
                onChange={(e) => setMaterialForm({ ...materialForm, category: e.target.value })}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setMaterialModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createMaterial.isPending || !!duplicateMaterial}>
              Add Material
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Material QR Code Modal ---- */}
      <Modal
        open={!!qrMaterial}
        onClose={() => setQrMaterial(null)}
        title={qrMaterial ? `QR Code — ${qrMaterial.name}` : "QR Code"}
        description="Print this and stick it on the material's bin or bag — scanning it opens this material's current stock across every warehouse."
      >
        {qrMaterial && (
          <div className="space-y-3 text-center">
            <QrImage
              url={`${window.location.origin}/material-inventory?tab=stock&material=${qrMaterial.id}`}
            />
            <div>
              <p className="text-sm font-semibold text-navy-900 dark:text-slate-100">{qrMaterial.name}</p>
              <p className="font-mono text-xs text-slate-400 dark:text-slate-500">
                {qrMaterial.material_code} · {qrMaterial.unit_of_measure}
              </p>
            </div>
            <Button
              variant="secondary"
              onClick={() =>
                printQrLabel(
                  `${window.location.origin}/material-inventory?tab=stock&material=${qrMaterial.id}`,
                  qrMaterial.name,
                  `${qrMaterial.material_code} · ${qrMaterial.unit_of_measure}`,
                )
              }
            >
              <Printer className="h-4 w-4" />
              Print
            </Button>
          </div>
        )}
      </Modal>

      {/* ---- Material Purchase History Modal ---- */}
      <Modal
        open={!!historyMaterial}
        onClose={() => setHistoryMaterial(null)}
        title={historyMaterial ? `Purchase History — ${historyMaterial.name}` : "Purchase History"}
        description="Every GRN and petty cash purchase of this material."
        className="max-w-2xl"
      >
        {(() => {
          const rows = [
            ...(grns ?? []).flatMap((g) =>
              g.lines
                .filter((l) => l.material_id === historyMaterial?.id)
                .map((l) => ({
                  key: `g-${l.id}`,
                  date: g.grn_date,
                  ref: g.grn_no,
                  from: g.vendor.name,
                  project: g.project?.project_name ?? "—",
                  quantity: Number(l.quantity),
                  rate: Number(l.rate),
                  amount: Number(l.amount),
                })),
            ),
            ...pettyCashPurchases
              .filter((e) => e.material_id === historyMaterial?.id)
              .map((e) => {
                const qty = Number(e.quantity ?? 0);
                return {
                  key: `pc-${e.id}`,
                  date: e.expense_date,
                  ref: e.expense_no,
                  from: `Petty Cash — ${e.float?.holder_name ?? ""}`,
                  project: e.project?.project_name ?? "—",
                  quantity: qty,
                  rate: qty ? Number(e.amount) / qty : 0,
                  amount: Number(e.amount),
                };
              }),
          ].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

          if (rows.length === 0) {
            return (
              <p className="py-8 text-center text-sm text-slate-400 dark:text-slate-500">
                No purchases recorded for this material yet.
              </p>
            );
          }

          const totalQty = rows.reduce((s, r) => s + r.quantity, 0);
          const totalAmount = rows.reduce((s, r) => s + r.amount, 0);

          return (
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 dark:bg-navy-800/60 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-3 py-2 font-medium">Date</th>
                  <th className="px-3 py-2 font-medium">GRN / Expense #</th>
                  <th className="px-3 py-2 font-medium">Vendor / Paid By</th>
                  <th className="px-3 py-2 font-medium">Project</th>
                  <th className="px-3 py-2 text-right font-medium">Qty</th>
                  <th className="px-3 py-2 text-right font-medium">Rate</th>
                  <th className="px-3 py-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                {rows.map((r) => (
                  <tr key={r.key}>
                    <td className="px-3 py-2 text-slate-500 dark:text-slate-400">{r.date}</td>
                    <td className="px-3 py-2 font-mono text-xs text-slate-500 dark:text-slate-400">{r.ref}</td>
                    <td className="px-3 py-2 text-navy-900 dark:text-slate-100">{r.from}</td>
                    <td className="px-3 py-2 text-slate-500 dark:text-slate-400">{r.project}</td>
                    <td className="px-3 py-2 text-right text-navy-900 dark:text-slate-100">
                      {r.quantity.toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-right text-navy-900 dark:text-slate-100">
                      {r.rate.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                    </td>
                    <td className="px-3 py-2 text-right text-navy-900 dark:text-slate-100">
                      {r.amount.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-200 dark:border-navy-700 font-semibold text-navy-950 dark:text-white">
                  <td colSpan={4} className="px-3 py-2 text-right">
                    Total
                  </td>
                  <td className="px-3 py-2 text-right">{totalQty.toLocaleString()}</td>
                  <td />
                  <td className="px-3 py-2 text-right">PKR {totalAmount.toLocaleString()}</td>
                </tr>
              </tfoot>
            </table>
          );
        })()}
      </Modal>

      {/* ---- Purchase Order Modal ---- */}
      <Modal
        open={poModalOpen}
        onClose={() => setPoModalOpen(false)}
        title="New Purchase Order"
        description="Plan a purchase against a vendor — optional before GRN."
        className="max-w-2xl"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createPo.mutate();
          }}
          className="space-y-4"
        >
          {poError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">{poError}</p>
          )}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="po_vendor">Vendor</Label>
              <Select
                id="po_vendor"
                required
                value={poForm.vendor_id}
                onChange={(e) => setPoForm({ ...poForm, vendor_id: e.target.value })}
              >
                <option value="">Select vendor</option>
                {vendors?.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="po_project">Project</Label>
              <Select
                id="po_project"
                value={poForm.project_id}
                onChange={(e) => setPoForm({ ...poForm, project_id: e.target.value })}
              >
                <option value="">— None —</option>
                {projects?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.project_name}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <LineItemsEditor lines={poLines} setLines={setPoLines} materials={materials} showRate />

          <div className="flex justify-end text-sm font-semibold text-navy-900 dark:text-slate-100">
            Total: PKR {poTotal.toLocaleString()}
          </div>

          <div>
            <Label htmlFor="po_narration">Narration</Label>
            <Input
              id="po_narration"
              value={poForm.narration}
              onChange={(e) => setPoForm({ ...poForm, narration: e.target.value })}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setPoModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createPo.isPending}>
              Save Purchase Order
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- GRN Modal ---- */}
      <Modal
        open={grnModalOpen}
        onClose={() => setGrnModalOpen(false)}
        title="New GRN"
        description="Record material received — updates stock and posts an accounting entry."
        className="max-w-2xl"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createGrn.mutate();
          }}
          className="space-y-4"
        >
          {grnError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">{grnError}</p>
          )}
          <div>
            <Label htmlFor="grn_po">Against Purchase Order (optional)</Label>
            <Select
              id="grn_po"
              value={grnForm.po_id}
              onChange={(e) => applyPoToGrn(e.target.value)}
            >
              <option value="">— No PO / direct purchase —</option>
              {receivablePos.map((po) => (
                <option key={po.id} value={po.id}>
                  {po.po_no} — {po.vendor.name}
                </option>
              ))}
            </Select>
            <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
              Selecting a PO fills in the vendor, project and line items below, and closes the PO once received.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="grn_vendor">Vendor</Label>
              <Select
                id="grn_vendor"
                required
                value={grnForm.vendor_id}
                onChange={(e) => setGrnForm({ ...grnForm, vendor_id: e.target.value })}
              >
                <option value="">Select vendor</option>
                {vendors?.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="grn_destination">Received Into</Label>
              <Select
                id="grn_destination"
                required
                value={
                  grnForm.warehouse_id
                    ? `w:${grnForm.warehouse_id}`
                    : grnForm.project_id
                      ? `p:${grnForm.project_id}`
                      : ""
                }
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith("w:")) {
                    setGrnForm({ ...grnForm, warehouse_id: v.slice(2) });
                  } else if (v.startsWith("p:")) {
                    setGrnForm({ ...grnForm, warehouse_id: "", project_id: v.slice(2) });
                  } else {
                    setGrnForm({ ...grnForm, warehouse_id: "" });
                  }
                }}
              >
                <option value="">Select warehouse or project</option>
                <optgroup label="Warehouses">
                  {warehouses?.map((w) => (
                    <option key={`w-${w.id}`} value={`w:${w.id}`}>
                      {w.warehouse_code} — {w.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Projects — delivered direct to site">
                  {projects?.map((p) => (
                    <option key={`p-${p.id}`} value={`p:${p.id}`}>
                      {p.project_name}
                    </option>
                  ))}
                </optgroup>
              </Select>
              <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
                Pick a warehouse for stock that lands in store, or a project when the vendor delivers straight to
                site — no warehouse stop.
              </p>
            </div>
          </div>

          <LineItemsEditor lines={grnLines} setLines={setGrnLines} materials={materials} showRate />

          <div className="flex justify-end text-sm font-semibold text-navy-900 dark:text-slate-100">
            Total: PKR {grnTotal.toLocaleString()}
          </div>

          {/* Payment: material received now, paid now / partly / later (vendor payable). */}
          <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-navy-700">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label htmlFor="grn_pay_status">Payment</Label>
                <Select
                  id="grn_pay_status"
                  value={grnForm.payment_status}
                  onChange={(e) => setGrnForm({ ...grnForm, payment_status: e.target.value as GrnPaymentChoice })}
                >
                  <option value="Paid">Fully Paid</option>
                  <option value="Partially Paid">Partially Paid</option>
                  <option value="Unpaid">Unpaid (credit)</option>
                </Select>
              </div>
              {grnForm.payment_status === "Partially Paid" && (
                <div>
                  <Label htmlFor="grn_amount_paid">Paid Now (PKR)</Label>
                  <Input
                    id="grn_amount_paid"
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={grnForm.amount_paid}
                    onChange={(e) => setGrnForm({ ...grnForm, amount_paid: e.target.value })}
                  />
                </div>
              )}
              {grnForm.payment_status !== "Paid" && (
                <div>
                  <Label htmlFor="grn_due">Balance Due On</Label>
                  <Input
                    id="grn_due"
                    type="date"
                    value={grnForm.payment_due_date}
                    onChange={(e) => setGrnForm({ ...grnForm, payment_due_date: e.target.value })}
                  />
                </div>
              )}
            </div>

            {grnForm.payment_status !== "Unpaid" && (
              <>
                <div>
                  <Label htmlFor="grn_payment_account">Paid From</Label>
                  <Select
                    id="grn_payment_account"
                    required
                    value={grnForm.payment_account_id}
                    onChange={(e) => setGrnForm({ ...grnForm, payment_account_id: e.target.value })}
                  >
                    <option value="">Select account</option>
                    {paymentAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} — {a.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <PaymentModeSection
                  idPrefix="grn"
                  value={grnForm}
                  onChange={(patch) => setGrnForm({ ...grnForm, ...patch })}
                />
              </>
            )}

            {grnForm.payment_status !== "Paid" && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                PKR{" "}
                {Math.max(
                  grnTotal - (grnForm.payment_status === "Unpaid" ? 0 : Number(grnForm.amount_paid) || 0),
                  0,
                ).toLocaleString()}{" "}
                will be owed to the vendor (Accounts Payable). Pay it later with the "Pay" button on this GRN.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="grn_date">Date Received</Label>
              <Input
                id="grn_date"
                type="date"
                required
                max={localTodayIso()}
                value={grnForm.grn_date}
                onChange={(e) => setGrnForm({ ...grnForm, grn_date: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="grn_received_by">Received By</Label>
              <Input
                id="grn_received_by"
                required
                placeholder="Who took delivery"
                value={grnForm.received_by}
                onChange={(e) => setGrnForm({ ...grnForm, received_by: e.target.value })}
              />
            </div>
          </div>

          <div>
            <Label htmlFor="grn_narration">Narration</Label>
            <Input
              id="grn_narration"
              value={grnForm.narration}
              onChange={(e) => setGrnForm({ ...grnForm, narration: e.target.value })}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setGrnModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createGrn.isPending}>
              Save GRN
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={!!payGrn}
        onClose={() => setPayGrn(null)}
        title={`Pay Vendor — ${payGrn?.grn_no ?? ""}`}
        description={
          payGrn
            ? `${payGrn.vendor.name} · GRN total PKR ${payGrn.total_amount.toLocaleString()}, paid PKR ${payGrn.paid_amount.toLocaleString()}, owed PKR ${payGrn.balance.toLocaleString()}${payGrn.payment_due_date ? ` (due ${payGrn.payment_due_date})` : ""}.`
            : undefined
        }
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            payGrnMutation.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="pay_amount">Amount (PKR)</Label>
              <Input
                id="pay_amount"
                type="number"
                min="0.01"
                step="0.01"
                max={payGrn?.balance}
                required
                value={payForm.amount}
                onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="pay_date">Date</Label>
              <Input
                id="pay_date"
                type="date"
                required
                value={payForm.payment_date}
                onChange={(e) => setPayForm({ ...payForm, payment_date: e.target.value })}
              />
            </div>
          </div>
          <div>
            <Label htmlFor="pay_account">Paid From</Label>
            <Select
              id="pay_account"
              required
              value={payForm.payment_account_id}
              onChange={(e) => setPayForm({ ...payForm, payment_account_id: e.target.value })}
            >
              <option value="">Select account</option>
              {paymentAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} — {a.name}
                </option>
              ))}
            </Select>
          </div>
          <PaymentModeSection
            idPrefix="grnpay"
            value={payForm}
            onChange={(patch) => setPayForm({ ...payForm, ...patch })}
          />
          <div>
            <Label htmlFor="pay_narration">Narration (optional)</Label>
            <Input
              id="pay_narration"
              value={payForm.narration}
              onChange={(e) => setPayForm({ ...payForm, narration: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setPayGrn(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={payGrnMutation.isPending}>
              Record Payment
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Material Issue Modal ---- */}
      <Modal
        open={issueModalOpen}
        onClose={() => setIssueModalOpen(false)}
        title="New Material Issue"
        description="Issue material to a project/site — reduces stock at the current weighted-average rate."
        className="max-w-2xl"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createIssue.mutate();
          }}
          className="space-y-4"
        >
          {issueError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">{issueError}</p>
          )}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="issue_warehouse">From</Label>
              {/* A warehouse, or a project's own site stock (material a GRN delivered straight to site). */}
              <Select
                id="issue_warehouse"
                required
                value={
                  issueForm.from_site
                    ? `p:${issueForm.project_id}`
                    : issueForm.warehouse_id
                      ? `w:${issueForm.warehouse_id}`
                      : ""
                }
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith("w:")) {
                    setIssueForm({ ...issueForm, from_site: false, warehouse_id: v.slice(2) });
                  } else if (v.startsWith("p:")) {
                    // Site stock can only be used on that same project.
                    setIssueForm({ ...issueForm, from_site: true, warehouse_id: "", project_id: v.slice(2) });
                  } else {
                    setIssueForm({ ...issueForm, from_site: false, warehouse_id: "" });
                  }
                }}
              >
                <option value="">Select warehouse or project</option>
                <optgroup label="Warehouses">
                  {warehouses?.map((w) => (
                    <option key={`w-${w.id}`} value={`w:${w.id}`}>
                      {w.warehouse_code} — {w.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Projects — stock already at site">
                  {projects?.map((p) => (
                    <option key={`p-${p.id}`} value={`p:${p.id}`}>
                      {p.project_name}
                    </option>
                  ))}
                </optgroup>
              </Select>
            </div>
            <div>
              <Label htmlFor="issue_project">Project / Site</Label>
              <Select
                id="issue_project"
                required
                disabled={issueForm.from_site}
                value={issueForm.project_id}
                onChange={(e) => setIssueForm({ ...issueForm, project_id: e.target.value })}
              >
                <option value="">Select project</option>
                {projects?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.project_name}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div>
            <Label htmlFor="issue_reason">Reason</Label>
            <Select
              id="issue_reason"
              value={issueForm.reason}
              onChange={(e) =>
                setIssueForm({ ...issueForm, reason: e.target.value as MaterialIssueReason })
              }
            >
              <option value="Site Consumption">Site Consumption</option>
              <option value="Damaged / Wastage">Damaged / Wastage</option>
            </Select>
          </div>

          <div>
            <Label htmlFor="issue_to">Issued To</Label>
            <Input
              id="issue_to"
              value={issueForm.issued_to}
              onChange={(e) => setIssueForm({ ...issueForm, issued_to: e.target.value })}
              placeholder={
                issueForm.reason === "Damaged / Wastage"
                  ? "e.g. Cement bags damaged during storage"
                  : "e.g. Site Engineer — Block A"
              }
            />
          </div>

          <div className="space-y-2">
            <Label>Materials</Label>
            {issueLines.map((line, i) => {
              const lineMaterial = materials?.find((m) => m.id === Number(line.material_id));
              const available = line.material_id ? issueAvailableQty(line.material_id) : 0;
              const wanted = Number(line.quantity) || 0;
              const short = wanted > available + 1e-9;
              return (
              <div key={i}>
              <div className="flex items-center gap-2">
                <Select
                  value={line.material_id}
                  onChange={(e) => {
                    const next = [...issueLines];
                    next[i] = { ...next[i], material_id: e.target.value };
                    setIssueLines(next);
                  }}
                  className="flex-1"
                >
                  <option value="">Select material</option>
                  {materials?.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.unit_of_measure})
                    </option>
                  ))}
                </Select>
                <Input
                  type="number"
                  placeholder="Qty"
                  value={line.quantity}
                  onChange={(e) => {
                    const next = [...issueLines];
                    next[i] = { ...next[i], quantity: e.target.value };
                    setIssueLines(next);
                  }}
                  className="w-28"
                />
                <button
                  type="button"
                  onClick={() => setIssueLines(issueLines.filter((_, idx) => idx !== i))}
                  className="rounded-md p-1.5 text-slate-400 hover:bg-danger-50 hover:text-danger-500"
                  disabled={issueLines.length === 1}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              {line.material_id && issueFromSelected && issueFromStockLoaded && (
                <p
                  className={`mt-1 text-xs ${
                    short || available <= 0 ? "text-danger-600" : "text-slate-500 dark:text-slate-400"
                  }`}
                >
                  In stock: {available.toLocaleString()} {lineMaterial?.unit_of_measure ?? ""}
                  {short && wanted > 0 && " — not enough to issue this quantity"}
                </p>
              )}
              </div>
              );
            })}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setIssueLines([...issueLines, { material_id: "", quantity: "" }])}
            >
              <Plus className="h-3.5 w-3.5" />
              Add Line
            </Button>
          </div>

          <div>
            <Label htmlFor="issue_narration">Narration</Label>
            <Input
              id="issue_narration"
              value={issueForm.narration}
              onChange={(e) => setIssueForm({ ...issueForm, narration: e.target.value })}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setIssueModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={createIssue.isPending}>
              Save Issue
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Resolve Damaged Issue Modal ---- */}
      <Modal
        open={!!resolveIssue}
        onClose={() => {
          setResolveIssue(null);
          setResolutionNote("");
          setResolveRestock(false);
          setResolveError(null);
        }}
        title={resolveIssue ? `Resolve ${resolveIssue.issue_no}` : "Resolve"}
        description="Record how the vendor made good on this reported damage/wastage — replacement, refund, credit note, etc."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            resolveMutation.mutate();
          }}
          className="space-y-4"
        >
          {resolveError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger-700">{resolveError}</p>
          )}
          <div>
            <Label htmlFor="resolution_note">Resolution</Label>
            <Input
              id="resolution_note"
              value={resolutionNote}
              onChange={(e) => setResolutionNote(e.target.value)}
              placeholder="e.g. Vendor replaced 7 bags free of cost"
            />
          </div>
          <label className="flex items-start gap-2 text-sm text-navy-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={resolveRestock}
              onChange={(e) => setResolveRestock(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
            <span>
              Vendor sent replacement material — add the original quantity back into stock
              {resolveIssue && (
                <span className="block text-xs text-slate-400 dark:text-slate-500">
                  {resolveIssue.lines.map((l) => `${l.material.name} +${l.quantity}`).join(", ")}
                </span>
              )}
            </span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setResolveIssue(null);
                setResolutionNote("");
                setResolveRestock(false);
                setResolveError(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={resolveMutation.isPending}>
              Mark Resolved
            </Button>
          </div>
        </form>
      </Modal>

      {/* ---- Mark Received Modal ---- */}
      <Modal
        open={!!receiveIssue}
        onClose={() => {
          setReceiveIssue(null);
          setReceivedByInput("");
          setReceiveError(null);
        }}
        title={receiveIssue ? `Confirm receipt — ${receiveIssue.issue_no}` : "Confirm receipt"}
        description="Record that this delivery has arrived at site."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            receiveMutation.mutate();
          }}
          className="space-y-4"
        >
          {receiveError && (
            <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger-700">{receiveError}</p>
          )}
          <div>
            <Label htmlFor="received_by">Received by</Label>
            <Input
              id="received_by"
              required
              value={receivedByInput}
              onChange={(e) => setReceivedByInput(e.target.value)}
              placeholder="Name of the person confirming receipt"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setReceiveIssue(null);
                setReceivedByInput("");
                setReceiveError(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={receiveMutation.isPending}>
              Confirm Receipt
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

function LineItemsEditor({
  lines,
  setLines,
  materials,
  showRate,
}: {
  lines: QtyRateLine[];
  setLines: (lines: QtyRateLine[]) => void;
  materials: Material[] | undefined;
  showRate: boolean;
}) {
  return (
    <div className="space-y-2">
      <Label>Materials</Label>
      {lines.map((line, i) => (
        <div key={i} className="flex items-center gap-2">
          <Select
            value={line.material_id}
            onChange={(e) => {
              const next = [...lines];
              next[i] = { ...next[i], material_id: e.target.value };
              setLines(next);
            }}
            className="flex-1"
          >
            <option value="">Select material</option>
            {materials?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.unit_of_measure})
              </option>
            ))}
          </Select>
          <Input
            type="number"
            placeholder="Qty"
            value={line.quantity}
            onChange={(e) => {
              const next = [...lines];
              next[i] = { ...next[i], quantity: e.target.value };
              setLines(next);
            }}
            className="w-24"
          />
          {showRate && (
            <Input
              type="number"
              placeholder="Rate"
              value={line.rate}
              onChange={(e) => {
                const next = [...lines];
                next[i] = { ...next[i], rate: e.target.value };
                setLines(next);
              }}
              className="w-28"
            />
          )}
          <button
            type="button"
            onClick={() => setLines(lines.filter((_, idx) => idx !== i))}
            className="rounded-md p-1.5 text-slate-400 hover:bg-danger-50 hover:text-danger-500"
            disabled={lines.length === 1}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <Button type="button" variant="secondary" size="sm" onClick={() => setLines([...lines, emptyLine()])}>
        <Plus className="h-3.5 w-3.5" />
        Add Line
      </Button>
    </div>
  );
}
