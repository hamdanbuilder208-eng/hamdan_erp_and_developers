from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.errors import delete_with_fk_guard
from app.crud import booking as booking_crud
from app.crud import unit_partner as unit_partner_crud
from app.db.session import get_db
from app.schemas.unit_partner import (
    UnitPartnerLogOut,
    UnitPartnerOption,
    UnitPartnerPayoutCreate,
    UnitPartnerPayoutOut,
    UnitPartnerShareIn,
    UnitPartnerShareOut,
)

router = APIRouter()


@router.get("/partners", response_model=list[UnitPartnerOption])
def list_partner_options(db: Session = Depends(get_db)):
    return unit_partner_crud.list_partner_options(db)


@router.get("/", response_model=list[UnitPartnerShareOut])
def list_shares(booking_id: int | None = None, partner_id: int | None = None, db: Session = Depends(get_db)):
    return unit_partner_crud.list_shares(db, booking_id=booking_id, partner_id=partner_id)


@router.put("/bookings/{booking_id}", response_model=list[UnitPartnerShareOut])
def set_booking_shares(booking_id: int, shares_in: list[UnitPartnerShareIn], db: Session = Depends(get_db)):
    booking = booking_crud.get_booking(db, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Booking not found")
    try:
        unit_partner_crud.set_shares(db, booking, shares_in)
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(exc))
    return unit_partner_crud.list_shares(db, booking_id=booking_id)


@router.get("/{share_id}/log", response_model=UnitPartnerLogOut)
def get_share_log(share_id: int, db: Session = Depends(get_db)):
    share = unit_partner_crud.get_share(db, share_id)
    if not share:
        raise HTTPException(status_code=404, detail="Unit partner not found")
    return unit_partner_crud.share_log(db, share)


@router.post("/payouts", response_model=UnitPartnerPayoutOut, status_code=status.HTTP_201_CREATED)
def create_payout(payout_in: UnitPartnerPayoutCreate, db: Session = Depends(get_db)):
    try:
        return unit_partner_crud.create_payout(db, payout_in)
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/payouts/{payout_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_payout(payout_id: int, db: Session = Depends(get_db)):
    db_payout = unit_partner_crud.get_payout(db, payout_id)
    if not db_payout:
        raise HTTPException(status_code=404, detail="Payout not found")
    delete_with_fk_guard(db, lambda: unit_partner_crud.delete_payout(db, db_payout), "unit partner payout")
