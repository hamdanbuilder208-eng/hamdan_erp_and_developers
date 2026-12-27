from datetime import date

from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session, joinedload

from app.core.payment_details import (
    CHEQUE_FIELDS,
    TRANSFER_FIELDS,
    apply_payment_details,
    apply_payment_mode,
)
from app.core.sequences import next_sequence_number
from app.crud.booking import sync_unit_sold
from app.models.account import Account
from app.models.booking import Booking, PaymentScheduleLine
from app.models.receipt import (
    ChequeForward,
    ChequeForwardSettlement,
    ChequeForwardStatus,
    ChequeStatus,
    Receipt,
    ReceiptAllocation,
)
from app.models.voucher import Voucher, VoucherLine, VoucherType
from app.schemas.receipt import (
    ChequeForwardCreate,
    ChequeForwardSettlementCreate,
    ReceiptCreate,
    ReceiptUpdate,
)

RECEIVABLE_ACCOUNT_CODE = "1030"


def _next_receipt_no(db: Session) -> str:
    return next_sequence_number(db, Receipt.receipt_no, "RCT-", 5)


def _next_voucher_no(db: Session) -> str:
    return next_sequence_number(db, Voucher.voucher_no, "RV-", 5)


def _load_query(db: Session):
    return db.query(Receipt).options(
        joinedload(Receipt.credit_account),
        joinedload(Receipt.booking).joinedload(Booking.schedule_lines),
        joinedload(Receipt.booking).joinedload(Booking.project),
        joinedload(Receipt.booking).joinedload(Booking.unit),
        joinedload(Receipt.booking).joinedload(Booking.allottee),
        joinedload(Receipt.forwards).joinedload(ChequeForward.debit_account),
        joinedload(Receipt.forwards)
        .joinedload(ChequeForward.settlements)
        .joinedload(ChequeForwardSettlement.credit_account),
    )


def list_receipts(
    db: Session, booking_id: int | None = None, project_id: int | None = None
) -> list[Receipt]:
    query = _load_query(db)
    if booking_id is not None:
        query = query.filter(Receipt.booking_id == booking_id)
    if project_id is not None:
        query = query.join(Booking).filter(Booking.project_id == project_id)
    return query.order_by(Receipt.id.desc()).all()


def get_receipt(db: Session, receipt_id: int) -> Receipt | None:
    return _load_query(db).filter(Receipt.id == receipt_id).first()


def line_paid_as_of(db: Session, db_receipt: Receipt) -> dict[int, float]:
    """How much each schedule line had been paid right after this receipt -
    i.e. counting only this booking's receipts up to and including this one
    (by date, then id). A printed receipt shows these figures so an older
    receipt doesn't report payments made after it."""
    rows = (
        db.query(ReceiptAllocation.schedule_line_id, func.sum(ReceiptAllocation.amount))
        .join(Receipt, ReceiptAllocation.receipt_id == Receipt.id)
        .filter(
            Receipt.booking_id == db_receipt.booking_id,
            or_(
                Receipt.receipt_date < db_receipt.receipt_date,
                and_(Receipt.receipt_date == db_receipt.receipt_date, Receipt.id <= db_receipt.id),
            ),
        )
        .group_by(ReceiptAllocation.schedule_line_id)
        .all()
    )
    return {line_id: float(total) for line_id, total in rows}


def _distribute_amount(
    db: Session,
    booking: Booking,
    receipt_id: int,
    amount: float,
    schedule_line_id: int | None = None,
) -> None:
    """Applies `amount` to schedule lines in due order (oldest first) and records
    exactly how much landed on each line as a ReceiptAllocation, so this specific
    receipt's contribution can be reversed precisely later — see delete_receipt.

    When schedule_line_id is given, that line is settled first (out of due-date
    order if needed) — e.g. targeting the 2nd installment specifically — and any
    amount left over still spills into the rest, oldest first."""
    remaining = amount
    # Same-date lines are settled in the order they were entered (id).
    lines = sorted(booking.schedule_lines, key=lambda l: (l.due_date, l.id))
    if schedule_line_id is not None:
        target = next((l for l in lines if l.id == schedule_line_id), None)
        if target:
            lines = [target] + [l for l in lines if l.id != schedule_line_id]
    for line in lines:
        if remaining <= 0:
            break
        due = float(line.amount) - float(line.paid_amount)
        if due <= 0:
            continue
        applied = min(due, remaining)
        line.paid_amount = float(line.paid_amount) + applied
        remaining -= applied
        db.add(ReceiptAllocation(receipt_id=receipt_id, schedule_line_id=line.id, amount=applied))


