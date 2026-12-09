from datetime import date

from dateutil.relativedelta import relativedelta
from sqlalchemy.orm import Session, joinedload

from app.core.sequences import next_sequence_number
from app.models.land_property import LandProperty, LandPropertyStatus
from app.models.rental import (
    RentAgreement,
    RentAgreementStatus,
    RentScheduleLine,
    Tenant,
)
from app.models.unit import Unit, UnitStatus
from app.schemas.rental import RentAgreementCreate, RentAgreementRenew, TenantCreate

# Tenant


def _next_tenant_code(db: Session) -> str:
    return next_sequence_number(db, Tenant.tenant_code, "TEN-", 5)


def list_tenants(db: Session) -> list[Tenant]:
    return db.query(Tenant).order_by(Tenant.id.desc()).all()


def get_tenant(db: Session, tenant_id: int) -> Tenant | None:
    return db.query(Tenant).filter(Tenant.id == tenant_id).first()


def create_tenant(db: Session, tenant_in: TenantCreate) -> Tenant:
    db_tenant = Tenant(tenant_code=_next_tenant_code(db), **tenant_in.model_dump())
    db.add(db_tenant)
    db.commit()
    db.refresh(db_tenant)
    return db_tenant


def delete_tenant(db: Session, db_tenant: Tenant) -> None:
    agreements = db.query(RentAgreement).filter(RentAgreement.tenant_id == db_tenant.id).all()
    if agreements:
        refs = ", ".join(a.agreement_no for a in agreements)
        raise ValueError(
            f"This tenant has {len(agreements)} rent agreement(s) on record: {refs}. "
            "Terminate and delete those first."
        )
    db.delete(db_tenant)
    db.commit()


# Rent Agreement


def _next_agreement_no(db: Session) -> str:
    return next_sequence_number(db, RentAgreement.agreement_no, "RNT-", 5)


def _load_query(db: Session):
    return db.query(RentAgreement).options(
        joinedload(RentAgreement.tenant),
        joinedload(RentAgreement.unit),
        joinedload(RentAgreement.land_property),
        joinedload(RentAgreement.schedule_lines),
    )


def list_agreements(db: Session, status: str | None = None) -> list[RentAgreement]:
    query = _load_query(db)
    if status is not None:
        query = query.filter(RentAgreement.status == status)
    return query.order_by(RentAgreement.id.desc()).all()


def get_agreement(db: Session, agreement_id: int) -> RentAgreement | None:
    return _load_query(db).filter(RentAgreement.id == agreement_id).first()


def _add_schedule_lines(db: Session, db_agreement: RentAgreement) -> None:
    """One rent line per month of the agreement, from its start date."""
    for month_no in range(1, db_agreement.duration_months + 1):
        db.add(
            RentScheduleLine(
                agreement_id=db_agreement.id,
                month_no=month_no,
                due_date=db_agreement.start_date + relativedelta(months=month_no - 1),
                amount=db_agreement.monthly_rent,
            )
        )


def _active_agreements_on(
    db: Session, unit_id: int | None, land_property_id: int | None, exclude_id: int | None = None
) -> list[RentAgreement]:
    query = db.query(RentAgreement).filter(RentAgreement.status == RentAgreementStatus.ACTIVE)
    if unit_id:
        query = query.filter(RentAgreement.unit_id == unit_id)
    else:
        query = query.filter(RentAgreement.land_property_id == land_property_id)
    if exclude_id is not None:
        query = query.filter(RentAgreement.id != exclude_id)
    return query.all()


