import pytest
from sqlalchemy.orm import Session

from app.crud import receipt as receipt_crud
from app.models.booking import BookingStatus
from app.models.receipt import ChequeStatus
from app.models.voucher import Voucher
from app.schemas.receipt import ReceiptCreate
from tests.conftest import TODAY


def _receipt_in(booking, cash_account, **overrides) -> ReceiptCreate:
    data = dict(
        receipt_date=TODAY,
        booking_id=booking.id,
        credit_account_id=cash_account.id,
        amount=100_000,
        mode_of_payment="Cash",
    )
    data.update(overrides)
    return ReceiptCreate(**data)


def test_create_receipt_allocates_to_oldest_installment_first(
    db: Session, booking, cash_account
):
    receipt_crud.create_receipt(db, _receipt_in(booking, cash_account, amount=100_000))

    db.refresh(booking)
    lines = sorted(booking.schedule_lines, key=lambda l: l.installment_no)
    assert lines[0].paid_amount == 100_000
    assert lines[1].paid_amount == 0


def test_create_receipt_spills_into_next_installment_once_first_is_settled(
    db: Session, booking, cash_account
):
    # Each installment is 500,000 (1,000,000 / 2); 600,000 should fully settle
    # the first and leave 100,000 applied to the second.
    receipt_crud.create_receipt(db, _receipt_in(booking, cash_account, amount=600_000))

    db.refresh(booking)
    lines = sorted(booking.schedule_lines, key=lambda l: l.installment_no)
    assert lines[0].paid_amount == 500_000
    assert lines[1].paid_amount == 100_000


def test_create_receipt_rejects_cancelled_booking(db: Session, booking, cash_account):
    booking.status = BookingStatus.CANCELLED
    db.commit()

    with pytest.raises(ValueError, match="cancelled"):
        receipt_crud.create_receipt(db, _receipt_in(booking, cash_account))


def test_create_receipt_requires_receivable_account_in_chart(db, project, unit, allottee):
    """Uses the raw `unit`/`allottee`/`project` fixtures (no accounting_accounts,
    so no 1030 Accounts Receivable exists) with a hand-built booking that never
    went through booking_crud, isolating this to the receipt-side lookup."""
    from app.models.account import Account, AccountNature
    from app.models.booking import Booking, PaymentScheduleLine

    cash = Account(code="1010", name="Cash", nature=AccountNature.ASSET)
    db.add(cash)
    booking_row = Booking(
        booking_ref_no="BKG-00099",
        booking_date=TODAY,
        project_id=project.id,
        unit_id=unit.id,
        allottee_id=allottee.id,
        status_date=TODAY,
        total_price=1_000_000,
    )
    db.add(booking_row)
    db.flush()
    db.add(
        PaymentScheduleLine(
            booking_id=booking_row.id, installment_no=1, due_date=TODAY, amount=1_000_000
        )
    )
    db.commit()

    with pytest.raises(ValueError, match="Accounts Receivable"):
        receipt_crud.create_receipt(db, _receipt_in(booking_row, cash))


def test_create_receipt_posts_balanced_voucher(db: Session, booking, cash_account):
    result = receipt_crud.create_receipt(
        db, _receipt_in(booking, cash_account, amount=100_000)
    )

    voucher = db.get(Voucher, result.voucher_id)
    total_debit = sum(l.debit for l in voucher.lines)
    total_credit = sum(l.credit for l in voucher.lines)
    assert total_debit == total_credit == 100_000


def test_cheque_receipt_starts_pending(db: Session, booking, cash_account):
    result = receipt_crud.create_receipt(
        db, _receipt_in(booking, cash_account, mode_of_payment="Cheque", cheque_no="123", cheque_bank_name="HBL")
    )
    assert result.cheque_status == ChequeStatus.PENDING


def test_bounced_cheque_reverses_allocation_and_voucher(db: Session, booking, cash_account):
    receipt = receipt_crud.create_receipt(
        db, _receipt_in(booking, cash_account, mode_of_payment="Cheque", cheque_no="123", cheque_bank_name="HBL")
    )
    voucher_id = receipt.voucher_id

    updated = receipt_crud.mark_cheque_status(db, receipt, ChequeStatus.BOUNCED)

    db.refresh(booking)
    assert all(l.paid_amount == 0 for l in booking.schedule_lines)
    assert updated.voucher_id is None
    assert db.get(Voucher, voucher_id) is None


def test_recleared_cheque_reapplies_ledger(db: Session, booking, cash_account):
    receipt = receipt_crud.create_receipt(
        db, _receipt_in(booking, cash_account, mode_of_payment="Cheque", cheque_no="123", cheque_bank_name="HBL")
    )
    receipt_crud.mark_cheque_status(db, receipt, ChequeStatus.BOUNCED)

    updated = receipt_crud.mark_cheque_status(db, receipt, ChequeStatus.CLEARED)

    db.refresh(booking)
    lines = sorted(booking.schedule_lines, key=lambda l: l.installment_no)
    assert lines[0].paid_amount == 100_000
    assert updated.voucher_id is not None


