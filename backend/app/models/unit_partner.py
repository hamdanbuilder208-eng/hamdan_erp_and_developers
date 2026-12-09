from datetime import date

from sqlalchemy import Date, ForeignKey, Numeric, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base_class import Base, TimestampMixin
from app.models.payment_details import PaymentModeMixin


class UnitPartnerShare(Base, TimestampMixin):
    """An investor/partner who owns a share of one booked unit (on top of, or
    instead of, any share they hold in the whole project). They're owed
    share_percent of every payment the customer makes on that booking; what
    they've been paid so far is tracked through UnitPartnerPayout rows."""

    __tablename__ = "unit_partner_shares"
    __table_args__ = (UniqueConstraint("booking_id", "partner_id", name="uq_unit_partner_booking_partner"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    booking_id: Mapped[int] = mapped_column(ForeignKey("bookings.id"), nullable=False)
    partner_id: Mapped[int] = mapped_column(ForeignKey("partners.id"), nullable=False)
    share_percent: Mapped[float] = mapped_column(Numeric(5, 2), nullable=False)
    # What the partner put into this unit, for the record (doesn't change the share).
    investment_amount: Mapped[float] = mapped_column(Numeric(18, 2), default=0, server_default="0")
    narration: Mapped[str | None] = mapped_column(Text)

    booking: Mapped["Booking"] = relationship()
    partner: Mapped["Partner"] = relationship()
    payouts: Mapped[list["UnitPartnerPayout"]] = relationship(
        back_populates="share", order_by="UnitPartnerPayout.payout_date"
    )


class UnitPartnerPayout(Base, PaymentModeMixin, TimestampMixin):
    """Money paid to a unit partner out of their share: debit Unit Partner
    Share (expense), credit the cash/bank account it was paid from."""

    __tablename__ = "unit_partner_payouts"

    id: Mapped[int] = mapped_column(primary_key=True)
    payout_no: Mapped[str] = mapped_column(String(30), unique=True, nullable=False)
    payout_date: Mapped[date] = mapped_column(Date, nullable=False)

    share_id: Mapped[int] = mapped_column(ForeignKey("unit_partner_shares.id"), nullable=False)
    credit_account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id"), nullable=False)
    voucher_id: Mapped[int | None] = mapped_column(ForeignKey("vouchers.id"))

    amount: Mapped[float] = mapped_column(Numeric(18, 2), nullable=False)
    narration: Mapped[str | None] = mapped_column(Text)

    share: Mapped["UnitPartnerShare"] = relationship(back_populates="payouts")
    credit_account: Mapped["Account"] = relationship()
