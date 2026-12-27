import enum
from datetime import date

from sqlalchemy import Date, Enum, ForeignKey, Numeric, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base_class import Base, TimestampMixin
from app.models.payment_details import PaymentModeMixin


class ReceiptPaymentType(str, enum.Enum):
    BOOKING = "Booking"
    INSTALLMENT = "Installment"
    EXTRA_CHARGES = "Extra Charges"
    DOCUMENTATION_CHARGES = "Documentation Charges"


class ChequeStatus(str, enum.Enum):
    PENDING = "Pending"
    CLEARED = "Cleared"
    BOUNCED = "Bounced"


class Receipt(Base, TimestampMixin):
    __tablename__ = "receipts"

    id: Mapped[int] = mapped_column(primary_key=True)
    receipt_no: Mapped[str] = mapped_column(String(30), unique=True, nullable=False)
    receipt_date: Mapped[date] = mapped_column(Date, nullable=False)

    booking_id: Mapped[int] = mapped_column(ForeignKey("bookings.id"), nullable=False)
    credit_account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id"), nullable=False)
    voucher_id: Mapped[int | None] = mapped_column(ForeignKey("vouchers.id"))

    amount: Mapped[float] = mapped_column(Numeric(18, 2), nullable=False)
    payment_type: Mapped[ReceiptPaymentType] = mapped_column(
        Enum(ReceiptPaymentType), default=ReceiptPaymentType.INSTALLMENT
    )
    mode_of_payment: Mapped[str] = mapped_column(String(30), default="Cash")
    cheque_no: Mapped[str | None] = mapped_column(String(50))
    cheque_date: Mapped[date | None] = mapped_column(Date)
    # "Cash date" — when the cheque is due to be presented at the bank for
    # clearing. Distinct from cheque_date (the date written on the cheque
    # itself by the customer).
    cheque_clearing_date: Mapped[date | None] = mapped_column(Date)
    cheque_status: Mapped[ChequeStatus | None] = mapped_column(Enum(ChequeStatus))
    # Bank Transfer / Online: the customer's account the money came from.
    transfer_bank_name: Mapped[str | None] = mapped_column(String(100))
    transfer_account_title: Mapped[str | None] = mapped_column(String(150))
    transfer_account_no: Mapped[str | None] = mapped_column(String(50))
    transfer_ref_no: Mapped[str | None] = mapped_column(String(80))
    # ...and the account it landed in.
    transfer_to_account_title: Mapped[str | None] = mapped_column(String(150))
    transfer_to_account_no: Mapped[str | None] = mapped_column(String(50))
    cheque_bank_name: Mapped[str | None] = mapped_column(String(100))
    narration: Mapped[str | None] = mapped_column(Text)

    booking: Mapped["Booking"] = relationship()
    credit_account: Mapped["Account"] = relationship()
    allocations: Mapped[list["ReceiptAllocation"]] = relationship(
        back_populates="receipt", cascade="all, delete-orphan"
    )
    forwards: Mapped[list["ChequeForward"]] = relationship(
        back_populates="receipt", order_by="ChequeForward.id"
    )


class ChequeForwardStatus(str, enum.Enum):
    FORWARDED = "Forwarded"
    CLEARED = "Cleared"
    BOUNCED = "Bounced"


class ChequeForward(Base, TimestampMixin):
    """A customer's cheque handed on to another party as payment (endorsed)
    instead of being deposited. Booked as a payment: debit `debit_account`
    (the expense/payable it settles), credit the account the cheque was
    received into. If the cheque later bounces at the party's bank, that
    payment is reversed along with the customer's receipt."""

    __tablename__ = "cheque_forwards"

    id: Mapped[int] = mapped_column(primary_key=True)
    forward_no: Mapped[str] = mapped_column(String(30), unique=True, nullable=False)
    receipt_id: Mapped[int] = mapped_column(ForeignKey("receipts.id"), nullable=False)
    forward_date: Mapped[date] = mapped_column(Date, nullable=False)
    party_name: Mapped[str] = mapped_column(String(150), nullable=False)
    party_contact: Mapped[str | None] = mapped_column(String(100))
    debit_account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id"), nullable=False)
    voucher_id: Mapped[int | None] = mapped_column(ForeignKey("vouchers.id"))
    status: Mapped[ChequeForwardStatus] = mapped_column(
        Enum(ChequeForwardStatus), default=ChequeForwardStatus.FORWARDED, nullable=False
    )
    status_date: Mapped[date | None] = mapped_column(Date)
    narration: Mapped[str | None] = mapped_column(Text)

    receipt: Mapped["Receipt"] = relationship(back_populates="forwards")
    debit_account: Mapped["Account"] = relationship()
    # After a bounce: what we paid the party instead of the cheque.
    settlements: Mapped[list["ChequeForwardSettlement"]] = relationship(
        back_populates="forward", order_by="ChequeForwardSettlement.payment_date"
    )

    @property
    def settled_amount(self) -> float:
        return round(sum(float(s.amount) for s in self.settlements), 2)

    @property
    def balance_due(self) -> float:
        """Still owed to the party for a bounced cheque (0 otherwise)."""
        if self.status != ChequeForwardStatus.BOUNCED:
            return 0.0
        return max(round(float(self.receipt.amount) - self.settled_amount, 2), 0.0)


class ChequeForwardSettlement(Base, PaymentModeMixin, TimestampMixin):
    """Money paid to the party a forwarded cheque bounced with, in place of
    that cheque — by cash, our own cheque or a bank transfer, all at once or
    in parts. Booked as a payment: debit what the cheque was paying for,
    credit the cash/bank account it was paid from."""

    __tablename__ = "cheque_forward_settlements"

    id: Mapped[int] = mapped_column(primary_key=True)
    settlement_no: Mapped[str] = mapped_column(String(30), unique=True, nullable=False)
    forward_id: Mapped[int] = mapped_column(ForeignKey("cheque_forwards.id"), nullable=False)
    payment_date: Mapped[date] = mapped_column(Date, nullable=False)
    amount: Mapped[float] = mapped_column(Numeric(18, 2), nullable=False)
    credit_account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id"), nullable=False)
    voucher_id: Mapped[int | None] = mapped_column(ForeignKey("vouchers.id"))
    narration: Mapped[str | None] = mapped_column(Text)

    forward: Mapped["ChequeForward"] = relationship(back_populates="settlements")
    credit_account: Mapped["Account"] = relationship()


class ReceiptAllocation(Base, TimestampMixin):
    """Records exactly which schedule line(s) a receipt's amount was applied to,
    and how much — so deleting one receipt can reverse precisely its own
    contribution instead of guessing from installment order (which breaks as
    soon as receipts aren't deleted in the exact reverse of their creation
    order, e.g. deleting an older receipt while newer ones still exist)."""

    __tablename__ = "receipt_allocations"

    id: Mapped[int] = mapped_column(primary_key=True)
    receipt_id: Mapped[int] = mapped_column(ForeignKey("receipts.id"), nullable=False)
    schedule_line_id: Mapped[int] = mapped_column(
        ForeignKey("payment_schedule_lines.id"), nullable=False
    )
    amount: Mapped[float] = mapped_column(Numeric(18, 2), nullable=False)

    receipt: Mapped["Receipt"] = relationship(back_populates="allocations")
    schedule_line: Mapped["PaymentScheduleLine"] = relationship()