def test_delete_receipt_reverses_allocation_and_voucher(db: Session, booking, cash_account):
    receipt = receipt_crud.create_receipt(
        db, _receipt_in(booking, cash_account, amount=100_000)
    )
    voucher_id = receipt.voucher_id

    receipt_crud.delete_receipt(db, receipt)

    db.refresh(booking)
    assert all(l.paid_amount == 0 for l in booking.schedule_lines)
    assert db.get(Voucher, voucher_id) is None


def test_receipt_out_lists_the_installments_it_paid(db: Session, booking, cash_account):
    from app.schemas.receipt import ReceiptOut

    # 2 installments of 500,000 — 600,000 pays the 1st in full and 100,000 of the 2nd.
    receipt = receipt_crud.create_receipt(db, _receipt_in(booking, cash_account, amount=600_000))
    out = ReceiptOut.model_validate(receipt)
    paid = sorted((a.schedule_line.installment_no, a.amount) for a in out.allocations)
    assert [amount for _, amount in paid] == [500_000, 100_000]


def test_line_paid_as_of_ignores_later_receipts(db: Session, booking, cash_account):
    """A printed older receipt must show what was paid up to it, not today's total."""
    from datetime import timedelta

    first = receipt_crud.create_receipt(
        db, _receipt_in(booking, cash_account, amount=200_000, receipt_date=TODAY - timedelta(days=30))
    )
    second = receipt_crud.create_receipt(db, _receipt_in(booking, cash_account, amount=600_000))

    lines = sorted(booking.schedule_lines, key=lambda l: l.installment_no)
    assert receipt_crud.line_paid_as_of(db, first) == {lines[0].id: 200_000}
    assert receipt_crud.line_paid_as_of(db, second) == {lines[0].id: 500_000, lines[1].id: 300_000}


# Forwarding a customer's cheque to another party


def _cheque_receipt(db, booking, cash_account):
    return receipt_crud.create_receipt(
        db,
        _receipt_in(
            booking,
            cash_account,
            amount=300_000,
            mode_of_payment="Cheque",
            cheque_no="222222",
            cheque_bank_name="HBL",
            cheque_date=TODAY,
            cheque_clearing_date=TODAY,
        ),
    )


@pytest.fixture()
def vendor_expense_account(db: Session):
    from app.models.account import Account, AccountNature

    obj = Account(code="5999", name="Vendor Payments", nature=AccountNature.EXPENSE)
    db.add(obj)
    db.commit()
    db.refresh(obj)
    return obj


def _forward_in(account, **overrides):
    from app.schemas.receipt import ChequeForwardCreate

    data = dict(forward_date=TODAY, party_name="Steel Vendor", debit_account_id=account.id)
    data.update(overrides)
    return ChequeForwardCreate(**data)


def _balanced_lines(db, voucher_id):
    from app.models.voucher import VoucherLine

    lines = db.query(VoucherLine).filter(VoucherLine.voucher_id == voucher_id).all()
    return {l.account_id: (float(l.debit), float(l.credit)) for l in lines}


def test_forward_cheque_books_payment_to_party(
    db: Session, booking, cash_account, vendor_expense_account
):
    receipt = _cheque_receipt(db, booking, cash_account)

    result = receipt_crud.forward_cheque(db, receipt, _forward_in(vendor_expense_account))

    assert len(result.forwards) == 1
    fwd = result.forwards[0]
    assert fwd.forward_no.startswith("CHF-")
    assert fwd.party_name == "Steel Vendor"
    assert fwd.status.value == "Forwarded"
    assert _balanced_lines(db, fwd.voucher_id) == {
        vendor_expense_account.id: (300_000, 0),
        cash_account.id: (0, 300_000),
    }
    # Customer still credited — the cheque is still pending.
    assert result.cheque_status == ChequeStatus.PENDING
    assert sum(float(a.amount) for a in result.allocations) == 300_000


def test_forwarded_cheque_cleared_at_party(
    db: Session, booking, cash_account, vendor_expense_account
):
    receipt = _cheque_receipt(db, booking, cash_account)
    receipt = receipt_crud.forward_cheque(db, receipt, _forward_in(vendor_expense_account))

    result = receipt_crud.mark_cheque_status(db, receipt, ChequeStatus.CLEARED)

    assert result.forwards[0].status.value == "Cleared"
    assert result.forwards[0].voucher_id is not None
    assert result.voucher_id is not None


def test_forwarded_cheque_bounced_reverses_both_sides(
    db: Session, booking, cash_account, vendor_expense_account
):
    receipt = _cheque_receipt(db, booking, cash_account)
    receipt = receipt_crud.forward_cheque(db, receipt, _forward_in(vendor_expense_account))
    forward_voucher_id = receipt.forwards[0].voucher_id

    result = receipt_crud.mark_cheque_status(db, receipt, ChequeStatus.BOUNCED)

    assert result.forwards[0].status.value == "Bounced"
    assert result.forwards[0].voucher_id is None
    assert db.query(Voucher).filter(Voucher.id == forward_voucher_id).first() is None
    # Customer's payment reversed too.
    assert result.voucher_id is None
    db.refresh(booking)
    assert sum(float(l.paid_amount) for l in booking.schedule_lines) == 0


