import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Handshake, Pencil, Plus, ScrollText, Trash2, Wallet } from "lucide-react";
import { api } from "../../lib/api";
import { Button } from "../ui/Button";
import { Input, Label, Select } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { toast, apiErrorMessage } from "../../lib/toast";
import { confirm } from "../../lib/confirm";
import {
  PaymentModeSection,
  emptyPaymentMode,
  paymentModeLabel,
  paymentModePayload,
} from "../payments/PaymentDetailsFields";
import type { Account, UnitPartnerLog, UnitPartnerShare } from "../../types";

/** A unit partner line as kept in a form. */
export type UnitPartnerLine = { partner_id: string; share_percent: string; investment_amount: string; narration: string };

export const emptyUnitPartnerLine = (): UnitPartnerLine => ({
  partner_id: "",
  share_percent: "",
  investment_amount: "",
  narration: "",
});

export const unitPartnersPayload = (lines: UnitPartnerLine[]) =>
  lines
    .filter((l) => l.partner_id)
    .map((l) => ({
      partner_id: Number(l.partner_id),
      share_percent: Number(l.share_percent) || 0,
      investment_amount: Number(l.investment_amount) || 0,
      narration: l.narration.trim() || null,
    }));

type PartnerOption = { id: number; partner_code: string; name: string };

const pkr = (n: number) => `PKR ${Number(n).toLocaleString()}`;
const todayIso = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

function usePartnerOptions(enabled: boolean) {
  return useQuery({
    queryKey: ["unit-partner-options"],
    queryFn: async () => (await api.get<PartnerOption[]>("/unit-partners/partners")).data,
    enabled,
  });
}

/** Partner + share % (+ investment, note) lines — used on New Booking and in the edit modal. */
export function UnitPartnerLinesField({
  lines,
  onChange,
  idPrefix = "up",
  showDetails = false,
}: {
  lines: UnitPartnerLine[];
  onChange: (lines: UnitPartnerLine[]) => void;
  idPrefix?: string;
  showDetails?: boolean;
}) {
  const { data: partners } = usePartnerOptions(true);
  const total = lines.reduce((s, l) => s + (Number(l.share_percent) || 0), 0);
  const update = (i: number, patch: Partial<UnitPartnerLine>) =>
    onChange(lines.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  return (
    <div className="space-y-2">
      {lines.map((l, i) => (
        <div key={i} className="space-y-2 rounded-lg border border-slate-200 p-2.5 dark:border-navy-700">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Label htmlFor={`${idPrefix}_partner_${i}`}>Partner</Label>
              <Select
                id={`${idPrefix}_partner_${i}`}
                required
                value={l.partner_id}
                onChange={(e) => update(i, { partner_id: e.target.value })}
              >
                <option value="">Select partner</option>
                {partners?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.partner_code})
                  </option>
                ))}
              </Select>
            </div>
            <div className="w-28">
              <Label htmlFor={`${idPrefix}_pct_${i}`}>Share %</Label>
              <Input
                id={`${idPrefix}_pct_${i}`}
                type="number"
                step="0.01"
                min="0.01"
                max="100"
                required
                value={l.share_percent}
                onChange={(e) => update(i, { share_percent: e.target.value })}
              />
            </div>
            <button
              type="button"
              onClick={() => onChange(lines.filter((_, idx) => idx !== i))}
              className="mb-1.5 rounded-md p-1.5 text-slate-400 hover:bg-danger-50 hover:text-danger-500"
              aria-label="Remove partner"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          {showDetails && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label htmlFor={`${idPrefix}_inv_${i}`}>Invested (PKR, optional)</Label>
                <Input
                  id={`${idPrefix}_inv_${i}`}
                  type="number"
                  min="0"
                  value={l.investment_amount}
                  onChange={(e) => update(i, { investment_amount: e.target.value })}
                />
              </div>
              <div>
                <Label htmlFor={`${idPrefix}_note_${i}`}>Note (optional)</Label>
                <Input
                  id={`${idPrefix}_note_${i}`}
                  value={l.narration}
                  onChange={(e) => update(i, { narration: e.target.value })}
                />
              </div>
            </div>
          )}
        </div>
      ))}
      <div className="flex items-center justify-between">
        <Button type="button" size="sm" variant="secondary" onClick={() => onChange([...lines, emptyUnitPartnerLine()])}>
          <Plus className="h-3.5 w-3.5" />
          Add Unit Partner
        </Button>
        {lines.length > 0 && (
          <span className={`text-xs ${total > 100 ? "text-danger-600" : "text-slate-400"}`}>
            Total {total.toLocaleString()}% of every payment on this unit
          </span>
        )}
      </div>
    </div>
  );
}

