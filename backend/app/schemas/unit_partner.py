from datetime import date

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.account import AccountOut
from app.schemas.payment_details import PaymentModeFields


class UnitPartnerShareIn(BaseModel):
    partner_id: int
    share_percent: float = Field(gt=0, le=100)
    investment_amount: float = Field(default=0, ge=0)
    narration: str | None = None

    @field_validator("narration")
    @classmethod
    def _v_narration(cls, v: str | None) -> str | None:
        v = (v or "").strip()
        return v or None


class UnitPartnerOption(BaseModel):
    """Partner picker for the booking form (booking users may not have the
    Partners module itself)."""

    model_config = ConfigDict(from_attributes=True)
    id: int
    partner_code: str
    name: str


class UnitPartnerShareOut(BaseModel):
    id: int
    booking_id: int
    booking_ref_no: str
    booking_status: str
    project_id: int
    project_name: str
    unit_number: str
    allottee_name: str
    partner_id: int
    partner_code: str
    partner_name: str
    share_percent: float
    investment_amount: float
    narration: str | None
    # Customer payments on the booking that count (cheques only once cleared).
    received_total: float
    # Cheques still waiting to clear — counted once they do.
    pending_cheques_total: float
    earned: float
    paid: float
    balance: float


class UnitPartnerLogReceipt(BaseModel):
    receipt_id: int
    receipt_no: str
    receipt_date: date
    mode_of_payment: str
    cheque_status: str | None
    amount: float
    share_amount: float
    counted: bool


class UnitPartnerPayoutCreate(PaymentModeFields):
    payout_date: date
    share_id: int
    credit_account_id: int
    amount: float = Field(gt=0)
    narration: str | None = None


class UnitPartnerPayoutOut(PaymentModeFields):
    model_config = ConfigDict(from_attributes=True)
    id: int
    payout_no: str
    payout_date: date
    share_id: int
    credit_account_id: int
    voucher_id: int | None
    amount: float
    narration: str | None
    credit_account: AccountOut


class UnitPartnerLogOut(BaseModel):
    share: UnitPartnerShareOut
    receipts: list[UnitPartnerLogReceipt]
    payouts: list[UnitPartnerPayoutOut]
