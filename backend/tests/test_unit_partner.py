import pytest
from sqlalchemy.orm import Session

from app.crud import booking as booking_crud
from app.crud import receipt as receipt_crud
from app.crud import unit_partner as unit_partner_crud
from app.models.receipt import ChequeStatus, Receipt
from app.models.unit_partner import UnitPartnerShare
from app.models.voucher import Voucher
from app.schemas.booking import BookingCreate, InstallmentPlanCreate
from app.schemas.partner import PartnerCreate
from app.schemas.receipt import ReceiptCreate
from app.schemas.unit_partner import UnitPartnerPayoutCreate, UnitPartnerShareIn
from tests.conftest import TODAY


@pytest.fixture()
def second_partner(db: Session):
    from app.crud import partner as partner_crud

    return partner_crud.create_partner(db, PartnerCreate(name="Second Partner"))


def _booking(db, project, unit, allottee, partners=()):
    return booking_crud.create_booking(
        db,
        BookingCreate(
            booking_date=TODAY,
            project_id=project.id,
            unit_id=unit.id,
            allottee_id=allottee.id,
            status_date=TODAY,
            installment_plans=[
                InstallmentPlanCreate(no_of_installments=1, total_amount=1_000_000, start_date=TODAY)
            ],
            unit_partners=list(partners),
        ),
    )


def _receive(db, booking, cash_account, amount, **extra):
    return receipt_crud.create_receipt(
        db,
        ReceiptCreate(
            receipt_date=TODAY, booking_id=booking.id, credit_account_id=cash_account.id, amount=amount, **extra
        ),
    )


def test_unit_partner_set_at_booking_earns_percent_of_each_receipt(
    db: Session, project, unit, allottee, accounting_accounts, partner, cash_account
):
    booking = _booking(db, project, unit, allottee, [UnitPartnerShareIn(partner_id=partner.id, share_percent=25)])
    _receive(db, booking, cash_account, 100_000)
    _receive(db, booking, cash_account, 300_000)

    [row] = unit_partner_crud.list_shares(db, booking_id=booking.id)
    assert row["partner_name"] == partner.name
    assert row["received_total"] == 400_000
    assert row["earned"] == 100_000
    assert row["balance"] == 100_000

    share = unit_partner_crud.get_share(db, row["id"])
    log = unit_partner_crud.share_log(db, share)
    assert [r["share_amount"] for r in log["receipts"]] == [25_000, 75_000]


def test_pending_and_bounced_cheques_do_not_count(
    db: Session, project, unit, allottee, accounting_accounts, partner, cash_account
):
    booking = _booking(db, project, unit, allottee, [UnitPartnerShareIn(partner_id=partner.id, share_percent=10)])
    _receive(db, booking, cash_account, 100_000)
    cheque = _receive(
        db,
        booking,
        cash_account,
        200_000,
        mode_of_payment="Cheque",
        cheque_no="000123",
        cheque_bank_name="HBL",
        cheque_clearing_date=TODAY,
    )
    r = db.get(Receipt, cheque.id)
    assert r.cheque_status == ChequeStatus.PENDING

    [row] = unit_partner_crud.list_shares(db, booking_id=booking.id)
    assert row["earned"] == 10_000
    assert row["pending_cheques_total"] == 200_000

    r.cheque_status = ChequeStatus.CLEARED
    db.commit()
    [row] = unit_partner_crud.list_shares(db, booking_id=booking.id)
    assert row["earned"] == 30_000


def test_payout_posts_voucher_and_cannot_exceed_balance(
    db: Session, project, unit, allottee, accounting_accounts, partner, cash_account
):
    booking = _booking(db, project, unit, allottee, [UnitPartnerShareIn(partner_id=partner.id, share_percent=20)])
    _receive(db, booking, cash_account, 500_000)
    [row] = unit_partner_crud.list_shares(db, booking_id=booking.id)

    payout = unit_partner_crud.create_payout(
        db,
        UnitPartnerPayoutCreate(payout_date=TODAY, share_id=row["id"], credit_account_id=cash_account.id, amount=60_000),
    )
    voucher = db.get(Voucher, payout.voucher_id)
    assert sum(l.debit for l in voucher.lines) == sum(l.credit for l in voucher.lines) == 60_000
    assert next(l for l in voucher.lines if l.debit > 0).account.code == "5090"

    [row] = unit_partner_crud.list_shares(db, booking_id=booking.id)
    assert row["paid"] == 60_000
    assert row["balance"] == 40_000

    with pytest.raises(ValueError, match="more than"):
        unit_partner_crud.create_payout(
            db,
            UnitPartnerPayoutCreate(
                payout_date=TODAY, share_id=row["id"], credit_account_id=cash_account.id, amount=50_000
            ),
        )

    unit_partner_crud.delete_payout(db, payout)
    assert db.get(Voucher, voucher.id) is None


def test_shares_cannot_exceed_100_percent_or_repeat_a_partner(
    db: Session, project, unit, allottee, accounting_accounts, partner, second_partner
):
    booking = _booking(db, project, unit, allottee)
    with pytest.raises(ValueError, match="100%"):
        unit_partner_crud.set_shares(
            db,
            booking,
            [
                UnitPartnerShareIn(partner_id=partner.id, share_percent=60),
                UnitPartnerShareIn(partner_id=second_partner.id, share_percent=50),
            ],
        )
    with pytest.raises(ValueError, match="twice"):
        unit_partner_crud.set_shares(
            db,
            booking,
            [
                UnitPartnerShareIn(partner_id=partner.id, share_percent=10),
                UnitPartnerShareIn(partner_id=partner.id, share_percent=10),
            ],
        )


def test_paid_partner_cannot_be_removed_and_blocks_booking_delete(
    db: Session, project, unit, allottee, accounting_accounts, partner, cash_account
):
    booking = _booking(db, project, unit, allottee, [UnitPartnerShareIn(partner_id=partner.id, share_percent=50)])
    _receive(db, booking, cash_account, 100_000)
    [row] = unit_partner_crud.list_shares(db, booking_id=booking.id)
    unit_partner_crud.create_payout(
        db,
        UnitPartnerPayoutCreate(payout_date=TODAY, share_id=row["id"], credit_account_id=cash_account.id, amount=10_000),
    )

    with pytest.raises(ValueError, match="already been paid"):
        unit_partner_crud.set_shares(db, booking, [])

    # Changing the share is fine.
    unit_partner_crud.set_shares(db, booking, [UnitPartnerShareIn(partner_id=partner.id, share_percent=40)])
    assert float(db.query(UnitPartnerShare).one().share_percent) == 40


def test_booking_without_payouts_deletes_its_unit_partners(
    db: Session, project, unit, allottee, accounting_accounts, partner
):
    booking = _booking(db, project, unit, allottee, [UnitPartnerShareIn(partner_id=partner.id, share_percent=50)])
    booking_crud.delete_booking(db, booking)
    assert db.query(UnitPartnerShare).count() == 0
