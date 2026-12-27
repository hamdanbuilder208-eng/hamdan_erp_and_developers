import enum
from datetime import date

from sqlalchemy import Date, Enum, ForeignKey, Numeric, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base_class import Base, TimestampMixin
from app.models.booking import PaymentMode
from app.models.payment_details import PaymentDetailsMixin
from app.models.receipt import ChequeStatus


class PropertyType(str, enum.Enum):
    PLOT = "Plot"
    LAND = "Land"
    COMMERCIAL_SHOP = "Commercial Shop"
    SR = "SR"
    OTHER = "Other"


class SizeUnit(str, enum.Enum):
    SQ_YD = "Sq. Yd."
    SQ_FT = "Sq. Ft."
    MARLA = "Marla"
    KANAL = "Kanal"


class LandPropertyStatus(str, enum.Enum):
    AVAILABLE = "Available"
    RESERVED = "Reserved"
    SOLD = "Sold"
    RENTED = "Rented"


class LandPropertyPaymentDirection(str, enum.Enum):
    """Which way the money moves: TO_SELLER while the property is Reserved
    (Hamdan is acquiring it and paying the owner/vendor in installments),
    FROM_BUYER while it's Sold (a customer is paying Hamdan off)."""

    TO_SELLER = "To Seller"
    FROM_BUYER = "From Buyer"


class LandProperty(Base, TimestampMixin):
    __tablename__ = "land_properties"

    id: Mapped[int] = mapped_column(primary_key=True)
    property_ref_no: Mapped[str] = mapped_column(String(30), unique=True, nullable=False)

    property_type: Mapped[PropertyType] = mapped_column(Enum(PropertyType), nullable=False)
    area_location: Mapped[str] = mapped_column(String(150), nullable=False)

    size_number: Mapped[float] = mapped_column(Numeric(12, 2), default=0)
    size_unit: Mapped[SizeUnit] = mapped_column(Enum(SizeUnit), default=SizeUnit.SQ_YD)

    plot_file_no: Mapped[str | None] = mapped_column(String(60))
    owner_vendor: Mapped[str | None] = mapped_column(String(150))
    purchase_date: Mapped[date | None] = mapped_column(Date)
    purchase_rate: Mapped[float | None] = mapped_column(Numeric(18, 2))
    # Transfer fee, commission etc. paid on buying — part of the total cost.
    purchase_expenses: Mapped[float] = mapped_column(Numeric(18, 2), default=0, server_default="0")
    sale_rate: Mapped[float | None] = mapped_column(Numeric(18, 2))
    # Filled in when the property is sold.
    sale_expenses: Mapped[float] = mapped_column(Numeric(18, 2), default=0, server_default="0")
    buyer_name: Mapped[str | None] = mapped_column(String(150))
    sale_date: Mapped[date | None] = mapped_column(Date)

    # How profit is split among partners: "By Investment" (each partner's
    # share of the money put in) or "Custom" (the % agreed in the deal).
    # A loss is always split by investment.
    profit_share_method: Mapped[str] = mapped_column(
        String(20), default="By Investment", server_default="By Investment"
    )

    status: Mapped[LandPropertyStatus] = mapped_column(
        Enum(LandPropertyStatus), default=LandPropertyStatus.AVAILABLE
    )
    # Next expected installment date while payments are still outstanding —
    # seller_payment_due_date while Reserved (money Hamdan still owes the
    # seller), buyer_payment_due_date while Sold (money still owed to Hamdan).
    seller_payment_due_date: Mapped[date | None] = mapped_column(Date)
    buyer_payment_due_date: Mapped[date | None] = mapped_column(Date)
    remarks: Mapped[str | None] = mapped_column(Text)

    payments: Mapped[list["LandPropertyPayment"]] = relationship(
        back_populates="land_property",
        cascade="all, delete-orphan",
        order_by="LandPropertyPayment.payment_date",
    )
    # Empty: the company owns it outright. Otherwise one row per owner,
    # including the company's own share (a row with no partner).
    partners: Mapped[list["LandPropertyPartner"]] = relationship(
        back_populates="land_property",
        cascade="all, delete-orphan",
        order_by="LandPropertyPartner.id",
    )


class ProfitShareMethod(str, enum.Enum):
    BY_INVESTMENT = "By Investment"
    CUSTOM = "Custom"


COMPANY_PARTNER_NAME = "Hamdan (Company)"


class LandPropertyPartner(Base, TimestampMixin):
    """One owner's stake in a property bought in partnership: what they put in
    and their share of the profit when it sells. partner_id is empty for the
    company's own stake; investors come from the Partners pool."""

    __tablename__ = "land_property_partners"
    __table_args__ = (
        UniqueConstraint("land_property_id", "partner_id", name="uq_land_property_partner"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    land_property_id: Mapped[int] = mapped_column(
        ForeignKey("land_properties.id", ondelete="CASCADE"), nullable=False
    )
    partner_id: Mapped[int | None] = mapped_column(ForeignKey("partners.id"))
    investment_amount: Mapped[float] = mapped_column(Numeric(18, 2), default=0)
    profit_share_percent: Mapped[float] = mapped_column(Numeric(5, 2), default=0)

    land_property: Mapped["LandProperty"] = relationship(back_populates="partners")
    partner: Mapped["Partner | None"] = relationship()

    @property
    def partner_name(self) -> str:
        return self.partner.name if self.partner else COMPANY_PARTNER_NAME


class LandPropertyPayment(Base, PaymentDetailsMixin, TimestampMixin):
    """A single installment paid to the seller (acquiring the property) or
    received from a buyer (disposing of it) — a running ledger rather than a
    fixed schedule, since these deals are negotiated case by case."""

    __tablename__ = "land_property_payments"

    id: Mapped[int] = mapped_column(primary_key=True)
    land_property_id: Mapped[int] = mapped_column(ForeignKey("land_properties.id"), nullable=False)

    direction: Mapped[LandPropertyPaymentDirection] = mapped_column(
        Enum(LandPropertyPaymentDirection), nullable=False
    )
    amount: Mapped[float] = mapped_column(Numeric(18, 2), nullable=False)
    payment_date: Mapped[date] = mapped_column(Date, nullable=False)
    mode_of_payment: Mapped[PaymentMode] = mapped_column(Enum(PaymentMode), default=PaymentMode.CASH)
    # Cheques: written date, the date it can be cashed, and whether it has.
    # A bounced cheque stays on record but no longer counts as paid.
    cheque_date: Mapped[date | None] = mapped_column(Date)
    cheque_clearing_date: Mapped[date | None] = mapped_column(Date)
    cheque_status: Mapped[ChequeStatus | None] = mapped_column(Enum(ChequeStatus))
    narration: Mapped[str | None] = mapped_column(Text)

    land_property: Mapped["LandProperty"] = relationship(back_populates="payments")
