from datetime import date

from dateutil.relativedelta import relativedelta
from sqlalchemy.orm import Session, joinedload

from app.core.sequences import next_sequence_number
from app.models.account import Account
from app.models.booking import (
    Booking,
    BookingExtraCharge,
    BookingInstallmentPlan,
    BookingStatus,
    BookingTransfer,
    PaymentScheduleLine,
    ScheduleFrequency,
    charge_reason_label,
)
from app.models.commission_payout import CommissionPayout
from app.models.receipt import Receipt
from app.models.refund import Refund
from app.models.unit import Unit, UnitStatus
from app.models.voucher import Voucher, VoucherLine, VoucherType
from app.schemas.booking import (
    BookingCreate,
    BookingTransferCreate,
    BookingUpdate,
    ExtraChargeCreate,
    InstallmentPlanCreate,
)

_FREQUENCY_MONTHS = {
    ScheduleFrequency.MONTHLY: 1,
    ScheduleFrequency.QUARTERLY: 3,
    ScheduleFrequency.HALF_YEARLY: 6,
    ScheduleFrequency.YEARLY: 12,
}

RECEIVABLE_ACCOUNT_CODE = "1030"
UNIT_SALES_ACCOUNT_CODE = "4010"


def _next_booking_ref_no(db: Session) -> str:
    return next_sequence_number(db, Booking.booking_ref_no, "BKG-", 5)


def _next_journal_voucher_no(db: Session) -> str:
    return next_sequence_number(db, Voucher.voucher_no, "JV-", 5)


def _load_query(db: Session):
    return db.query(Booking).options(
        joinedload(Booking.project),
        joinedload(Booking.unit),
        joinedload(Booking.allottee),
        joinedload(Booking.booking_agent),
        joinedload(Booking.installment_plans),
        joinedload(Booking.extra_charges),
        joinedload(Booking.schedule_lines),
    )


def list_bookings(
    db: Session,
    project_id: int | None = None,
    allottee_id: int | None = None,
    status: str | None = None,
) -> list[Booking]:
    query = _load_query(db)
    if project_id is not None:
        query = query.filter(Booking.project_id == project_id)
    if allottee_id is not None:
        query = query.filter(Booking.allottee_id == allottee_id)
    if status is not None:
        query = query.filter(Booking.status == status)
    return query.order_by(Booking.id.desc()).all()


def get_booking(db: Session, booking_id: int) -> Booking | None:
    return _load_query(db).filter(Booking.id == booking_id).first()


def _add_extra_charge(db: Session, db_booking: Booking, charge_in: ExtraChargeCreate) -> BookingExtraCharge:
    """Posts one extra-charge line: its own one-off schedule line, its own
    revenue-recognition voucher (kept separate from the booking's own so it
    can be added and reversed independently), and bumps total_price. Used
    both at booking creation and for charges added later (see add_extra_charge)."""
    reason_label = charge_reason_label(charge_in.reason, charge_in.custom_reason)
    schedule_line = PaymentScheduleLine(
        booking_id=db_booking.id,
        installment_no=0,
        label=f"Extra Charges — {reason_label}",
        due_date=charge_in.charge_date,
        amount=charge_in.amount,
    )
    db.add(schedule_line)
    db.flush()

    voucher = None
    receivable_account = db.query(Account).filter(Account.code == RECEIVABLE_ACCOUNT_CODE).first()
    revenue_account = db.query(Account).filter(Account.code == UNIT_SALES_ACCOUNT_CODE).first()
    if receivable_account and revenue_account:
        voucher = Voucher(
            voucher_no=_next_journal_voucher_no(db),
            voucher_type=VoucherType.JOURNAL,
            voucher_date=charge_in.charge_date,
            project_id=db_booking.project_id,
            narration=f"Extra charge ({reason_label}) on booking {db_booking.booking_ref_no}",
        )
        db.add(voucher)
        db.flush()
        db.add(
            VoucherLine(
                voucher_id=voucher.id,
                account_id=receivable_account.id,
                debit=charge_in.amount,
                credit=0,
                narration=f"Extra charge ({reason_label}) — {db_booking.booking_ref_no}",
            )
        )
        db.add(
            VoucherLine(
                voucher_id=voucher.id,
                account_id=revenue_account.id,
                debit=0,
                credit=charge_in.amount,
                narration=f"Extra charge ({reason_label}) — {db_booking.booking_ref_no}",
            )
        )

    db_charge = BookingExtraCharge(
        booking_id=db_booking.id,
        schedule_line_id=schedule_line.id,
        voucher_id=voucher.id if voucher else None,
        reason=charge_in.reason,
        custom_reason=charge_in.custom_reason,
        amount=charge_in.amount,
        charge_date=charge_in.charge_date,
        narration=charge_in.narration,
    )
    db.add(db_charge)
    db_booking.total_price = float(db_booking.total_price) + charge_in.amount
    db.flush()
    return db_charge


