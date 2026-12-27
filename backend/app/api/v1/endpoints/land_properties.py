from datetime import date

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.errors import delete_with_fk_guard
from app.crud import land_property as land_crud
from app.db.session import get_db
from app.models.land_property import LandPropertyStatus, PropertyType
from app.schemas.land_property import (
    LandPropertyCreate,
    LandPropertyOut,
    LandPropertyPaymentCreate,
    LandPropertyPaymentOut,
    LandPropertyPaymentWithPropertyOut,
    LandPropertyUpdate,
    PartnerOption,
)
from app.schemas.receipt import ChequeStatusUpdate

router = APIRouter()


@router.get("/payments/cheques/pending", response_model=list[LandPropertyPaymentWithPropertyOut])
def list_pending_land_cheques(due_by: date | None = None, db: Session = Depends(get_db)):
    """Land / plot cheques awaiting clearing, for the dashboard reminder."""
    return [
        LandPropertyPaymentWithPropertyOut(
            **LandPropertyPaymentOut.model_validate(p).model_dump(),
            land_property_ref_no=p.land_property.property_ref_no,
            land_property_location=p.land_property.area_location,
        )
        for p in land_crud.list_pending_cheques(db, due_by=due_by)
    ]


@router.patch("/payments/{payment_id}/cheque-status", response_model=LandPropertyPaymentOut)
def update_land_cheque_status(
    payment_id: int, status_in: ChequeStatusUpdate, db: Session = Depends(get_db)
):
    db_payment = land_crud.get_payment(db, payment_id)
    if not db_payment:
        raise HTTPException(status_code=404, detail="Payment not found")
    try:
        return land_crud.mark_cheque_status(db, db_payment, status_in.status)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/", response_model=list[LandPropertyOut])
def list_land_properties(
    property_type: PropertyType | None = None,
    status_filter: LandPropertyStatus | None = None,
    area_location: str | None = None,
    db: Session = Depends(get_db),
):
    return land_crud.list_land_properties(
        db, property_type=property_type, status=status_filter, area_location=area_location
    )


@router.get("/partner-options", response_model=list[PartnerOption])
def list_partner_options(db: Session = Depends(get_db)):
    """The investor/partner pool, for choosing who shares a property."""
    return land_crud.list_partner_options(db)


@router.post("/", response_model=LandPropertyOut, status_code=status.HTTP_201_CREATED)
def create_land_property(property_in: LandPropertyCreate, db: Session = Depends(get_db)):
    try:
        return land_crud.create_land_property(db, property_in)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.put("/{property_id}", response_model=LandPropertyOut)
def update_land_property(
    property_id: int, property_in: LandPropertyUpdate, db: Session = Depends(get_db)
):
    db_property = land_crud.get_land_property(db, property_id)
    if not db_property:
        raise HTTPException(status_code=404, detail="Property not found")
    try:
        return land_crud.update_land_property(db, db_property, property_in)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/{property_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_land_property(property_id: int, db: Session = Depends(get_db)):
    db_property = land_crud.get_land_property(db, property_id)
    if not db_property:
        raise HTTPException(status_code=404, detail="Property not found")
    delete_with_fk_guard(db, lambda: land_crud.delete_land_property(db, db_property), "property")


@router.post(
    "/{property_id}/payments",
    response_model=LandPropertyPaymentOut,
    status_code=status.HTTP_201_CREATED,
)
def create_payment(property_id: int, payment_in: LandPropertyPaymentCreate, db: Session = Depends(get_db)):
    db_property = land_crud.get_land_property(db, property_id)
    if not db_property:
        raise HTTPException(status_code=404, detail="Property not found")
    try:
        return land_crud.create_payment(db, db_property, payment_in)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/payments/{payment_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_payment(payment_id: int, db: Session = Depends(get_db)):
    db_payment = land_crud.get_payment(db, payment_id)
    if not db_payment:
        raise HTTPException(status_code=404, detail="Payment not found")
    land_crud.delete_payment(db, db_payment)