def _reverse_receipt_allocations(db: Session, db_receipt: Receipt) -> None:
    allocations = (
        db.query(ReceiptAllocation).filter(ReceiptAllocation.receipt_id == db_receipt.id).all()
    )
    for allocation in allocations:
        line = (
            db.query(PaymentScheduleLine)
            .filter(PaymentScheduleLine.id == allocation.schedule_line_id)
            .first()
        )
        if line:
            line.paid_amount = float(line.paid_amount) - float(allocation.amount)
        db.delete(allocation)


def _apply_receipt_ledger(
    db: Session, booking: Booking, db_receipt: Receipt, schedule_line_id: int | None = None
) -> None:
    """Books the receipt's amount for real: installment allocation + a Receipt
    voucher (debit the cash/bank account, credit Accounts Receivable). Used both
    when a receipt is first created and when a previously-bounced cheque is
    re-presented and clears — same booking either way."""
    receivable_account = db.query(Account).filter(Account.code == RECEIVABLE_ACCOUNT_CODE).first()
    if not receivable_account:
        raise ValueError(
            f"Accounts Receivable account (code {RECEIVABLE_ACCOUNT_CODE}) not found in chart of accounts"
        )

    voucher = Voucher(
        voucher_no=_next_voucher_no(db),
        voucher_type=VoucherType.RECEIPT,
        voucher_date=db_receipt.receipt_date,
        project_id=booking.project_id,
        narration=f"Receipt {db_receipt.receipt_no} — {booking.booking_ref_no}",
    )
    db.add(voucher)
    db.flush()

    db.add(
        VoucherLine(
            voucher_id=voucher.id,
            account_id=db_receipt.credit_account_id,
            debit=db_receipt.amount,
            credit=0,
            narration=f"Receipt against {booking.booking_ref_no}",
        )
    )
    db.add(
        VoucherLine(
            voucher_id=voucher.id,
            account_id=receivable_account.id,
            debit=0,
            credit=db_receipt.amount,
            narration=f"Receipt against {booking.booking_ref_no}",
        )
    )

    db_receipt.voucher_id = voucher.id
    db.flush()
    _distribute_amount(db, booking, db_receipt.id, float(db_receipt.amount), schedule_line_id)


def create_receipt(db: Session, receipt_in: ReceiptCreate) -> Receipt:
    booking = db.query(Booking).filter(Booking.id == receipt_in.booking_id).first()
    if not booking:
        raise ValueError("Booking not found")
    if booking.status.value == "Cancelled":
        raise ValueError("Cannot record a receipt against a cancelled booking")

    db_receipt = Receipt(
        receipt_no=_next_receipt_no(db),
        receipt_date=receipt_in.receipt_date,
        booking_id=receipt_in.booking_id,
        credit_account_id=receipt_in.credit_account_id,
        amount=receipt_in.amount,
        payment_type=receipt_in.payment_type,
        mode_of_payment=receipt_in.mode_of_payment,
        cheque_no=receipt_in.cheque_no,
        cheque_date=receipt_in.cheque_date,
        cheque_clearing_date=receipt_in.cheque_clearing_date,
        cheque_status=ChequeStatus.PENDING if receipt_in.mode_of_payment == "Cheque" else None,
        narration=receipt_in.narration,
    )
    apply_payment_details(db_receipt, receipt_in.mode_of_payment, receipt_in.model_dump())
    db.add(db_receipt)
    db.flush()

    _apply_receipt_ledger(db, booking, db_receipt, receipt_in.schedule_line_id)
    sync_unit_sold(db, booking)

    db.commit()
    return get_receipt(db, db_receipt.id)