def get_extra_charge(db: Session, charge_id: int) -> BookingExtraCharge | None:
    return db.query(BookingExtraCharge).filter(BookingExtraCharge.id == charge_id).first()


def add_extra_charge(db: Session, db_booking: Booking, charge_in: ExtraChargeCreate) -> Booking:
    if db_booking.status == BookingStatus.CANCELLED:
        raise ValueError("Cannot add a charge to a cancelled booking")
    _add_extra_charge(db, db_booking, charge_in)
    sync_unit_sold(db, db_booking)  # a new charge means it's no longer fully paid
    db.commit()
    return get_booking(db, db_booking.id)


def update_extra_charge(db: Session, db_charge: BookingExtraCharge, charge_in: ExtraChargeCreate) -> Booking:
    """Corrects an extra charge (what it's for, amount, date, note) and keeps
    everything it posted in step: its schedule line, its revenue voucher and
    the booking's total price."""
    booking = db.query(Booking).filter(Booking.id == db_charge.booking_id).first()
    if booking and booking.status == BookingStatus.CANCELLED:
        raise ValueError("Cannot edit a charge on a cancelled booking")

    schedule_line = (
        db.query(PaymentScheduleLine).filter(PaymentScheduleLine.id == db_charge.schedule_line_id).first()
    )
    if schedule_line and charge_in.amount < float(schedule_line.paid_amount):
        raise ValueError(
            f"PKR {float(schedule_line.paid_amount):,.0f} has already been received against this charge — "
            "the amount can't be set lower than that."
        )

    reason_label = charge_reason_label(charge_in.reason, charge_in.custom_reason)
    amount_change = charge_in.amount - float(db_charge.amount)

    db_charge.reason = charge_in.reason
    db_charge.custom_reason = charge_in.custom_reason
    db_charge.amount = charge_in.amount
    db_charge.charge_date = charge_in.charge_date
    db_charge.narration = charge_in.narration

    if schedule_line:
        schedule_line.label = f"Extra Charges — {reason_label}"
        schedule_line.due_date = charge_in.charge_date
        schedule_line.amount = charge_in.amount

    if db_charge.voucher_id:
        voucher = db.query(Voucher).filter(Voucher.id == db_charge.voucher_id).first()
        if voucher:
            ref = booking.booking_ref_no if booking else ""
            voucher.voucher_date = charge_in.charge_date
            voucher.narration = f"Extra charge ({reason_label}) on booking {ref}"
            for line in db.query(VoucherLine).filter(VoucherLine.voucher_id == voucher.id):
                if float(line.debit) > 0:
                    line.debit = charge_in.amount
                else:
                    line.credit = charge_in.amount
                line.narration = f"Extra charge ({reason_label}) — {ref}"

    if booking:
        booking.total_price = float(booking.total_price) + amount_change
        db.flush()
        sync_unit_sold(db, booking)
    db.commit()
    return get_booking(db, db_charge.booking_id)


