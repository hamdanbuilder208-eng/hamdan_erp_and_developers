"""Rent agreement: how the rent is paid (Cash / Cheque / Bank Transfer / Online)

Revision ID: d3f9a2c7e4b1
Revises: b8e2d4f6a1c3
Create Date: 2026-12-09 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'd3f9a2c7e4b1'
down_revision: Union[str, None] = 'b8e2d4f6a1c3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'rent_agreements',
        sa.Column('rent_payment_mode', sa.String(30), nullable=False, server_default='Cash'),
    )


def downgrade() -> None:
    op.drop_column('rent_agreements', 'rent_payment_mode')