def update_receipt(db: Session, db_receipt: Receipt, receipt_in: ReceiptUpdate) -> Receipt:
    """Admin-only correction of a receipt already recorded (wrong amount, date,
    booking, cheque details, etc). Reverses whatever this receipt currently has
    booked (allocations + voucher — same pattern as mark_cheque_status), applies
    the edited fields, then re-books it exactly like a fresh receipt would be."""
    data = receipt_in.model_dump(exclude_unset=True)
    if _active_forward(db_receipt):
        raise ValueError("This cheque has been forwarded to another party — undo the forward before editing it")

    old_booking_id = db_receipt.booking_id
    new_booking_id = data.get("booking_id", db_receipt.booking_id)
    booking = db.query(Booking).filter(Booking.id == new_booking_id).first()
    if not booking:
        raise ValueError("Booking not found")
    if booking.status.value == "Cancelled":
        raise ValueError("Cannot record a receipt against a cancelled booking")

    was_applied = db_receipt.voucher_id is not None
    if was_applied:
        _reverse_receipt_allocations(db, db_receipt)
        voucher_id = db_receipt.voucher_id
        db_receipt.voucher_id = None
        db.flush()
        if voucher_id:
            voucher = db.query(Voucher).filter(Voucher.id == voucher_id).first()
            if voucher:
                db.delete(voucher)

    for field, value in data.items():
        setattr(db_receipt, field, value)

    if db_receipt.mode_of_payment == "Cheque":
        if db_receipt.cheque_status is None:
            db_receipt.cheque_status = ChequeStatus.PENDING
        should_apply = db_receipt.cheque_status != ChequeStatus.BOUNCED
    else:
        db_receipt.cheque_status = None
        db_receipt.cheque_date = None
        db_receipt.cheque_clearing_date = None
        should_apply = True
    # Required details are only enforced when the edit touches the payment mode
    # or those details, so older receipts saved before these fields existed can
    # still be corrected (amount, date...) without retyping them.
    detail_fields = set(CHEQUE_FIELDS) | set(TRANSFER_FIELDS)
    apply_payment_details(
        db_receipt,
        db_receipt.mode_of_payment,
        {f: getattr(db_receipt, f) for f in detail_fields},
        validate=bool(data.keys() & (detail_fields | {"mode_of_payment"})),
    )

    db.flush()

    if should_apply:
        _apply_receipt_ledger(db, booking, db_receipt)
    sync_unit_sold(db, booking)
    if old_booking_id != booking.id:
        old_booking = db.query(Booking).filter(Booking.id == old_booking_id).first()
        if old_booking:
            sync_unit_sold(db, old_booking)

    db.commit()
    return get_receipt(db, db_receipt.id)


def list_pending_cheques(db: Session, due_by: date | None = None) -> list[Receipt]:
    """Cheques still awaiting clearing, optionally only those due on/before a
    given date (used for the dashboard reminder — overdue + due today)."""
    query = _load_query(db).filter(Receipt.cheque_status == ChequeStatus.PENDING)
    if due_by is not None:
        # No cash date recorded: always remind, there's no telling when it's due.
        query = query.filter(
            or_(Receipt.cheque_clearing_date <= due_by, Receipt.cheque_clearing_date.is_(None))
        )
    return query.order_by(Receipt.cheque_clearing_date.asc()).all()


def mark_cheque_status(db: Session, db_receipt: Receipt, new_status: ChequeStatus) -> Receipt:
    """Pending -> Cleared/Bounced is the usual first call. A Bounced cheque can
    later be re-presented and marked Cleared — this re-books the payment from
    scratch. A Cleared cheque can also be corrected back to Bounced if it was
    marked in error — this reverses it again. Either way the ledger always
    matches the current status: applied unless the status is Bounced."""
    if db_receipt.mode_of_payment != "Cheque":
        raise ValueError("This receipt was not paid by cheque")
    if db_receipt.cheque_status == new_status:
        raise ValueError(f"This cheque is already marked {new_status.value}")
    if new_status not in (ChequeStatus.CLEARED, ChequeStatus.BOUNCED):
        raise ValueError("Status must be Cleared or Bounced")

    was_applied = db_receipt.cheque_status != ChequeStatus.BOUNCED
    will_be_applied = new_status != ChequeStatus.BOUNCED

    # A cheque handed on to another party clears or bounces at their bank, so
    # its forward follows the same status — and a bounce undoes that payment.
    forward = _active_forward(db_receipt)
    if forward:
        if new_status == ChequeStatus.BOUNCED:
            # Unlink first: cheque_forwards.voucher_id is a live FK.
            forward_voucher_id = forward.voucher_id
            forward.voucher_id = None
            db.flush()
            _delete_voucher(db, forward_voucher_id)
        forward.status = ChequeForwardStatus(new_status.value)
        forward.status_date = date.today()

    if was_applied and not will_be_applied:
        # Cleared/Pending -> Bounced: the money was never actually received —
        # undo exactly what this receipt did, but keep the row as a record.
        _reverse_receipt_allocations(db, db_receipt)
        voucher_id = db_receipt.voucher_id
        db_receipt.voucher_id = None
        db.flush()
        if voucher_id:
            voucher = db.query(Voucher).filter(Voucher.id == voucher_id).first()
            if voucher:
                db.delete(voucher)
    elif not was_applied and will_be_applied:
        # Bounced -> Cleared: the cheque was re-presented and this time cleared.
        booking = db.query(Booking).filter(Booking.id == db_receipt.booking_id).first()
        if not booking:
            raise ValueError("Booking not found")
        _apply_receipt_ledger(db, booking, db_receipt)

    db_receipt.cheque_status = new_status
    booking = db.query(Booking).filter(Booking.id == db_receipt.booking_id).first()
    if booking:
        sync_unit_sold(db, booking)
    db.commit()
    return get_receipt(db, db_receipt.id)