def delete_extra_charge(db: Session, db_charge: BookingExtraCharge) -> None:
    schedule_line = (
        db.query(PaymentScheduleLine).filter(PaymentScheduleLine.id == db_charge.schedule_line_id).first()
    )
    if schedule_line and float(schedule_line.paid_amount) > 0:
        raise ValueError(
            "This charge has already been partly or fully paid and cannot be removed — "
            "reverse the receipt against it first."
        )

    booking = db.query(Booking).filter(Booking.id == db_charge.booking_id).first()
    if booking:
        booking.total_price = float(booking.total_price) - float(db_charge.amount)

    voucher_id = db_charge.voucher_id
    db.delete(db_charge)
    db.flush()
    if schedule_line:
        db.delete(schedule_line)
    if voucher_id:
        voucher = db.query(Voucher).filter(Voucher.id == voucher_id).first()
        if voucher:
            db.delete(voucher)
    if booking:
        sync_unit_sold(db, booking)  # removing an unpaid charge may complete it
    db.commit()


def _add_installment_plan_lines(
    db: Session, booking_id: int, plan_in: InstallmentPlanCreate, installment_seq: int
) -> int:
    """Creates one BookingInstallmentPlan + its PaymentScheduleLines, evenly
    splitting total_amount across no_of_installments (remainder on the last
    one). installment_seq is the running installment number across every plan
    on this booking so far — returns it advanced past the lines just added."""
    db_plan = BookingInstallmentPlan(
        booking_id=booking_id,
        label=plan_in.label,
        frequency=plan_in.frequency,
        no_of_installments=plan_in.no_of_installments,
        total_amount=plan_in.total_amount,
        start_date=plan_in.start_date,
    )
    db.add(db_plan)
    db.flush()

    month_step = _FREQUENCY_MONTHS[plan_in.frequency]
    base_amount = round(plan_in.total_amount / plan_in.no_of_installments, 2)
    allocated = 0.0
    for i in range(1, plan_in.no_of_installments + 1):
        amount = base_amount
        if i == plan_in.no_of_installments:
            amount = round(plan_in.total_amount - allocated, 2)
        allocated += amount
        installment_seq += 1
        due_date = plan_in.start_date + relativedelta(months=month_step * (i - 1))
        db.add(
            PaymentScheduleLine(
                booking_id=booking_id,
                installment_plan_id=db_plan.id,
                installment_no=installment_seq,
                label=f"{plan_in.label} {i}",
                due_date=due_date,
                amount=amount,
            )
        )
    return installment_seq


def add_installment_plan(db: Session, booking: Booking, plan_in: InstallmentPlanCreate) -> Booking:
    """Attaches a new installment plan to a booking that already exists —
    e.g. one created with no plan yet (down payment only), now getting one
    set up from the Receipts screen once the client decides how to pay the
    rest. Rejects a plan that would schedule more than what's still
    unaccounted for across the booking's existing schedule lines."""
    already_scheduled = sum(float(line.amount) for line in booking.schedule_lines)
    remaining = float(booking.total_price) - already_scheduled
    if round(plan_in.total_amount, 2) > round(remaining, 2) + 0.01:
        raise ValueError(
            f"Plan amount PKR {plan_in.total_amount:,.2f} exceeds the PKR {remaining:,.2f} "
            "still unscheduled on this booking."
        )

    installment_seq = max((line.installment_no for line in booking.schedule_lines), default=0)
    _add_installment_plan_lines(db, booking.id, plan_in, installment_seq)
    db.commit()
    return get_booking(db, booking.id)


def _ensure_no_active_booking(db: Session, unit: Unit) -> None:
    active = (
        db.query(Booking)
        .filter(Booking.unit_id == unit.id, Booking.status != BookingStatus.CANCELLED)
        .first()
    )
    if active:
        raise ValueError(
            f"Unit {unit.unit_number} already has an active booking ({active.booking_ref_no})."
        )


