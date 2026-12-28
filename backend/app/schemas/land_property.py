from datetime import date

from pydantic import BaseModel, ConfigDict, Field

from app.models.booking import PaymentMode
from app.models.land_property import (
    LandPropertyPaymentDirection,
    LandPropertyStatus,
    ProfitShareMethod,
    PropertyType,
    SizeUnit,
)
from app.models.receipt import ChequeStatus
from app.schemas.payment_details import PaymentDetailsFields


class LandPropertyPartnerIn(BaseModel):
    # Empty for the company's own stake; otherwise a partner from the pool.
    partner_id: int | None = None
    investment_amount: float = Field(ge=0)
    # Needed with the "Custom" method; worked out from investment otherwise.
    profit_share_percent: float | None = Field(default=None, ge=0, le=100)


class LandPropertyPartnerOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    partner_id: int | None
    partner_name: str
    investment_amount: float
    profit_share_percent: float


class LandPropertyBase(BaseModel):
    property_type: PropertyType
    area_location: str
    size_number: float = 0
    size_unit: SizeUnit = SizeUnit.SQ_YD
    plot_file_no: str | None = None
    owner_vendor: str | None = None
    purchase_date: date | None = None
    purchase_rate: float | None = None
    purchase_expenses: float = 0
    sale_rate: float | None = None
    sale_expenses: float = 0
    buyer_name: str | None = None
    sale_date: date | None = None
    status: LandPropertyStatus = LandPropertyStatus.AVAILABLE
    seller_payment_due_date: date | None = None
    buyer_payment_due_date: date | None = None
    remarks: str | None = None
    profit_share_method: ProfitShareMethod = ProfitShareMethod.BY_INVESTMENT


class LandPropertyCreate(LandPropertyBase):
    # Empty: the company owns it outright ("Company Owned (100%)").
    partners: list[LandPropertyPartnerIn] = []


class LandPropertyUpdate(BaseModel):
    property_type: PropertyType | None = None
    area_location: str | None = None
    size_number: float | None = None
    size_unit: SizeUnit | None = None
    plot_file_no: str | None = None
    owner_vendor: str | None = None
    purchase_date: date | None = None
    purchase_rate: float | None = None
    purchase_expenses: float | None = None
    sale_rate: float | None = None
    sale_expenses: float | None = None
    buyer_name: str | None = None
    sale_date: date | None = None
    status: LandPropertyStatus | None = None
    seller_payment_due_date: date | None = None
    buyer_payment_due_date: date | None = None
    remarks: str | None = None
    profit_share_method: ProfitShareMethod | None = None
    # Left out: ownership unchanged. [] makes it the company's alone again.
    partners: list[LandPropertyPartnerIn] | None = None


class PartnerOption(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    partner_code: str
    name: str


class LandPropertyPaymentBase(PaymentDetailsFields):
    direction: LandPropertyPaymentDirection
    amount: float
    payment_date: date
    mode_of_payment: PaymentMode = PaymentMode.CASH
    cheque_date: date | None = None
    # When the cheque can be cashed — drives the dashboard reminder.
    cheque_clearing_date: date | None = None
    narration: str | None = None


class LandPropertyPaymentCreate(LandPropertyPaymentBase):
    pass


class LandPropertyPaymentOut(LandPropertyPaymentBase):
    model_config = ConfigDict(from_attributes=True)
    id: int
    land_property_id: int
    cheque_status: ChequeStatus | None = None


class LandPropertyPaymentWithPropertyOut(LandPropertyPaymentOut):
    """For the dashboard cheque reminder, which needs to say which property."""

    land_property_ref_no: str
    land_property_location: str


class LandPropertyOut(LandPropertyBase):
    model_config = ConfigDict(from_attributes=True)
    id: int
    property_ref_no: str
    payments: list[LandPropertyPaymentOut] = []
    partners: list[LandPropertyPartnerOut] = []