# Cheque forwarding (endorsing a customer's cheque over to another party)


def _next_forward_no(db: Session) -> str:
    return next_sequence_number(db, ChequeForward.forward_no, "CHF-", 5)


def _active_forward(db_receipt: Receipt) -> ChequeForward | None:
    """The forward still riding on this cheque (not bounced back to us)."""
    return next(
        (f for f in db_receipt.forwards if f.status != ChequeForwardStatus.BOUNCED), None
    )


def _delete_voucher(db: Session, voucher_id: int | None) -> None:
    if voucher_id:
        voucher = db.query(Voucher).filter(Voucher.id == voucher_id).first()
        if voucher:
            db.delete(voucher)
            db.flush()


def forward_cheque(db: Session, db_receipt: Receipt, forward_in: ChequeForwardCreate) -> Receipt:
    """Books handing a pending customer cheque to another party as a payment:
    debit what it pays for, credit the account the cheque was received into
    (it leaves our hands without being deposited)."""
    if db_receipt.mode_of_payment != "Cheque":
        raise ValueError("Only a cheque can be forwarded")
    if db_receipt.cheque_status != ChequeStatus.PENDING:
        raise ValueError(
            f"Only a pending cheque can be forwarded (this one is {db_receipt.cheque_status.value.lower()})"
        )
    if _active_forward(db_receipt):
        raise ValueError("This cheque has already been forwarded")
    debit_account = db.query(Account).filter(Account.id == forward_in.debit_account_id).first()
    if not debit_account:
        raise ValueError("Account not found")

    booking = db.query(Booking).filter(Booking.id == db_receipt.booking_id).first()
    db_forward = ChequeForward(
        forward_no=_next_forward_no(db),
        receipt_id=db_receipt.id,
        forward_date=forward_in.forward_date,
        party_name=forward_in.party_name,
        party_contact=forward_in.party_contact,
        debit_account_id=debit_account.id,
        narration=forward_in.narration,
        status=ChequeForwardStatus.FORWARDED,
    )
    db.add(db_forward)
    db.flush()

    narration = (
        f"Cheque #{db_receipt.cheque_no or '—'} ({db_receipt.receipt_no}) forwarded to "
        f"{forward_in.party_name} — {db_forward.forward_no}"
    )
    voucher = Voucher(
        voucher_no=next_sequence_number(db, Voucher.voucher_no, "PV-", 5),
        voucher_type=VoucherType.PAYMENT,
        voucher_date=forward_in.forward_date,
        project_id=booking.project_id if booking else None,
        narration=narration,
    )
    db.add(voucher)
    db.flush()
    db.add(
        VoucherLine(
            voucher_id=voucher.id,
            account_id=debit_account.id,
            debit=db_receipt.amount,
            credit=0,
            narration=f"Paid to {forward_in.party_name}",
        )
    )
    db.add(
        VoucherLine(
            voucher_id=voucher.id,
            account_id=db_receipt.credit_account_id,
            debit=0,
            credit=db_receipt.amount,
            narration=narration,
        )
    )
    db_forward.voucher_id = voucher.id
    db.commit()
    db.expire(db_receipt)
    return get_receipt(db, db_receipt.id)


def undo_forward(db: Session, db_receipt: Receipt) -> Receipt:
    """Entered by mistake: the cheque is back with us, still pending."""
    forward = _active_forward(db_receipt)
    if not forward or forward.status != ChequeForwardStatus.FORWARDED:
        raise ValueError("There is no pending forward on this cheque to undo")
    voucher_id = forward.voucher_id
    db.delete(forward)
    db.flush()
    _delete_voucher(db, voucher_id)
    db.commit()
    db.expire(db_receipt)
    return get_receipt(db, db_receipt.id)


def get_forward(db: Session, forward_id: int) -> ChequeForward | None:
    return db.query(ChequeForward).filter(ChequeForward.id == forward_id).first()