def create_booking(db: Session, booking_in: BookingCreate) -> Booking:
    unit = db.query(Unit).filter(Unit.id == booking_in.unit_id).first()
    if not unit:
        raise ValueError("Unit not found")
    # A "Cancelled" unit's booking was cancelled, so it can be sold again —
    # the old cancelled booking just stays on record.
    if unit.status not in (UnitStatus.AVAILABLE, UnitStatus.CANCELLED):
        raise ValueError(f"Unit is not available (current status: {unit.status.value})")
    _ensure_no_active_booking(db, unit)

    # Extra charges are posted separately below (each its own line + voucher)
    # and layered on top, so they don't factor into the installment-plan math.
    base_price = float(unit.total_price) - booking_in.discount

    if booking_in.one_shot:
        if booking_in.installment_plans:
            raise ValueError("A one-shot (full payment) booking cannot have installment plans.")
        if round(booking_in.down_payment_amount, 2) != round(base_price, 2):
            raise ValueError(
                f"A one-shot booking must be paid in full: PKR {base_price:,.2f}, "
                f"not PKR {booking_in.down_payment_amount:,.2f}."
            )

    db_booking = Booking(
        booking_ref_no=_next_booking_ref_no(db),
        booking_date=booking_in.booking_date,
        project_id=booking_in.project_id,
        unit_id=booking_in.unit_id,
        allottee_id=booking_in.allottee_id,
        status=BookingStatus.BOOKED,
        status_date=booking_in.status_date,
        discount=booking_in.discount,
        total_price=base_price,
        remarks=booking_in.remarks,
        booking_agent_id=booking_in.booking_agent_id,
        agent_commission_percent=booking_in.agent_commission_percent,
        agent_commission_amount=booking_in.agent_commission_amount,
        down_payment_amount=booking_in.down_payment_amount,
        for_investor=booking_in.for_investor,
    )
    db.add(db_booking)
    db.flush()

    if booking_in.down_payment_amount > 0:
        db.add(
            PaymentScheduleLine(
                booking_id=db_booking.id,
                installment_no=0,
                label="Full Payment" if booking_in.one_shot else "Down Payment",
                due_date=booking_in.down_payment_date or booking_in.booking_date,
                amount=booking_in.down_payment_amount,
            )
        )

    remaining = base_price - booking_in.down_payment_amount
    plans_total = sum(plan.total_amount for plan in booking_in.installment_plans)
    if booking_in.installment_plans and round(plans_total, 2) != round(remaining, 2):
        raise ValueError(
            f"Installment plans total PKR {plans_total:,.2f} but PKR {remaining:,.2f} remains "
            "after the down payment — they must add up to the same amount."
        )

    installment_seq = 0
    for plan_in in booking_in.installment_plans:
        installment_seq = _add_installment_plan_lines(db, db_booking.id, plan_in, installment_seq)

    unit.status = UnitStatus.BOOKED

    receivable_account = db.query(Account).filter(Account.code == RECEIVABLE_ACCOUNT_CODE).first()
    revenue_account = db.query(Account).filter(Account.code == UNIT_SALES_ACCOUNT_CODE).first()
    if receivable_account and revenue_account and base_price > 0:
        voucher = Voucher(
            voucher_no=_next_journal_voucher_no(db),
            voucher_type=VoucherType.JOURNAL,
            voucher_date=booking_in.booking_date,
            project_id=booking_in.project_id,
            narration=f"Revenue recognized on booking {db_booking.booking_ref_no}",
        )
        db.add(voucher)
        db.flush()
        db.add(
            VoucherLine(
                voucher_id=voucher.id,
                account_id=receivable_account.id,
                debit=base_price,
                credit=0,
                narration=f"Receivable for {db_booking.booking_ref_no}",
            )
        )
        db.add(
            VoucherLine(
                voucher_id=voucher.id,
                account_id=revenue_account.id,
                debit=0,
                credit=base_price,
                narration=f"Sale of {unit.unit_number}",
            )
        )
        db_booking.revenue_voucher_id = voucher.id

    for charge_in in booking_in.extra_charges:
        _add_extra_charge(db, db_booking, charge_in)

    if booking_in.unit_partners:
        from app.crud import unit_partner as unit_partner_crud

        unit_partner_crud.set_shares(db, db_booking, booking_in.unit_partners, commit=False)

    db.commit()
    return get_booking(db, db_booking.id)


