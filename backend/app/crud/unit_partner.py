"""Unit partners: a partner who owns a share of one booked unit.

They're owed share_percent of every customer payment on that booking. A
cheque counts only once it clears (a pending one is shown but not owed yet,
a bounced one never counts). Payouts reduce what's owed and post a payment
voucher: debit Unit Partner Share, credit the cash/bank account."""

from sqlalchemy.orm import Session, joinedload

from app.core.payment_details import apply_payment_mode
from app.core.sequences import next_sequence_number
from app.models.account import Account, AccountNature
from app.models.booking import Booking
from app.models.partner import Partner
from app.models.receipt import ChequeStatus, Receipt
from app.models.unit_partner import UnitPartnerPayout, UnitPartnerShare
from app.models.voucher import Voucher, VoucherLine, VoucherType
from app.schemas.unit_partner import UnitPartnerPayoutCreate, UnitPartnerShareIn

UNIT_PARTNER_SHARE_ACCOUNT_CODE = "5090"


def _get_or_create_share_account(db: Session) -> Account:
    account = db.query(Account).filter(Account.code == UNIT_PARTNER_SHARE_ACCOUNT_CODE).first()
    if account:
        return account
    expenses_group = db.query(Account).filter(Account.code == "5000").first()
    account = Account(
        code=UNIT_PARTNER_SHARE_ACCOUNT_CODE,
        name="Unit Partner Share",
        nature=AccountNature.EXPENSE,
        parent_id=expenses_group.id if expenses_group else None,
    )
    db.add(account)
    db.flush()
    return account


def list_partner_options(db: Session) -> list[Partner]:
    return db.query(Partner).order_by(Partner.name).all()


# ---- Shares ----


def _load_shares(db: Session):
    return db.query(UnitPartnerShare).options(
        joinedload(UnitPartnerShare.partner),
        joinedload(UnitPartnerShare.payouts),
        joinedload(UnitPartnerShare.booking).joinedload(Booking.project),
        joinedload(UnitPartnerShare.booking).joinedload(Booking.unit),
        joinedload(UnitPartnerShare.booking).joinedload(Booking.allottee),
    )


def _counts(r: Receipt) -> bool:
    return r.cheque_status not in (ChequeStatus.PENDING, ChequeStatus.BOUNCED)


def _booking_receipts(db: Session, booking_id: int) -> list[Receipt]:
    return (
        db.query(Receipt)
        .filter(Receipt.booking_id == booking_id)
        .order_by(Receipt.receipt_date, Receipt.id)
        .all()
    )


def _summary(share: UnitPartnerShare, receipts: list[Receipt]) -> dict:
    pct = float(share.share_percent)
    received = sum(float(r.amount) for r in receipts if _counts(r))
    pending = sum(float(r.amount) for r in receipts if r.cheque_status == ChequeStatus.PENDING)
    earned = round(received * pct / 100, 2)
    paid = round(sum(float(p.amount) for p in share.payouts), 2)
    b = share.booking
    return {
        "id": share.id,
        "booking_id": b.id,
        "booking_ref_no": b.booking_ref_no,
        "booking_status": b.status.value if hasattr(b.status, "value") else str(b.status),
        "project_id": b.project_id,
        "project_name": b.project.project_name,
        "unit_number": b.unit.unit_number,
        "allottee_name": b.allottee.name,
        "partner_id": share.partner_id,
        "partner_code": share.partner.partner_code,
        "partner_name": share.partner.name,
        "share_percent": pct,
        "investment_amount": float(share.investment_amount or 0),
        "narration": share.narration,
        "received_total": round(received, 2),
        "pending_cheques_total": round(pending, 2),
        "earned": earned,
        "paid": paid,
        "balance": round(earned - paid, 2),
    }


def list_shares(db: Session, booking_id: int | None = None, partner_id: int | None = None) -> list[dict]:
    query = _load_shares(db)
    if booking_id is not None:
        query = query.filter(UnitPartnerShare.booking_id == booking_id)
    if partner_id is not None:
        query = query.filter(UnitPartnerShare.partner_id == partner_id)
    shares = query.order_by(UnitPartnerShare.id.desc()).all()
    receipts_by_booking: dict[int, list[Receipt]] = {}
    out = []
    for s in shares:
        if s.booking_id not in receipts_by_booking:
            receipts_by_booking[s.booking_id] = _booking_receipts(db, s.booking_id)
        out.append(_summary(s, receipts_by_booking[s.booking_id]))
    return out


def get_share(db: Session, share_id: int) -> UnitPartnerShare | None:
    return _load_shares(db).filter(UnitPartnerShare.id == share_id).first()


def share_log(db: Session, share: UnitPartnerShare) -> dict:
    receipts = _booking_receipts(db, share.booking_id)
    pct = float(share.share_percent)
    return {
        "share": _summary(share, receipts),
        "receipts": [
            {
                "receipt_id": r.id,
                "receipt_no": r.receipt_no,
                "receipt_date": r.receipt_date,
                "mode_of_payment": r.mode_of_payment,
                "cheque_status": r.cheque_status.value if r.cheque_status else None,
                "amount": float(r.amount),
                "share_amount": round(float(r.amount) * pct / 100, 2) if _counts(r) else 0.0,
                "counted": _counts(r),
            }
            for r in receipts
        ],
        "payouts": list_payouts(db, share_id=share.id),
    }


