"""Unit partners: a partner's share of one booked unit, and payouts to them

Revision ID: f2c8b6d1a9e3
Revises: e7a1c4b9d2f5
Create Date: 2026-12-09 22:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'f2c8b6d1a9e3'
down_revision: Union[str, None] = 'e7a1c4b9d2f5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _timestamps():
    return [
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=True),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=True),
    ]


def upgrade() -> None:
    op.create_table(
        'unit_partner_shares',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('booking_id', sa.Integer(), sa.ForeignKey('bookings.id'), nullable=False),
        sa.Column('partner_id', sa.Integer(), sa.ForeignKey('partners.id'), nullable=False),
        sa.Column('share_percent', sa.Numeric(5, 2), nullable=False),
        sa.Column('investment_amount', sa.Numeric(18, 2), nullable=True, server_default='0'),
        sa.Column('narration', sa.Text(), nullable=True),
        *_timestamps(),
        sa.UniqueConstraint('booking_id', 'partner_id', name='uq_unit_partner_booking_partner'),
    )
    op.create_table(
        'unit_partner_payouts',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('payout_no', sa.String(30), nullable=False, unique=True),
        sa.Column('payout_date', sa.Date(), nullable=False),
        sa.Column('share_id', sa.Integer(), sa.ForeignKey('unit_partner_shares.id'), nullable=False),
        sa.Column('credit_account_id', sa.Integer(), sa.ForeignKey('accounts.id'), nullable=False),
        sa.Column('voucher_id', sa.Integer(), sa.ForeignKey('vouchers.id'), nullable=True),
        sa.Column('amount', sa.Numeric(18, 2), nullable=False),
        sa.Column('narration', sa.Text(), nullable=True),
        sa.Column('mode_of_payment', sa.String(30), nullable=False, server_default='Cash'),
        sa.Column('cheque_no', sa.String(50), nullable=True),
        sa.Column('cheque_bank_name', sa.String(100), nullable=True),
        sa.Column('transfer_bank_name', sa.String(100), nullable=True),
        sa.Column('transfer_account_title', sa.String(150), nullable=True),
        sa.Column('transfer_account_no', sa.String(50), nullable=True),
        sa.Column('transfer_ref_no', sa.String(80), nullable=True),
        sa.Column('transfer_to_account_title', sa.String(150), nullable=True),
        sa.Column('transfer_to_account_no', sa.String(50), nullable=True),
        *_timestamps(),
    )


def downgrade() -> None:
    op.drop_table('unit_partner_payouts')
    op.drop_table('unit_partner_shares')
