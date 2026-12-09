import pytest
from sqlalchemy.orm import Session

from app.crud import rent_receipt as rent_receipt_crud
from app.crud import rental as rental_crud
from app.models.land_property import LandPropertyStatus
from app.models.receipt import ChequeStatus
from app.models.rental import RentAgreement, RentReceipt, RentReceiptType
from app.schemas.rental import AgreementDepositIn, RentAgreementCreate, TenantCreate
from tests.conftest import TODAY


def _agreement_in(tenant, land_property, **overrides) -> RentAgreementCreate:
    data = dict(
        agreement_date=TODAY,
        tenant_id=tenant.id,
        land_property_id=land_property.id,
        monthly_rent=20_000,
        start_date=TODAY,
        duration_months=11,
    )
    data.update(overrides)
    return RentAgreementCreate(**data)


@pytest.fixture()
def second_tenant(db: Session):
    return rental_crud.create_tenant(db, TenantCreate(name="Second Tenant", mobile="03007654321"))


def test_property_rented_whole_can_be_split_by_naming_existing_portion(
    db: Session, tenant, second_tenant, land_property
):
    first = rental_crud.create_agreement(db, _agreement_in(tenant, land_property))
    assert first.portion is None

    second = rental_crud.create_agreement(
        db,
        _agreement_in(second_tenant, land_property, portion="1st Floor", existing_portion="Ground Floor"),
    )

    db.refresh(first)
    assert first.portion == "Ground Floor"
    assert second.portion == "1st Floor"
    assert second.tenant_id == second_tenant.id
    assert land_property.status == LandPropertyStatus.RENTED


def test_property_rented_whole_needs_existing_portion(db: Session, tenant, second_tenant, land_property):
    rental_crud.create_agreement(db, _agreement_in(tenant, land_property))

    with pytest.raises(ValueError, match="rented as a whole"):
        rental_crud.create_agreement(db, _agreement_in(second_tenant, land_property, portion="1st Floor"))


def test_split_portions_must_differ(db: Session, tenant, second_tenant, land_property):
    rental_crud.create_agreement(db, _agreement_in(tenant, land_property))

    with pytest.raises(ValueError, match="must be different"):
        rental_crud.create_agreement(
            db,
            _agreement_in(second_tenant, land_property, portion="Ground", existing_portion="ground"),
        )


def test_agreement_keeps_rent_payment_mode_and_renewal_carries_it(db: Session, tenant, land_property):
    from app.schemas.rental import RentAgreementRenew

    a = rental_crud.create_agreement(db, _agreement_in(tenant, land_property, rent_payment_mode="Cheque"))
    assert a.rent_payment_mode == "Cheque"

    renewed = rental_crud.renew_agreement(
        db,
        a,
        RentAgreementRenew(agreement_date=TODAY, start_date=TODAY, monthly_rent=22_000, duration_months=11),
    )
    assert renewed.rent_payment_mode == "Cheque"


def test_bad_rent_payment_mode_is_rejected(tenant, land_property):
    with pytest.raises(ValueError):
        _agreement_in(tenant, land_property, rent_payment_mode="Gold")


def test_deposit_taken_with_agreement_is_a_deposit_receipt(db: Session, tenant, land_property, cash_account):
    a = rental_crud.create_agreement(
        db,
        _agreement_in(
            tenant,
            land_property,
            security_deposit=50_000,
            deposit_received=AgreementDepositIn(amount=50_000, credit_account_id=cash_account.id),
        ),
    )

    receipts = db.query(RentReceipt).filter(RentReceipt.agreement_id == a.id).all()
    assert len(receipts) == 1
    r = receipts[0]
    assert r.receipt_type == RentReceiptType.SECURITY_DEPOSIT
    assert float(r.amount) == 50_000
    assert r.voucher_id is not None
    # A deposit never pays a month's rent.
    assert all(float(l.paid_amount) == 0 for l in a.schedule_lines)


def test_deposit_by_cheque_starts_pending_and_can_bounce(db: Session, tenant, land_property, cash_account):
    a = rental_crud.create_agreement(
        db,
        _agreement_in(
            tenant,
            land_property,
            security_deposit=50_000,
            deposit_received=AgreementDepositIn(
                amount=30_000,
                credit_account_id=cash_account.id,
                mode_of_payment="Cheque",
                cheque_no="000123",
                cheque_bank_name="HBL",
                cheque_clearing_date=TODAY,
            ),
        ),
    )
    r = db.query(RentReceipt).filter(RentReceipt.agreement_id == a.id).one()
    assert r.cheque_status == ChequeStatus.PENDING
    assert r.cheque_no == "000123"

    bounced = rent_receipt_crud.mark_cheque_status(db, r, ChequeStatus.BOUNCED)
    assert bounced.cheque_status == ChequeStatus.BOUNCED


def test_deposit_received_cannot_exceed_security_deposit(tenant, land_property, cash_account):
    with pytest.raises(ValueError, match="more than the security deposit"):
        _agreement_in(
            tenant,
            land_property,
            security_deposit=10_000,
            deposit_received=AgreementDepositIn(amount=20_000, credit_account_id=cash_account.id),
        )


def test_failed_deposit_saves_nothing(db: Session, tenant, land_property):
    with pytest.raises(ValueError, match="not found"):
        rental_crud.create_agreement(
            db,
            _agreement_in(
                tenant,
                land_property,
                security_deposit=10_000,
                deposit_received=AgreementDepositIn(amount=10_000, credit_account_id=99_999),
            ),
        )
    assert db.query(RentAgreement).count() == 0
    db.refresh(land_property)
    assert land_property.status == LandPropertyStatus.AVAILABLE