/** The booking detail's Unit Partners section: who owns a share of this unit,
 * what they've earned from customer payments, payouts and their log. */
export function UnitPartnersSection({ bookingId, readOnly }: { bookingId: number; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const { data: shares } = useQuery({
    queryKey: ["unit-partners", "booking", bookingId],
    queryFn: async () => (await api.get<UnitPartnerShare[]>("/unit-partners/", { params: { booking_id: bookingId } })).data,
  });

  const [editOpen, setEditOpen] = React.useState(false);
  const [editLines, setEditLines] = React.useState<UnitPartnerLine[]>([]);
  const [editError, setEditError] = React.useState<string | null>(null);
  const [logShareId, setLogShareId] = React.useState<number | null>(null);
  const [payShare, setPayShare] = React.useState<UnitPartnerShare | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["unit-partners"] });

  const openEdit = () => {
    setEditLines(
      (shares ?? []).map((s) => ({
        partner_id: String(s.partner_id),
        share_percent: String(s.share_percent),
        investment_amount: s.investment_amount ? String(s.investment_amount) : "",
        narration: s.narration ?? "",
      })),
    );
    setEditError(null);
    setEditOpen(true);
  };

  const saveShares = useMutation({
    mutationFn: async () => api.put(`/unit-partners/bookings/${bookingId}`, unitPartnersPayload(editLines)),
    onSuccess: () => {
      refresh();
      setEditOpen(false);
      toast.success("Unit partners saved.");
    },
    onError: (err: unknown) => setEditError(apiErrorMessage(err, "Failed to save unit partners.")),
  });

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          <Handshake className="h-3.5 w-3.5" />
          Unit Partners
        </p>
        {!readOnly && (
          <Button size="sm" variant="secondary" onClick={openEdit}>
            <Pencil className="h-3.5 w-3.5" />
            {shares?.length ? "Edit Partners" : "Add Partner"}
          </Button>
        )}
      </div>
      {!shares?.length ? (
        <p className="text-xs text-slate-400 dark:text-slate-500">
          No partner in this unit — add one if an investor owns a share of it; they get their % of every payment.
        </p>
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-navy-700">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-navy-800/60 dark:text-slate-400">
              <tr>
                <th className="px-3 py-2 font-medium">Partner</th>
                <th className="px-3 py-2 text-right font-medium">Share</th>
                <th className="px-3 py-2 text-right font-medium">Earned</th>
                <th className="px-3 py-2 text-right font-medium">Paid</th>
                <th className="px-3 py-2 text-right font-medium">Balance</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
              {shares.map((s) => (
                <tr key={s.id}>
                  <td className="px-3 py-2 text-navy-900 dark:text-slate-100">
                    {s.partner_name}
                    {s.investment_amount > 0 && (
                      <div className="text-xs text-slate-400">Invested {pkr(s.investment_amount)}</div>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">{s.share_percent}%</td>
                  <td className="px-3 py-2 text-right">{pkr(s.earned)}</td>
                  <td className="px-3 py-2 text-right">{pkr(s.paid)}</td>
                  <td className={`px-3 py-2 text-right font-medium ${s.balance > 0 ? "text-warning-700" : ""}`}>
                    {pkr(s.balance)}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        title="Log"
                        onClick={() => setLogShareId(s.id)}
                        className="rounded-md p-1.5 text-slate-400 hover:bg-brand-50 hover:text-brand-600"
                      >
                        <ScrollText className="h-3.5 w-3.5" />
                      </button>
                      {!readOnly && s.balance > 0 && (
                        <button
                          type="button"
                          title="Pay partner"
                          onClick={() => setPayShare(s)}
                          className="rounded-md p-1.5 text-slate-400 hover:bg-brand-50 hover:text-brand-600"
                        >
                          <Wallet className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Unit Partners"
        description="Partners who own a share of this unit. Each gets their % of every customer payment on it (cheques once cleared)."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveShares.mutate();
          }}
          className="space-y-4"
        >
          {editError && <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">{editError}</p>}
          <UnitPartnerLinesField lines={editLines} onChange={setEditLines} idPrefix="eup" showDetails />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saveShares.isPending}>
              Save
            </Button>
          </div>
        </form>
      </Modal>

      <UnitPartnerLogModal shareId={logShareId} onClose={() => setLogShareId(null)} readOnly={readOnly} />
      <UnitPartnerPayModal share={payShare} onClose={() => setPayShare(null)} />
    </div>
  );
}

export function UnitPartnerLogModal({
  shareId,
  onClose,
  readOnly = false,
}: {
  shareId: number | null;
  onClose: () => void;
  readOnly?: boolean;
}) {
  const queryClient = useQueryClient();
  const { data: log } = useQuery({
    queryKey: ["unit-partners", "log", shareId],
    queryFn: async () => (await api.get<UnitPartnerLog>(`/unit-partners/${shareId}/log`)).data,
    enabled: shareId !== null,
  });

  const deletePayout = useMutation({
    mutationFn: async (id: number) => api.delete(`/unit-partners/payouts/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["unit-partners"] }),
    onError: (err: unknown) => toast.error(apiErrorMessage(err, "Failed to delete payout.")),
  });

  const s = log?.share;
  return (
    <Modal
      open={shareId !== null}
      onClose={onClose}
      title={s ? `${s.partner_name} — ${s.unit_number} log` : "Unit partner log"}
      description={s ? `${s.booking_ref_no} · ${s.project_name} · ${s.allottee_name} · ${s.share_percent}% share` : undefined}
    >
      {!log ? (
        <p className="text-sm text-slate-400">Loading...</p>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-3 gap-3 text-sm">
            <div>
              <p className="text-xs text-slate-400">Earned</p>
              <p className="font-medium">{pkr(log.share.earned)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Paid</p>
              <p className="font-medium">{pkr(log.share.paid)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Balance</p>
              <p className="font-medium text-warning-700">{pkr(log.share.balance)}</p>
            </div>
          </div>
          {log.share.pending_cheques_total > 0 && (
            <p className="text-xs text-slate-500">
              {pkr(log.share.pending_cheques_total)} in cheques is still waiting to clear — their share counts once they do.
            </p>
          )}

          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Customer payments</p>
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-1.5 font-medium">Receipt</th>
                  <th className="py-1.5 font-medium">Date</th>
                  <th className="py-1.5 text-right font-medium">Amount</th>
                  <th className="py-1.5 text-right font-medium">Partner's share</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                {log.receipts.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-3 text-center text-xs text-slate-400">
                      No payments received yet.
                    </td>
                  </tr>
                )}
                {log.receipts.map((r) => (
                  <tr key={r.receipt_id} className={r.counted ? "" : "text-slate-400"}>
                    <td className="py-1.5 font-mono text-xs">{r.receipt_no}</td>
                    <td className="py-1.5">{r.receipt_date}</td>
                    <td className="py-1.5 text-right">
                      {pkr(r.amount)}
                      {r.cheque_status && r.cheque_status !== "Cleared" && (
                        <div className="text-[11px]">Cheque {r.cheque_status}</div>
                      )}
                    </td>
                    <td className="py-1.5 text-right font-medium">{r.counted ? pkr(r.share_amount) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Payouts to partner</p>
            <table className="w-full text-left text-sm">
              <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                {log.payouts.length === 0 && (
                  <tr>
                    <td className="py-3 text-center text-xs text-slate-400">Nothing paid yet.</td>
                  </tr>
                )}
                {log.payouts.map((p) => (
                  <tr key={p.id}>
                    <td className="py-1.5 font-mono text-xs">{p.payout_no}</td>
                    <td className="py-1.5">{p.payout_date}</td>
                    <td className="py-1.5 text-xs text-slate-500">
                      {p.credit_account.name}
                      {paymentModeLabel(p) ? ` · ${paymentModeLabel(p)}` : ""}
                      {p.narration ? ` · ${p.narration}` : ""}
                    </td>
                    <td className="py-1.5 text-right font-medium">{pkr(p.amount)}</td>
                    <td className="w-8 py-1.5 text-right">
                      {!readOnly && (
                        <button
                          type="button"
                          title="Delete payout"
                          onClick={async () => {
                            const ok = await confirm(`Delete payout "${p.payout_no}"? Its voucher is removed too.`, {
                              danger: true,
                              confirmLabel: "Delete",
                            });
                            if (ok) deletePayout.mutate(p.id);
                          }}
                          className="rounded-md p-1 text-slate-400 hover:bg-danger-50 hover:text-danger-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}

export function UnitPartnerPayModal({ share, onClose }: { share: UnitPartnerShare | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = React.useState({
    payout_date: todayIso(),
    amount: "",
    credit_account_id: "",
    narration: "",
    ...emptyPaymentMode(),
  });
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (share) {
      setForm({
        payout_date: todayIso(),
        amount: String(share.balance),
        credit_account_id: "",
        narration: "",
        ...emptyPaymentMode(),
      });
      setError(null);
    }
  }, [share]);

  const { data: accounts } = useQuery({
    queryKey: ["accounts"],
    queryFn: async () => (await api.get<Account[]>("/accounts/")).data,
    enabled: !!share,
  });
  const cashBank = accounts?.filter((a) => a.nature === "Asset" && !a.is_control) ?? [];

  const pay = useMutation({
    mutationFn: async () =>
      api.post("/unit-partners/payouts", {
        payout_date: form.payout_date,
        share_id: share!.id,
        credit_account_id: Number(form.credit_account_id),
        amount: Number(form.amount),
        narration: form.narration.trim() || null,
        ...paymentModePayload(form),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["unit-partners"] });
      toast.success(`Paid ${share?.partner_name}.`);
      onClose();
    },
    onError: (err: unknown) => setError(apiErrorMessage(err, "Failed to record payout.")),
  });

  return (
    <Modal
      open={!!share}
      onClose={onClose}
      title={share ? `Pay ${share.partner_name}` : "Pay unit partner"}
      description={share ? `${share.booking_ref_no} · ${share.unit_number} — owed ${pkr(share.balance)}` : undefined}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          pay.mutate();
        }}
        className="space-y-4"
      >
        {error && <p className="rounded-lg bg-danger-50 px-3 py-2 text-xs text-danger-700">{error}</p>}
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label htmlFor="upp_amount">Amount</Label>
            <Input
              id="upp_amount"
              type="number"
              min="1"
              max={share?.balance}
              step="0.01"
              required
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="upp_date">Date</Label>
            <Input
              id="upp_date"
              type="date"
              required
              value={form.payout_date}
              onChange={(e) => setForm({ ...form, payout_date: e.target.value })}
            />
          </div>
        </div>
        <div>
          <Label htmlFor="upp_account">Paid From</Label>
          <Select
            id="upp_account"
            required
            value={form.credit_account_id}
            onChange={(e) => setForm({ ...form, credit_account_id: e.target.value })}
          >
            <option value="">Select account</option>
            {cashBank.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </div>
        <PaymentModeSection idPrefix="upp" value={form} onChange={(patch) => setForm({ ...form, ...patch })} />
        <div>
          <Label htmlFor="upp_narration">Narration</Label>
          <Input
            id="upp_narration"
            value={form.narration}
            onChange={(e) => setForm({ ...form, narration: e.target.value })}
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pay.isPending}>
            Record Payout
          </Button>
        </div>
      </form>
    </Modal>
  );
}
