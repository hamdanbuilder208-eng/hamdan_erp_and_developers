import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { ScrollText, Wallet } from "lucide-react";
import { api } from "../../lib/api";
import { Card } from "../ui/Card";
import { UnitPartnerLogModal, UnitPartnerPayModal } from "./UnitPartners";
import type { UnitPartnerShare } from "../../types";

const pkr = (n: number) => `PKR ${Number(n).toLocaleString()}`;

/** On the Partners page: the units this partner owns a share of (set from the
 * booking), separate from their whole-project shares. */
export function PartnerUnitShares({ partnerId }: { partnerId: number | null }) {
  const [logShareId, setLogShareId] = React.useState<number | null>(null);
  const [payShare, setPayShare] = React.useState<UnitPartnerShare | null>(null);
  const { data: shares } = useQuery({
    queryKey: ["unit-partners", "partner", partnerId],
    queryFn: async () => (await api.get<UnitPartnerShare[]>("/unit-partners/", { params: { partner_id: partnerId } })).data,
    enabled: !!partnerId,
  });

  if (!shares?.length) return null;
  const totals = shares.reduce(
    (t, s) => ({ earned: t.earned + s.earned, paid: t.paid + s.paid, balance: t.balance + s.balance }),
    { earned: 0, paid: 0, balance: 0 },
  );

  return (
    <Card className="overflow-hidden">
      <div className="border-b border-slate-100 px-4 py-3 dark:border-navy-800">
        <p className="text-sm font-medium text-navy-900 dark:text-slate-100">Unit Shares</p>
        <p className="text-xs text-slate-400 dark:text-slate-500">
          Single units this partner owns a share of — their % of every customer payment on that unit. Set from the
          booking.
        </p>
      </div>
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-navy-800/60 dark:text-slate-400">
          <tr>
            <th className="px-4 py-2 font-medium">Unit</th>
            <th className="px-4 py-2 text-right font-medium">Share</th>
            <th className="px-4 py-2 text-right font-medium">Earned</th>
            <th className="px-4 py-2 text-right font-medium">Paid</th>
            <th className="px-4 py-2 text-right font-medium">Balance</th>
            <th className="px-4 py-2" />
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
          {shares.map((s) => (
            <tr key={s.id}>
              <td className="px-4 py-2 text-navy-900 dark:text-slate-100">
                {s.project_name} · {s.unit_number}
                <div className="text-xs text-slate-400">
                  {s.booking_ref_no} · {s.allottee_name}
                  {s.booking_status === "Cancelled" ? " · Cancelled" : ""}
                </div>
              </td>
              <td className="px-4 py-2 text-right">{s.share_percent}%</td>
              <td className="px-4 py-2 text-right">{pkr(s.earned)}</td>
              <td className="px-4 py-2 text-right">{pkr(s.paid)}</td>
              <td className={`px-4 py-2 text-right font-medium ${s.balance > 0 ? "text-warning-700" : ""}`}>
                {pkr(s.balance)}
              </td>
              <td className="px-4 py-2">
                <div className="flex justify-end gap-1">
                  <button
                    type="button"
                    title="Log"
                    onClick={() => setLogShareId(s.id)}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-brand-50 hover:text-brand-600"
                  >
                    <ScrollText className="h-3.5 w-3.5" />
                  </button>
                  {s.balance > 0 && (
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
        {shares.length > 1 && (
          <tfoot className="border-t border-slate-200 font-medium dark:border-navy-700">
            <tr>
              <td className="px-4 py-2" colSpan={2}>
                Total
              </td>
              <td className="px-4 py-2 text-right">{pkr(totals.earned)}</td>
              <td className="px-4 py-2 text-right">{pkr(totals.paid)}</td>
              <td className="px-4 py-2 text-right">{pkr(totals.balance)}</td>
              <td />
            </tr>
          </tfoot>
        )}
      </table>
      <UnitPartnerLogModal shareId={logShareId} onClose={() => setLogShareId(null)} />
      <UnitPartnerPayModal share={payShare} onClose={() => setPayShare(null)} />
    </Card>
  );
}
