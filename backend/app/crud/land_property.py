from datetime import date

from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload

from app.core.payment_details import apply_payment_details
from app.core.sequences import next_sequence_number
from app.models.booking import PaymentMode
from app.models.land_property import (
    LandProperty,
    LandPropertyPartner,
    LandPropertyPayment,
    LandPropertyStatus,
    ProfitShareMethod,
)
from app.models.partner import Partner
from app.models.receipt import ChequeStatus
from app.schemas.land_property import (
    LandPropertyCreate,
    LandPropertyPartnerIn,
    LandPropertyPaymentCreate,
    LandPropertyUpdate,
)


def _next_property_ref_no(db: Session) -> str:
    return next_sequence_number(db, LandProperty.property_ref_no, "LND-", 5)


def _load_options():
    return (
        joinedload(LandProperty.payments),
        joinedload(LandProperty.partners).joinedload(LandPropertyPartner.partner),
    )


def list_land_properties(
    db: Session,
    property_type: str | None = None,
    status: str | None = None,
    area_location: str | None = None,
) -> list[LandProperty]:
    query = db.query(LandProperty).options(*_load_options())
    if property_type is not None:
        query = query.filter(LandProperty.property_type == property_type)
    if status is not None:
        query = query.filter(LandProperty.status == status)
    if area_location is not None:
        query = query.filter(LandProperty.area_location.ilike(f"%{area_location}%"))
    return query.order_by(LandProperty.id.desc()).all()


def get_land_property(db: Session, property_id: int) -> LandProperty | None:
    return (
        db.query(LandProperty)
        .options(*_load_options())
        .filter(LandProperty.id == property_id)
        .populate_existing()
        .first()
    )


def list_partner_options(db: Session) -> list[Partner]:
    """The investor/partner pool, for choosing who shares a property."""
    return db.query(Partner).order_by(Partner.name).all()


def _total_cost(db_property: LandProperty) -> float:
    return round(float(db_property.purchase_rate or 0) + float(db_property.purchase_expenses or 0), 2)


def _set_partners(
    db: Session, db_property: LandProperty, partners_in: list[LandPropertyPartnerIn]
) -> None:
    """Replace who owns the property. An empty list means the company owns it
    outright. Otherwise the investments must add up to the total cost and,
    with the Custom method, the profit shares to 100%."""
    db_property.partners.clear()
    db.flush()
    if not partners_in:
        return

    company_rows = [p for p in partners_in if p.partner_id is None]
    partner_ids = [p.partner_id for p in partners_in if p.partner_id is not None]
    if len(company_rows) > 1:
        raise ValueError("The company can only be listed once")
    if not partner_ids:
        raise ValueError("Add at least one investor for a partnership")
    if len(set(partner_ids)) != len(partner_ids):
        raise ValueError("The same investor is listed twice")
    found = {p.id for p in db.query(Partner).filter(Partner.id.in_(partner_ids)).all()}
    if missing := [pid for pid in partner_ids if pid not in found]:
        raise ValueError(f"Partner #{missing[0]} not found")

    total_investment = round(sum(p.investment_amount for p in partners_in), 2)
    if total_investment <= 0:
        raise ValueError("Enter how much each partner invested")
    total_cost = _total_cost(db_property)
    if total_cost > 0 and abs(total_investment - total_cost) > 1:
        raise ValueError(
            f"Investments add up to PKR {total_investment:,.0f} but the total cost "
            f"(purchase + expenses) is PKR {total_cost:,.0f} — they must match"
        )

    if db_property.profit_share_method == ProfitShareMethod.CUSTOM.value:
        if any(p.profit_share_percent is None for p in partners_in):
            raise ValueError("Enter a profit share % for every partner")
        total_percent = round(sum(p.profit_share_percent for p in partners_in), 2)
        if abs(total_percent - 100) > 0.01:
            raise ValueError(f"Profit shares add up to {total_percent:g}% — they must add up to 100%")
        percents = [p.profit_share_percent for p in partners_in]
    else:
        percents = [round(p.investment_amount / total_investment * 100, 2) for p in partners_in]

    for p, percent in zip(partners_in, percents):
        db_property.partners.append(
            LandPropertyPartner(
                partner_id=p.partner_id,
                investment_amount=round(p.investment_amount, 2),
                profit_share_percent=percent,
            )
        )