def get_settlement(db: Session, settlement_id: int) -> ChequeForwardSettlement | None:
    return db.query(ChequeForwardSettlement).filter(ChequeForwardSettlement.id == settlement_id).first()


def settle_bounced_forward(
    db: Session, db_forward: ChequeForward, settlement_in: ChequeForwardSettlementCreate
) -> Receipt:
    """The cheque we handed on bounced at the party's bank, so we pay them
    some other way — cash, our own cheque or a bank transfer, all at once or
    in parts. Books it like the forward did: debit what the cheque was paying
    for, credit the account the money now comes out of."""
    if db_forward.status != ChequeForwardStatus.BOUNCED:
        raise ValueError("Only a forwarded cheque that bounced needs paying in its place")
    amount = round(settlement_in.amount, 2)
    if amount > db_forward.balance_due + 0.005:
        raise ValueError(
            f"Only PKR {db_forward.balance_due:,.2f} is still owed to {db_forward.party_name} "
            f"for this cheque — can't pay PKR {amount:,.2f}"
        )
    credit_account = db.query(Account).filter(Account.id == settlement_in.credit_account_id).first()
    if not credit_account:
        raise ValueError("Account not found")

    receipt = db_forward.receipt
    db_settlement = ChequeForwardSettlement(
        settlement_no=next_sequence_number(db, ChequeForwardSettlement.settlement_no, "CFS-", 5),
        forward_id=db_forward.id,
        payment_date=settlement_in.payment_date,
        amount=amount,
        credit_account_id=credit_account.id,
        narration=settlement_in.narration,
    )
    apply_payment_mode(db_settlement, settlement_in)
    db.add(db_settlement)
    db.flush()

    narration = (
        f"Paid {db_forward.party_name} for bounced cheque #{receipt.cheque_no or '—'} "
        f"({db_forward.forward_no}) — {db_settlement.settlement_no}"
    )
    booking = db.query(Booking).filter(Booking.id == receipt.booking_id).first()
    voucher = Voucher(
        voucher_no=next_sequence_number(db, Voucher.voucher_no, "PV-", 5),
        voucher_type=VoucherType.PAYMENT,
        voucher_date=settlement_in.payment_date,
        project_id=booking.project_id if booking else None,
        narration=narration,
    )
    db.add(voucher)
    db.flush()
    db.add(
        VoucherLine(
            voucher_id=voucher.id,
            account_id=db_forward.debit_account_id,
            debit=amount,
            credit=0,
            narration=f"Paid to {db_forward.party_name}",
        )
    )
    db.add(
        VoucherLine(
            voucher_id=voucher.id,
            account_id=credit_account.id,
            debit=0,
            credit=amount,
            narration=narration,
        )
    )
    db_settlement.voucher_id = voucher.id
    db.commit()
    db.expire_all()
    return get_receipt(db, receipt.id)


def delete_settlement(db: Session, db_settlement: ChequeForwardSettlement) -> Receipt:
    receipt_id = db_settlement.forward.receipt_id
    voucher_id = db_settlement.voucher_id
    db.delete(db_settlement)
    db.flush()
    _delete_voucher(db, voucher_id)
    db.commit()
    db.expire_all()
    return get_receipt(db, receipt_id)


def delete_receipt(db: Session, db_receipt: Receipt) -> None:
    if _active_forward(db_receipt):
        raise ValueError(
            "This cheque was forwarded to another party — undo the forward first, "
            "or keep the receipt as the record of it."
        )
    if any(f.settlements for f in db_receipt.forwards):
        raise ValueError(
            "The party this cheque bounced with has been paid in its place — "
            "delete those payments first, or keep the receipt as the record of it."
        )
    # Bounced forwards have no voucher left; they go with the receipt.
    for forward in list(db_receipt.forwards):
        db.delete(forward)
    _reverse_receipt_allocations(db, db_receipt)

    # The receipt row must be gone before its voucher is deleted — receipts.voucher_id
    # is a live FK, so deleting the voucher first trips a FK constraint violation.
    voucher_id = db_receipt.voucher_id
    booking_id = db_receipt.booking_id
    db.delete(db_receipt)
    db.flush()

    if voucher_id:
        voucher = db.query(Voucher).filter(Voucher.id == voucher_id).first()
        if voucher:
            db.delete(voucher)

    booking = db.query(Booking).filter(Booking.id == booking_id).first()
    if booking:
        sync_unit_sold(db, booking)
    db.commit()
