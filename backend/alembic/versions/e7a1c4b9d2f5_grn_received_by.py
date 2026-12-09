"""GRN: who received the material

Revision ID: e7a1c4b9d2f5
Revises: d3f9a2c7e4b1
Create Date: 2026-12-09 21:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'e7a1c4b9d2f5'
down_revision: Union[str, None] = 'd3f9a2c7e4b1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('grns', sa.Column('received_by', sa.String(150), nullable=True))


def downgrade() -> None:
    op.drop_column('grns', 'received_by')
