from app.models.user import Role, RoleModulePermission, User
from app.models.project import (
    Project,
    ProjectFloor,
    ProjectGroup,
    ProjectPaymentTemplate,
    ProjectPaymentTemplateLine,
)
from app.models.unit import Unit, UnitCategory
from app.models.land_property import LandProperty, LandPropertyPartner, LandPropertyPayment
from app.models.allottee import Allottee
from app.models.account import Account
from app.models.voucher import Voucher, VoucherLine
from app.models.booking import (
    Booking,
    BookingExtraCharge,
    BookingInstallmentPlan,
    PaymentScheduleLine,
    BookingTransfer,
)
from app.models.receipt import ChequeForward, ChequeForwardSettlement, Receipt, ReceiptAllocation
from app.models.booking_agent import BookingAgent
from app.models.commission_payout import CommissionPayout
from app.models.contractor import ContractAgreement, Contractor, ContractorBill, ContractorPayment
from app.models.partner import Partner, ProjectPartnerShare, PartnerDrawing
from app.models.unit_partner import UnitPartnerPayout, UnitPartnerShare
from app.models.refund import Refund, RefundPayment
from app.models.expense import OfficeExpense, Employee, WagePayment, OwnerPersonalExpense
from app.models.communication import CommunicationLog
from app.models.company_settings import CompanySettings
from app.models.customer_account import CustomerAccount
from app.models.petty_cash import PettyCashFloat, PettyCashTopup, PettyCashExpense
from app.models.lead import Lead
from app.models.rental import Tenant, RentAgreement, RentScheduleLine, RentReceipt, RentReceiptAllocation
from app.models.sequence_counter import SequenceCounter
from app.models.inventory import (
    Vendor,
    Material,
    PurchaseOrder,
    PurchaseOrderLine,
    GRN,
    GRNLine,
    GRNPayment,
    MaterialIssue,
    MaterialIssueLine,
    StockLedger,
    MaterialTransfer,
    OpeningStock,
)

# A unit given to an investor (in place of money owed to them) under a booking
# that's still live — the units grid shows these in their own color.
from sqlalchemy import and_ as _and, exists as _exists  # noqa: E402
from sqlalchemy.orm import column_property as _column_property  # noqa: E402

from app.models.booking import BookingStatus as _BookingStatus  # noqa: E402

Unit.investor_booked = _column_property(
    _exists().where(
        _and(
            Booking.unit_id == Unit.id,
            Booking.for_investor.is_(True),
            Booking.status != _BookingStatus.CANCELLED,
        )
    )
    # Keep bookings in the subquery even when the outer query also selects from
    # bookings (e.g. the bookings list) - otherwise it is left with no FROM.
    .correlate_except(Booking)
)

__all__ = [
    "Role",
    "RoleModulePermission",
    "User",
    "ProjectGroup",
    "Project",
    "ProjectFloor",
    "ProjectPaymentTemplate",
    "ProjectPaymentTemplateLine",
    "UnitCategory",
    "Unit",
    "LandProperty",
    "LandPropertyPayment",
    "LandPropertyPartner",
    "Allottee",
    "Account",
    "Voucher",
    "VoucherLine",
    "Booking",
    "BookingExtraCharge",
    "BookingInstallmentPlan",
    "PaymentScheduleLine",
    "BookingTransfer",
    "Receipt",
    "ReceiptAllocation",
    "ChequeForward",
    "ChequeForwardSettlement",
    "BookingAgent",
    "CommissionPayout",
    "Contractor",
    "ContractAgreement",
    "ContractorBill",
    "ContractorPayment",
    "Partner",
    "ProjectPartnerShare",
    "PartnerDrawing",
    "UnitPartnerShare",
    "UnitPartnerPayout",
    "Refund",
    "RefundPayment",
    "OfficeExpense",
    "Employee",
    "WagePayment",
    "OwnerPersonalExpense",
    "Vendor",
    "Material",
    "PurchaseOrder",
    "PurchaseOrderLine",
    "GRN",
    "GRNLine",
    "GRNPayment",
    "MaterialIssue",
    "MaterialIssueLine",
    "StockLedger",
    "MaterialTransfer",
    "OpeningStock",
    "CommunicationLog",
    "CompanySettings",
    "CustomerAccount",
    "PettyCashFloat",
    "PettyCashTopup",
    "PettyCashExpense",
    "Lead",
    "Tenant",
    "RentAgreement",
    "RentScheduleLine",
    "RentReceipt",
    "RentReceiptAllocation",
    "SequenceCounter",
]

# Registers the session hook that blocks payments overdrawing a petty cash float.
import app.core.petty_cash_guard  # noqa: E402,F401