def update_booking(db: Session, db_booking: Booking, booking_in: BookingUpdate) -> Booking:
    """Fixes a booking entered wrong: date, price/discount, narration and the
    payment schedule (amounts, due dates, labels; add or remove lines).
    Anything already received stays protected — a line can't drop below what
    was paid on it, and a line with receipts against it can't be removed.
    The sale voucher follows the new price and date; extra charges (each with
    their own line and voucher) are left as they are."""
    from app.models.receipt import ReceiptAllocation

    if db_booking.status == BookingStatus.CANCELLED:
        raise ValueError("A cancelled booking can't be edited")

    extra_line_ids = {c.schedule_line_id for c in db_booking.extra_charges}
    extras_total = sum(float(c.amount) for c in db_booking.extra_charges)
    existing = {l.id: l for l in db_booking.schedule_lines if l.id not in extra_line_ids}

    base_price = round(booking_in.unit_price - booking_in.discount, 2)
    lines_total = round(sum(l.amount for l in booking_in.schedule_lines), 2)
    if lines_total > base_price + 0.01:
        raise ValueError(
            f"The schedule adds up to PKR {lines_total:,.0f}, more than the price after discount "
            f"(PKR {base_price:,.0f})."
        )

    kept_ids = set()
    for line_in in booking_in.schedule_lines:
        if line_in.id is None:
            continue
        if line_in.id not in existing:
            raise ValueError("One of the schedule lines doesn't belong to this booking")
        kept_ids.add(line_in.id)

    # Lines removed from the schedule.
    for line_id, line in existing.items():
        if line_id in kept_ids:
            continue
        has_receipts = (
            float(line.paid_amount) > 0
            or db.query(ReceiptAllocation).filter(ReceiptAllocation.schedule_line_id == line_id).first()
        )
        if has_receipts:
            raise ValueError(
                f'"{line.label}" ({line.due_date}) has payments received against it and can\'t be removed.'
            )
        db.delete(line)

    next_no = max((l.installment_no for l in db_booking.schedule_lines), default=0)
    for line_in in booking_in.schedule_lines:
        if line_in.id is None:
            next_no += 1
            db.add(
                PaymentScheduleLine(
                    booking_id=db_booking.id,
                    installment_no=next_no,
                    label=line_in.label[:50],
                    due_date=line_in.due_date,
                    amount=line_in.amount,
                )
            )
            continue
        line = existing[line_in.id]
        paid = float(line.paid_amount)
        if line_in.amount < paid - 0.01:
            raise ValueError(
                f'PKR {paid:,.0f} has already been received on "{line.label}" — '
                "its amount can't be set lower than that."
            )
        line.label = line_in.label[:50]
        line.due_date = line_in.due_date
        line.amount = line_in.amount
    db.flush()

    # Keep each installment plan's summary in step with its remaining lines.
    for plan in list(db_booking.installment_plans):
        plan_lines = (
            db.query(PaymentScheduleLine).filter(PaymentScheduleLine.installment_plan_id == plan.id).all()
        )
        if not plan_lines:
            db.delete(plan)
            continue
        plan.no_of_installments = len(plan_lines)
        plan.total_amount = round(sum(float(l.amount) for l in plan_lines), 2)
        plan.start_date = min(l.due_date for l in plan_lines)

    down_payment = (
        db.query(PaymentScheduleLine)
        .filter(
            PaymentScheduleLine.booking_id == db_booking.id,
            PaymentScheduleLine.installment_plan_id.is_(None),
            PaymentScheduleLine.installment_no == 0,
        )
        .all()
    )
    db_booking.down_payment_amount = round(
        sum(float(l.amount) for l in down_payment if l.id not in extra_line_ids), 2
    )

    db_booking.booking_date = booking_in.booking_date
    db_booking.discount = booking_in.discount
    db_booking.remarks = booking_in.remarks
    db_booking.total_price = round(base_price + extras_total, 2)

    if db_booking.revenue_voucher_id:
        voucher = db.query(Voucher).filter(Voucher.id == db_booking.revenue_voucher_id).first()
        if voucher:
            voucher.voucher_date = booking_in.booking_date
            for vl in db.query(VoucherLine).filter(VoucherLine.voucher_id == voucher.id):
                if float(vl.debit) > 0:
                    vl.debit = base_price
                else:
                    vl.credit = base_price

    db.flush()
    sync_unit_sold(db, db_booking)
    db.commit()
    db.expire_all()
    return get_booking(db, db_booking.id)