def _apply_fields(db_property: LandProperty, fields: dict) -> None:
    for field, value in fields.items():
        if field == "profit_share_method" and value is not None:
            value = ProfitShareMethod(value).value
        setattr(db_property, field, value)


def create_land_property(db: Session, property_in: LandPropertyCreate) -> LandProperty:
    fields = property_in.model_dump(exclude={"partners"})
    db_property = LandProperty(property_ref_no=_next_property_ref_no(db))
    _apply_fields(db_property, fields)
    db.add(db_property)
    db.flush()
    _set_partners(db, db_property, property_in.partners)
    db.commit()
    return get_land_property(db, db_property.id)


def update_land_property(
    db: Session, db_property: LandProperty, property_in: LandPropertyUpdate
) -> LandProperty:
    changes = property_in.model_dump(exclude_unset=True)
    partners_in = changes.pop("partners", None)
    # A property marked Sold must carry the price it actually sold for — the
    # buyer's "remaining" is measured against it, not the originally hoped-for rate.
    new_status = changes.get("status", db_property.status)
    new_sale_rate = changes.get("sale_rate", db_property.sale_rate)
    if new_status == LandPropertyStatus.SOLD and not (new_sale_rate and float(new_sale_rate) > 0):
        raise ValueError("Enter the actual sale price to mark this property as Sold")
    _apply_fields(db_property, changes)
    if partners_in is not None:
        _set_partners(db, db_property, property_in.partners)
    db.commit()
    return get_land_property(db, db_property.id)


def delete_land_property(db: Session, db_property: LandProperty) -> None:
    db.delete(db_property)
    db.commit()


def get_payment(db: Session, payment_id: int) -> LandPropertyPayment | None:
    return db.query(LandPropertyPayment).filter(LandPropertyPayment.id == payment_id).first()


def create_payment(
    db: Session, db_property: LandProperty, payment_in: LandPropertyPaymentCreate
) -> LandPropertyPayment:
    data = payment_in.model_dump()
    db_payment = LandPropertyPayment(land_property_id=db_property.id, **data)
    apply_payment_details(db_payment, payment_in.mode_of_payment, data)
    if payment_in.mode_of_payment == PaymentMode.CHEQUE:
        db_payment.cheque_status = ChequeStatus.PENDING
    else:
        db_payment.cheque_date = db_payment.cheque_clearing_date = None
    db.add(db_payment)
    db.commit()
    db.refresh(db_payment)
    return db_payment


def list_pending_cheques(db: Session, due_by: date | None = None) -> list[LandPropertyPayment]:
    """Land / plot cheques not yet confirmed — for the dashboard reminder."""
    query = (
        db.query(LandPropertyPayment)
        .options(joinedload(LandPropertyPayment.land_property))
        .filter(LandPropertyPayment.cheque_status == ChequeStatus.PENDING)
    )
    if due_by is not None:
        # No cash date recorded: always remind, there's no telling when it's due.
        query = query.filter(
            or_(
                LandPropertyPayment.cheque_clearing_date <= due_by,
                LandPropertyPayment.cheque_clearing_date.is_(None),
            )
        )
    return query.order_by(LandPropertyPayment.cheque_clearing_date.asc()).all()


def mark_cheque_status(
    db: Session, db_payment: LandPropertyPayment, new_status: ChequeStatus
) -> LandPropertyPayment:
    """These payments aren't posted to the books, so only the status changes;
    a bounced one simply stops counting toward what's been paid."""
    if db_payment.mode_of_payment != PaymentMode.CHEQUE:
        raise ValueError("This payment was not made by cheque")
    if db_payment.cheque_status == new_status:
        raise ValueError(f"This cheque is already marked {new_status.value}")
    if new_status not in (ChequeStatus.CLEARED, ChequeStatus.BOUNCED):
        raise ValueError("Status must be Cleared or Bounced")
    db_payment.cheque_status = new_status
    db.commit()
    db.refresh(db_payment)
    return db_payment


def delete_payment(db: Session, db_payment: LandPropertyPayment) -> None:
    db.delete(db_payment)
    db.commit()
