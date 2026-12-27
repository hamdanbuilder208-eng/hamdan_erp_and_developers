"""Cheque forwards: what we paid the party in place of a cheque that bounced

Revision ID: c5f2d8a1e7b3
Revises: b7e3f1a9c2d4
Create Date: 2026-12-27 16:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'c5f2d8a1e7b3'
down_revision: Union[str, None] = 'b7e3f1a9c2d4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'cheque_forward_settlements',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('settlement_no', sa.String(30), nullable=False, unique=True),
        sa.Column('forward_id', sa.Integer(), sa.ForeignKey('cheque_forwards.id'), nullable=False),
        sa.Column('payment_date', sa.Date(), nullable=False),
        sa.Column('amount', sa.Numeric(18, 2), nullable=False),
        sa.Column('credit_account_id', sa.Integer(), sa.ForeignKey('accounts.id'), nullable=False),
        sa.Column('voucher_id', sa.Integer(), sa.ForeignKey('vouchers.id'), nullable=True),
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
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=True),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=True),
    )


def downgrade() -> None:
    op.drop_table('cheque_forward_settlements')