def test_forward_rejects_non_pending_or_already_forwarded(
    db: Session, booking, cash_account, vendor_expense_account
):
    receipt = _cheque_receipt(db, booking, cash_account)
    receipt = receipt_crud.forward_cheque(db, receipt, _forward_in(vendor_expense_account))
    with pytest.raises(ValueError, match="already been forwarded"):
        receipt_crud.forward_cheque(db, receipt, _forward_in(vendor_expense_account))

    cash = receipt_crud.create_receipt(db, _receipt_in(booking, cash_account, amount=1_000))
    with pytest.raises(ValueError, match="Only a cheque"):
        receipt_crud.forward_cheque(db, cash, _forward_in(vendor_expense_account))


def test_undo_forward_removes_payment(db: Session, booking, cash_account, vendor_expense_account):
    receipt = _cheque_receipt(db, booking, cash_account)
    receipt = receipt_crud.forward_cheque(db, receipt, _forward_in(vendor_expense_account))
    voucher_id = receipt.forwards[0].voucher_id

    result = receipt_crud.undo_forward(db, receipt)

    assert result.forwards == []
    assert db.query(Voucher).filter(Voucher.id == voucher_id).first() is None
    assert result.cheque_status == ChequeStatus.PENDING


def test_delete_receipt_blocked_while_forwarded(
    db: Session, booking, cash_account, vendor_expense_account
):
    receipt = _cheque_receipt(db, booking, cash_account)
    receipt = receipt_crud.forward_cheque(db, receipt, _forward_in(vendor_expense_account))

    with pytest.raises(ValueError, match="undo the forward first"):
        receipt_crud.delete_receipt(db, receipt)


def _settlement_in(account, amount, **overrides):
    from app.schemas.receipt import ChequeForwardSettlementCreate

    data = dict(payment_date=TODAY, amount=amount, credit_account_id=account.id)
    data.update(overrides)
    return ChequeForwardSettlementCreate(**data)


def test_bounced_forward_paid_in_cash_then_cheque(
    db: Session, booking, cash_account, vendor_expense_account
):
    receipt = _cheque_receipt(db, booking, cash_account)
    receipt = receipt_crud.forward_cheque(db, receipt, _forward_in(vendor_expense_account))
    receipt = receipt_crud.mark_cheque_status(db, receipt, ChequeStatus.BOUNCED)
    fwd = receipt.forwards[0]
    assert fwd.balance_due == 300_000

    # Part in cash...
    result = receipt_crud.settle_bounced_forward(db, fwd, _settlement_in(cash_account, 100_000))
    fwd = result.forwards[0]
    s = fwd.settlements[0]
    assert s.settlement_no.startswith("CFS-")
    assert s.mode_of_payment == "Cash"
    assert _balanced_lines(db, s.voucher_id) == {
        vendor_expense_account.id: (100_000, 0),
        cash_account.id: (0, 100_000),
    }
    assert fwd.settled_amount == 100_000
    assert fwd.balance_due == 200_000

    # ...can't pay more than is owed...
    with pytest.raises(ValueError, match="still owed"):
        receipt_crud.settle_bounced_forward(db, fwd, _settlement_in(cash_account, 250_000))

    # ...the rest by our own cheque, which needs its details.
    with pytest.raises(ValueError, match="cheque number"):
        receipt_crud.settle_bounced_forward(
            db, fwd, _settlement_in(cash_account, 200_000, mode_of_payment="Cheque")
        )
    result = receipt_crud.settle_bounced_forward(
        db,
        fwd,
        _settlement_in(
            cash_account, 200_000, mode_of_payment="Cheque", cheque_no="777", cheque_bank_name="MCB"
        ),
    )
    assert result.forwards[0].balance_due == 0
    assert result.forwards[0].settlements[1].cheque_no == "777"

    # Receipt can't be deleted while those payments stand; deleting one undoes its voucher.
    with pytest.raises(ValueError, match="paid in its place"):
        receipt_crud.delete_receipt(db, result)
    first = result.forwards[0].settlements[0]
    voucher_id = first.voucher_id
    result = receipt_crud.delete_settlement(db, first)
    assert db.query(Voucher).filter(Voucher.id == voucher_id).first() is None
    assert result.forwards[0].balance_due == 100_000


def test_settlement_only_for_bounced_forward(
    db: Session, booking, cash_account, vendor_expense_account
):
    receipt = _cheque_receipt(db, booking, cash_account)
    receipt = receipt_crud.forward_cheque(db, receipt, _forward_in(vendor_expense_account))
    with pytest.raises(ValueError, match="bounced"):
        receipt_crud.settle_bounced_forward(db, receipt.forwards[0], _settlement_in(cash_account, 1_000))