def set_shares(db: Session, booking: Booking, shares_in: list[UnitPartnerShareIn], commit: bool = True) -> None:
    """Replace the booking's unit partners with `shares_in`. A partner who has
    already been paid out can have their share changed but not be removed."""
    seen: set[int] = set()
    for s in shares_in:
        if s.partner_id in seen:
            raise ValueError("The same partner is listed twice for this unit")
        seen.add(s.partner_id)
        if not db.query(Partner).filter(Partner.id == s.partner_id).first():
            raise ValueError("Partner not found")
    total = sum(s.share_percent for s in shares_in)
    if total > 100 + 1e-9:
        raise ValueError(f"Unit partners' shares add up to {total:g}% — they can't be more than 100%")

    existing = {
        s.partner_id: s
        for s in db.query(UnitPartnerShare).filter(UnitPartnerShare.booking_id == booking.id).all()
    }
    for partner_id, share in existing.items():
        if partner_id not in seen:
            if share.payouts:
                raise ValueError(
                    f"{share.partner.name} has already been paid from this unit "
                    f"({', '.join(p.payout_no for p in share.payouts)}) — delete those payouts before removing them."
                )
            db.delete(share)
    for s in shares_in:
        share = existing.get(s.partner_id)
        if share is None:
            share = UnitPartnerShare(booking_id=booking.id, partner_id=s.partner_id)
            db.add(share)
        share.share_percent = s.share_percent
        share.investment_amount = s.investment_amount
        share.narration = s.narration
    db.flush()
    if commit:
        db.commit()


def delete_shares_for_booking(db: Session, booking_id: int) -> None:
    """Used when a booking is deleted: refuses while any payout exists."""
    shares = db.query(UnitPartnerShare).filter(UnitPartnerShare.booking_id == booking_id).all()
    paid = [p.payout_no for s in shares for p in s.payouts]
    if paid:
        raise ValueError(
            f"This booking has {len(paid)} unit partner payout(s) that must be deleted first: {', '.join(paid)}"
        )
    for s in shares:
        db.delete(s)
    db.flush()


# ---- Payouts ----


def _load_payouts(db: Session):
    return db.query(UnitPartnerPayout).options(joinedload(UnitPartnerPayout.credit_account))


def list_payouts(db: Session, share_id: int) -> list[UnitPartnerPayout]:
    return (
        _load_payouts(db)
        .filter(UnitPartnerPayout.share_id == share_id)
        .order_by(UnitPartnerPayout.payout_date, UnitPartnerPayout.id)
        .all()
    )


def get_payout(db: Session, payout_id: int) -> UnitPartnerPayout | None:
    return _load_payouts(db).filter(UnitPartnerPayout.id == payout_id).first()


def create_payout(db: Session, payout_in: UnitPartnerPayoutCreate) -> UnitPartnerPayout:
    share = get_share(db, payout_in.share_id)
    if not share:
        raise ValueError("Unit partner not found")
    if not db.query(Account).filter(Account.id == payout_in.credit_account_id).first():
        raise ValueError("Account not found")

    balance = _summary(share, _booking_receipts(db, share.booking_id))["balance"]
    if payout_in.amount > balance + 0.01:
        raise ValueError(f"Payout is more than what {share.partner.name} is owed (PKR {balance:,.2f})")

    booking = share.booking
    db_payout = UnitPartnerPayout(
        payout_no=next_sequence_number(db, UnitPartnerPayout.payout_no, "UPP-", 5),
        payout_date=payout_in.payout_date,
        share_id=share.id,
        credit_account_id=payout_in.credit_account_id,
        amount=payout_in.amount,
        narration=payout_in.narration,
    )
    apply_payment_mode(db_payout, payout_in)
    db.add(db_payout)
    db.flush()

    voucher = Voucher(
        voucher_no=next_sequence_number(db, Voucher.voucher_no, "PV-", 5),
        voucher_type=VoucherType.PAYMENT,
        voucher_date=payout_in.payout_date,
        project_id=booking.project_id,
        narration=f"Unit partner payout {db_payout.payout_no} — {share.partner.name}, {booking.booking_ref_no}",
    )
    db.add(voucher)
    db.flush()
    db.add(
        VoucherLine(
            voucher_id=voucher.id,
            account_id=_get_or_create_share_account(db).id,
            debit=payout_in.amount,
            credit=0,
            narration=f"{share.partner.name}'s share of {booking.booking_ref_no} · {booking.unit.unit_number}",
        )
    )
    db.add(
        VoucherLine(
            voucher_id=voucher.id,
            account_id=payout_in.credit_account_id,
            debit=0,
            credit=payout_in.amount,
            narration=f"Paid to {share.partner.name}",
        )
    )
    db_payout.voucher_id = voucher.id
    db.commit()
    return get_payout(db, db_payout.id)


def delete_payout(db: Session, db_payout: UnitPartnerPayout) -> None:
    voucher_id = db_payout.voucher_id
    db.delete(db_payout)
    db.flush()
    if voucher_id:
        voucher = db.query(Voucher).filter(Voucher.id == voucher_id).first()
        if voucher:
            db.delete(voucher)
    db.commit()