def _check_portion_free(
    db: Session,
    unit_id: int | None,
    land_property_id: int | None,
    portion: str | None,
    label: str,
    existing_portion: str | None = None,
) -> None:
    """An already-rented unit/property can take another agreement only for a
    different named portion (e.g. Ground Floor vs 1st Floor). If it's rented
    as a whole, `existing_portion` names the part the current tenant keeps, and
    their agreement is narrowed to it so the rest can be let out."""
    if not portion:
        raise ValueError(
            f"{label} is already rented. To rent out another part of it, enter the Portion "
            "(e.g. Ground Floor, 1st Floor)."
        )
    active = _active_agreements_on(db, unit_id, land_property_id)
    whole = [a for a in active if not a.portion]
    if whole:
        holder = whole[0]
        if not existing_portion:
            raise ValueError(
                f"{label} is rented as a whole to {holder.tenant.name} under {holder.agreement_no}. "
                "Enter which portion they keep (e.g. Ground Floor) to rent out another part."
            )
        if existing_portion.lower() == portion.lower():
            raise ValueError("The existing tenant's portion and this tenant's portion must be different.")
        holder.portion = existing_portion
    for a in active:
        if not a.portion:
            raise ValueError(f"{label} is already rented as a whole under {a.agreement_no}.")
        if a.portion.strip().lower() == portion.lower():
            raise ValueError(f"Portion \"{portion}\" of this {label.lower()} is already rented under {a.agreement_no}.")


def _release_target_if_free(db: Session, db_agreement: RentAgreement) -> None:
    """Back to Available only once no other active agreement holds a portion of it."""
    if _active_agreements_on(db, db_agreement.unit_id, db_agreement.land_property_id, exclude_id=db_agreement.id):
        return
    if db_agreement.unit_id:
        unit = db.query(Unit).filter(Unit.id == db_agreement.unit_id).first()
        if unit and unit.status == UnitStatus.RENTED:
            unit.status = UnitStatus.AVAILABLE
    if db_agreement.land_property_id:
        land_property = (
            db.query(LandProperty).filter(LandProperty.id == db_agreement.land_property_id).first()
        )
        if land_property and land_property.status == LandPropertyStatus.RENTED:
            land_property.status = LandPropertyStatus.AVAILABLE


def create_agreement(db: Session, agreement_in: RentAgreementCreate) -> RentAgreement:
    tenant = db.query(Tenant).filter(Tenant.id == agreement_in.tenant_id).first()
    if not tenant:
        raise ValueError("Tenant not found")

    unit: Unit | None = None
    land_property: LandProperty | None = None
    portion = agreement_in.portion

    if agreement_in.unit_id:
        unit = db.query(Unit).filter(Unit.id == agreement_in.unit_id).first()
        if not unit:
            raise ValueError("Unit not found")
        if unit.status == UnitStatus.RENTED:
            _check_portion_free(db, unit.id, None, portion, "Unit", agreement_in.existing_portion)
        elif unit.status != UnitStatus.AVAILABLE:
            raise ValueError(f"Unit is not available (current status: {unit.status.value})")
    else:
        land_property = (
            db.query(LandProperty).filter(LandProperty.id == agreement_in.land_property_id).first()
        )
        if not land_property:
            raise ValueError("Property not found")
        if land_property.status == LandPropertyStatus.RENTED:
            _check_portion_free(
                db, None, land_property.id, portion, "Property", agreement_in.existing_portion
            )
        elif land_property.status != LandPropertyStatus.AVAILABLE:
            raise ValueError(f"Property is not available (current status: {land_property.status.value})")

    db_agreement = RentAgreement(
        agreement_no=_next_agreement_no(db),
        agreement_date=agreement_in.agreement_date,
        tenant_id=agreement_in.tenant_id,
        unit_id=agreement_in.unit_id,
        land_property_id=agreement_in.land_property_id,
        portion=portion,
        monthly_rent=agreement_in.monthly_rent,
        security_deposit=agreement_in.security_deposit,
        start_date=agreement_in.start_date,
        duration_months=agreement_in.duration_months,
        rent_payment_mode=agreement_in.rent_payment_mode,
        narration=agreement_in.narration,
    )
    db.add(db_agreement)
    db.flush()
    _add_schedule_lines(db, db_agreement)

    if unit:
        unit.status = UnitStatus.RENTED
    if land_property:
        land_property.status = LandPropertyStatus.RENTED

    if agreement_in.deposit_received is not None:
        _take_deposit(db, db_agreement, agreement_in)

    db.commit()
    return get_agreement(db, db_agreement.id)