def assign_agent(
    db: Session,
    db_booking: Booking,
    booking_agent_id: int | None,
    agent_commission_percent: float | None,
    agent_commission_amount: float | None = None,
) -> Booking:
    db_booking.booking_agent_id = booking_agent_id
    db_booking.agent_commission_percent = agent_commission_percent if booking_agent_id else None
    db_booking.agent_commission_amount = agent_commission_amount if booking_agent_id else None
    db.commit()
    return get_booking(db, db_booking.id)


def _load_transfer_query(db: Session):
    return db.query(BookingTransfer).options(
        joinedload(BookingTransfer.from_allottee),
        joinedload(BookingTransfer.to_allottee),
    )


def list_transfers(db: Session, booking_id: int) -> list[BookingTransfer]:
    return (
        _load_transfer_query(db)
        .filter(BookingTransfer.booking_id == booking_id)
        .order_by(BookingTransfer.id.desc())
        .all()
    )


def create_transfer(
    db: Session, db_booking: Booking, transfer_in: BookingTransferCreate
) -> BookingTransfer:
    if db_booking.status == BookingStatus.CANCELLED:
        raise ValueError("This booking is cancelled and cannot be transferred")
    if transfer_in.to_allottee_id == db_booking.allottee_id:
        raise ValueError("This booking is already held by that allottee")

    db_transfer = BookingTransfer(
        transfer_no=next_sequence_number(db, BookingTransfer.transfer_no, "TRF-", 5),
        transfer_date=transfer_in.transfer_date,
        booking_id=db_booking.id,
        from_allottee_id=db_booking.allottee_id,
        to_allottee_id=transfer_in.to_allottee_id,
        narration=transfer_in.narration,
    )
    db.add(db_transfer)
    db_booking.allottee_id = transfer_in.to_allottee_id
    db.commit()
    db.refresh(db_transfer)
    return db_transfer


def sync_unit_sold(db: Session, db_booking: Booking) -> None:
    """A unit whose booking is paid in full is Sold — whether paid in one go at
    booking or over installments. If it stops being fully paid (receipt
    deleted, cheque bounced, extra charge added) it goes back to Booked.
    Cancelled bookings and possession-given ones (always Sold) are left alone."""
    if db_booking.status in (BookingStatus.CANCELLED, BookingStatus.POSSESSION_GIVEN):
        return
    unit = db.query(Unit).filter(Unit.id == db_booking.unit_id).first()
    if not unit:
        return
    db.flush()
    lines = db.query(PaymentScheduleLine).filter(PaymentScheduleLine.booking_id == db_booking.id).all()
    # The booking's full price (after discount, plus extra charges) — not just
    # what's scheduled so far, since installments can be added later.
    due = max(float(db_booking.total_price), sum(float(l.amount) for l in lines))
    paid = sum(float(l.paid_amount) for l in lines)
    fully_paid = due > 0 and paid >= due - 0.01
    if fully_paid and unit.status == UnitStatus.BOOKED:
        unit.status = UnitStatus.SOLD
    elif not fully_paid and unit.status == UnitStatus.SOLD:
        unit.status = UnitStatus.BOOKED


