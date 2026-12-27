"""Bookings: mark a unit given to an investor in place of money owed

Revision ID: b7e3f1a9c2d4
Revises: a4d8e2c6f1b9
Create Date: 2026-12-27 14:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'b7e3f1a9c2d4'
down_revision: Union[str, None] = 'a4d8e2c6f1b9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'bookings',
        sa.Column('for_investor', sa.Boolean(), nullable=False, server_default=sa.text('0')),
    )


def downgrade() -> None:
    op.drop_column('bookings', 'for_investor')
