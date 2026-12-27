import { cva } from "class-variance-authority";
import { cn } from "../../lib/utils";
import type { ProjectFloor, Unit, UnitStatus } from "../../types";

const boxVariants = cva(
  "flex min-h-10 min-w-[3rem] flex-col items-center justify-center rounded-md border px-1.5 py-1 text-xs font-semibold shadow-sm transition-transform hover:-translate-y-0.5 hover:shadow-md",
  {
    variants: {
      status: {
        Available: "border-success-500 bg-success-100 text-success-700",
        Booked: "border-warning-500 bg-warning-100 text-warning-700",
        Sold: "border-info-500 bg-info-100 text-info-700",
        "On-Hold": "border-onhold-500 bg-onhold-100 text-onhold-700",
        Cancelled: "border-danger-500 bg-danger-100 text-danger-600 line-through opacity-80",
        Rented: "border-rented-500 bg-rented-100 text-rented-700",
        // Booked or sold to an investor in place of money owed to them.
        Investor: "border-investor-500 bg-investor-100 text-investor-700",
      } satisfies Record<GridStatus, string>,
    },
  },
);

type GridStatus = UnitStatus | "Investor";

/** An investor's unit shows in its own color while it's booked or sold. */
function gridStatus(unit: Unit): GridStatus {
  return unit.investor_booked && unit.status !== "Cancelled" && unit.status !== "Available"
    ? "Investor"
    : unit.status;
}

const legendItems: { status: GridStatus; label: string }[] = [
  { status: "Available", label: "Available" },
  { status: "Booked", label: "Booked" },
  { status: "Sold", label: "Sold" },
  { status: "On-Hold", label: "On-Hold" },
  { status: "Cancelled", label: "Cancelled" },
  { status: "Rented", label: "Rented" },
  { status: "Investor", label: "Investor" },
];

function UnitLabel({ unit }: { unit: Unit }) {
  return (
    <>
      <span>{unit.unit_number}</span>
      {unit.unit_category && (
        <span className="max-w-[7rem] truncate text-[10px] font-normal leading-tight opacity-80">
          {unit.unit_category.name}
        </span>
      )}
    </>
  );
}

function floorSortKey(f: ProjectFloor): number {
  const s = f.floor_no.toLowerCase();
  if (s.includes("lower ground")) return -1;
  if (s.includes("ground")) return 0;
  if (s.includes("mezzanine")) return 0.5;
  const match = s.match(/\d+/);
  if (match) return parseInt(match[0], 10);
  return -2;
}

export function UnitAvailabilityGrid({
  floors,
  units,
  onSelectUnit,
}: {
  floors: ProjectFloor[];
  units: Unit[];
  onSelectUnit: (unit: Unit) => void;
}) {
  const sortedFloors = [...floors].sort((a, b) => floorSortKey(b) - floorSortKey(a));
  const unitsWithoutFloor = units.filter((u) => !u.floor_id);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg bg-slate-50 dark:bg-navy-800/60 px-4 py-2.5">
        {legendItems.map((item) => (
          <div key={item.status} className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
            <span className={cn(boxVariants({ status: item.status }), "h-2.5 min-h-0 w-2.5 min-w-0 rounded-sm p-0 shadow-none")} />
            {item.label}
          </div>
        ))}
      </div>

      {sortedFloors.length === 0 && (
        <p className="py-8 text-center text-sm text-slate-400 dark:text-slate-500">
          No floors defined yet. Add a floor under "Floors / Blocks" first.
        </p>
      )}

      {sortedFloors.length > 0 && (
        <div className="mx-auto max-w-2xl">
          {/* Roof */}
          <div
            className="mx-auto h-0 w-0 border-x-[28px] border-b-[16px] border-x-transparent border-b-slate-300 dark:border-b-navy-700"
            aria-hidden="true"
          />

          {/* Building shell */}
          <div className="border-x-4 border-slate-300 dark:border-navy-700">
            {sortedFloors.map((floor, idx) => {
              const floorUnits = units
                .filter((u) => u.floor_id === floor.id)
                .sort((a, b) => a.unit_number.localeCompare(b.unit_number, undefined, { numeric: true }));
              const availableCount = floorUnits.filter((u) => u.status === "Available").length;

              return (
                <div
                  key={floor.id}
                  className={cn(
                    "flex flex-wrap items-center gap-3 border-t border-slate-200 px-4 py-3 dark:border-navy-800",
                    idx % 2 === 0 ? "bg-slate-50/60 dark:bg-navy-800/30" : "bg-white dark:bg-navy-900",
                  )}
                >
                  <div className="w-20 shrink-0 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    {floor.block ? `${floor.block} · ` : ""}
                    {floor.floor_no}
                  </div>
                  <div className="flex flex-1 flex-wrap gap-2">
                    {floorUnits.length === 0 && (
                      <span className="text-xs text-slate-400 dark:text-slate-500">No units generated for this floor.</span>
                    )}
                    {floorUnits.map((unit) => (
                      <button
                        key={unit.id}
                        onClick={() => onSelectUnit(unit)}
                        title={`${unit.unit_number} · ${unit.unit_category?.name ?? "No category"} · ${unit.status}${unit.investor_booked ? " (Investor)" : ""} · PKR ${Number(unit.total_price).toLocaleString()}`}
                        className={boxVariants({ status: gridStatus(unit) })}
                      >
                        <UnitLabel unit={unit} />
                      </button>
                    ))}
                  </div>
                  {floorUnits.length > 0 && (
                    <div className="shrink-0 text-xs tabular-nums text-slate-400 dark:text-slate-500">
                      {availableCount}/{floorUnits.length}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Ground line */}
          <div className="h-1 rounded-full bg-slate-300 dark:bg-navy-700" />
        </div>
      )}

      {unitsWithoutFloor.length > 0 && (
        <div className="flex items-start gap-4 pt-1">
          <div className="w-24 shrink-0 pt-2 text-xs font-semibold text-slate-500 dark:text-slate-400">Unassigned</div>
          <div className="flex flex-1 flex-wrap gap-2">
            {unitsWithoutFloor.map((unit) => (
              <button
                key={unit.id}
                onClick={() => onSelectUnit(unit)}
                title={`${unit.unit_number} · ${unit.unit_category?.name ?? "No category"} · ${unit.status}${unit.investor_booked ? " (Investor)" : ""}`}
                className={boxVariants({ status: gridStatus(unit) })}
              >
                <UnitLabel unit={unit} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