def booking_receivable_balance(db: Session, db_booking: Booking) -> float:
    """What the customer still owes on this booking per the books: receivable
    raised by the sale and its extra charges, less what receipts cleared."""
    receivable_account = db.query(Account).filter(Account.code == RECEIVABLE_ACCOUNT_CODE).first()
    if not receivable_account:
        return 0.0
    voucher_ids = [db_booking.revenue_voucher_id] + [c.voucher_id for c in db_booking.extra_charges]
    voucher_ids += [
        vid for (vid,) in db.query(Receipt.voucher_id).filter(Receipt.booking_id == db_booking.id).all()
    ]
    voucher_ids = [v for v in voucher_ids if v]
    if not voucher_ids:
        return 0.0
    lines = (
        db.query(VoucherLine)
        .filter(VoucherLine.voucher_id.in_(voucher_ids), VoucherLine.account_id == receivable_account.id)
        .all()
    )
    return round(sum(float(l.debit) - float(l.credit) for l in lines), 2)


def _reverse_unpaid_sale(db: Session, db_booking: Booking, on_date: date) -> None:
    """A cancelled booking whose customer had already paid something keeps its
    sale voucher (the paid part is undone by the refund). The part never paid
    is reversed here — otherwise it would sit in Unit Sales and Receivables
    for good."""
    if db_booking.cancellation_voucher_id:
        return
    unpaid = booking_receivable_balance(db, db_booking)
    receivable_account = db.query(Account).filter(Account.code == RECEIVABLE_ACCOUNT_CODE).first()
    revenue_account = db.query(Account).filter(Account.code == UNIT_SALES_ACCOUNT_CODE).first()
    if unpaid <= 0.005 or not (receivable_account and revenue_account):
        return
    voucher = Voucher(
        voucher_no=_next_journal_voucher_no(db),
        voucher_type=VoucherType.JOURNAL,
        voucher_date=on_date,
        project_id=db_booking.project_id,
        narration=f"Sale reversed — booking {db_booking.booking_ref_no} cancelled (unpaid balance)",
    )
    db.add(voucher)
    db.flush()
    db.add(
        VoucherLine(
            voucher_id=voucher.id, account_id=revenue_account.id, debit=unpaid, credit=0,
            narration=f"Cancelled booking {db_booking.booking_ref_no}",
        )
    )
    db.add(
        VoucherLine(
            voucher_id=voucher.id, account_id=receivable_account.id, debit=0, credit=unpaid,
            narration=f"Cancelled booking {db_booking.booking_ref_no}",
        )
    )
    db_booking.cancellation_voucher_id = voucher.id


def _delete_voucher_ref(db: Session, db_booking: Booking, field: str) -> None:
    voucher_id = getattr(db_booking, field)
    if not voucher_id:
        return
    setattr(db_booking, field, None)
    db.flush()
    voucher = db.query(Voucher).filter(Voucher.id == voucher_id).first()
    if voucher:
        db.delete(voucher)