def _take_deposit(db: Session, db_agreement: RentAgreement, agreement_in: RentAgreementCreate) -> None:
    """The security deposit paid when the agreement is made, as a Security
    Deposit rent receipt in the same transaction as the agreement."""
    from app.crud import rent_receipt as rent_receipt_crud
    from app.models.rental import RentReceiptType
    from app.schemas.rental import RentReceiptCreate

    from app.models.account import Account

    dep = agreement_in.deposit_received
    if not db.query(Account).filter(Account.id == dep.credit_account_id).first():
        db.rollback()
        raise ValueError("Account for the security deposit not found")
    data = dep.model_dump(exclude={"receipt_date"})
    receipt_in = RentReceiptCreate(
        **data,
        receipt_date=dep.receipt_date or agreement_in.agreement_date,
        receipt_type=RentReceiptType.SECURITY_DEPOSIT,
        agreement_id=db_agreement.id,
        narration=f"Security deposit with agreement {db_agreement.agreement_no}",
    )
    try:
        rent_receipt_crud.add_receipt(db, db_agreement, receipt_in)
    except Exception:
        db.rollback()
        raise


def renew_agreement(
    db: Session, db_agreement: RentAgreement, renew_in: RentAgreementRenew
) -> RentAgreement:
    """Same tenant, same unit/property, a fresh term: a new agreement with its
    own number and schedule. The old one is marked Expired — any rent still
    unpaid on it stays there and can still be collected against it. The
    unit/property simply stays Rented."""
    if db_agreement.status != RentAgreementStatus.ACTIVE:
        raise ValueError(f"Only an active agreement can be renewed (this one is {db_agreement.status.value.lower()})")

    db_new = RentAgreement(
        agreement_no=_next_agreement_no(db),
        agreement_date=renew_in.agreement_date,
        tenant_id=db_agreement.tenant_id,
        unit_id=db_agreement.unit_id,
        land_property_id=db_agreement.land_property_id,
        portion=db_agreement.portion,
        monthly_rent=renew_in.monthly_rent,
        security_deposit=renew_in.security_deposit,
        start_date=renew_in.start_date,
        duration_months=renew_in.duration_months,
        rent_payment_mode=renew_in.rent_payment_mode or db_agreement.rent_payment_mode,
        narration=renew_in.narration or f"Renewal of {db_agreement.agreement_no}",
    )
    db.add(db_new)
    db.flush()
    _add_schedule_lines(db, db_new)

    db_agreement.status = RentAgreementStatus.EXPIRED
    db.commit()
    return get_agreement(db, db_new.id)


def terminate_agreement(db: Session, db_agreement: RentAgreement, end_date: date) -> RentAgreement:
    if db_agreement.status != RentAgreementStatus.ACTIVE:
        raise ValueError(f"This agreement is already {db_agreement.status.value.lower()}")

    _release_target_if_free(db, db_agreement)

    db_agreement.status = RentAgreementStatus.TERMINATED
    db.commit()
    return get_agreement(db, db_agreement.id)


def delete_agreement(db: Session, db_agreement: RentAgreement) -> None:
    from app.models.rental import RentReceipt

    receipts = db.query(RentReceipt).filter(RentReceipt.agreement_id == db_agreement.id).all()
    if receipts:
        refs = ", ".join(r.receipt_no for r in receipts)
        raise ValueError(
            f"This agreement has {len(receipts)} rent receipt(s) recorded against it that must be "
            f"deleted first: {refs}"
        )

    if db_agreement.status == RentAgreementStatus.ACTIVE:
        _release_target_if_free(db, db_agreement)

    db.delete(db_agreement)
    db.commit()