def update_booking_status(
    db: Session, db_booking: Booking, new_status: BookingStatus, status_date: date
) -> Booking:
    unit = db.query(Unit).filter(Unit.id == db_booking.unit_id).first()

    if new_status == BookingStatus.CANCELLED and db_booking.status != BookingStatus.CANCELLED:
        if unit:
            unit.status = UnitStatus.AVAILABLE
        has_receipts = (
            db.query(Receipt).filter(Receipt.booking_id == db_booking.id).first() is not None
        )
        if not has_receipts:
            voucher_ids = []
            if db_booking.revenue_voucher_id:
                voucher_ids.append(db_booking.revenue_voucher_id)
                db_booking.revenue_voucher_id = None
            for charge in db_booking.extra_charges:
                if charge.voucher_id:
                    voucher_ids.append(charge.voucher_id)
                    charge.voucher_id = None
            db.flush()
            for voucher_id in voucher_ids:
                voucher = db.query(Voucher).filter(Voucher.id == voucher_id).first()
                if voucher:
                    db.delete(voucher)
        else:
            # Money was already collected — track what's owed back as a
            # Pending refund instead of letting it silently disappear.
            # Deferred import: crud/refund.py imports update_booking_status
            # from this module, so this stays a function-local import to
            # avoid a circular import at module load time.
            total_paid = sum(float(line.paid_amount) for line in db_booking.schedule_lines)
            if total_paid > 0:
                from app.crud.refund import create_pending_refund

                create_pending_refund(db, db_booking, total_paid, status_date)
            _reverse_unpaid_sale(db, db_booking, status_date)
    elif new_status == BookingStatus.POSSESSION_GIVEN:
        if unit:
            unit.status = UnitStatus.SOLD
    elif db_booking.status == BookingStatus.CANCELLED and new_status != BookingStatus.CANCELLED:
        if unit:
            # The unit may have been re-booked to someone else since.
            _ensure_no_active_booking(db, unit)
            unit.status = UnitStatus.BOOKED
        # The sale stands again — drop the cancellation's reversal.
        _delete_voucher_ref(db, db_booking, "cancellation_voucher_id")

    db_booking.status = new_status
    db_booking.status_date = status_date
    db.commit()
    return get_booking(db, db_booking.id)


def delete_booking(db: Session, db_booking: Booking) -> None:
    receipts = db.query(Receipt).filter(Receipt.booking_id == db_booking.id).all()
    if receipts:
        refs = ", ".join(r.receipt_no for r in receipts)
        raise ValueError(
            f"This booking has {len(receipts)} receipt(s) recorded against it that must be "
            f"deleted first (Receipts tab): {refs}"
        )
    refunds = db.query(Refund).filter(Refund.booking_id == db_booking.id).all()
    if refunds:
        refs = ", ".join(r.refund_no for r in refunds)
        raise ValueError(
            f"This booking has {len(refunds)} refund(s) recorded against it that must be "
            f"deleted first (Refunds tab): {refs}"
        )
    payouts = db.query(CommissionPayout).filter(CommissionPayout.booking_id == db_booking.id).all()
    if payouts:
        refs = ", ".join(p.payout_no for p in payouts)
        raise ValueError(
            f"This booking has {len(payouts)} commission payout(s) recorded against it that must be "
            f"deleted first (Broker Commissions tab): {refs}"
        )
    from app.crud import unit_partner as unit_partner_crud

    unit_partner_crud.delete_shares_for_booking(db, db_booking.id)

    # Transfer history is just an audit trail with no delete UI of its own —
    # cascade it silently rather than making deletion impossible.
    db.query(BookingTransfer).filter(BookingTransfer.booking_id == db_booking.id).delete()

    unit = db.query(Unit).filter(Unit.id == db_booking.unit_id).first()
    if unit and db_booking.status != BookingStatus.CANCELLED:
        unit.status = UnitStatus.AVAILABLE

    voucher_ids = []
    if db_booking.revenue_voucher_id:
        voucher_ids.append(db_booking.revenue_voucher_id)
        db_booking.revenue_voucher_id = None
    if db_booking.cancellation_voucher_id:
        voucher_ids.append(db_booking.cancellation_voucher_id)
        db_booking.cancellation_voucher_id = None
    for charge in db_booking.extra_charges:
        if charge.voucher_id:
            voucher_ids.append(charge.voucher_id)
    db.flush()

    # extra_charges rows cascade-delete along with the booking, so once it's
    # gone nothing references their vouchers any more and those are safe to
    # delete too.
    db.delete(db_booking)
    db.flush()
    for voucher_id in voucher_ids:
        voucher = db.query(Voucher).filter(Voucher.id == voucher_id).first()
        if voucher:
            db.delete(voucher)
    db.commit()
