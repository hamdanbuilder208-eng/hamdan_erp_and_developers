"""Land / plots bought in partnership: owners' shares, plus purchase and sale details

Revision ID: a4d8e2c6f1b9
Revises: f2c8b6d1a9e3
Create Date: 2026-12-27 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'a4d8e2c6f1b9'
down_revision: Union[str, None] = 'f2c8b6d1a9e3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('land_properties', sa.Column('plot_file_no', sa.String(60), nullable=True))
    op.add_column('land_properties', sa.Column('purchase_date', sa.Date(), nullable=True))
    op.add_column(
        'land_properties',
        sa.Column('purchase_expenses', sa.Numeric(18, 2), nullable=False, server_default='0'),
    )
    op.add_column(
        'land_properties',
        sa.Column('sale_expenses', sa.Numeric(18, 2), nullable=False, server_default='0'),
    )
    op.add_column('land_properties', sa.Column('buyer_name', sa.String(150), nullable=True))
    op.add_column('land_properties', sa.Column('sale_date', sa.Date(), nullable=True))
    op.add_column(
        'land_properties',
        sa.Column('profit_share_method', sa.String(20), nullable=False, server_default='By Investment'),
    )

    op.create_table(
        'land_property_partners',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column(
            'land_property_id',
            sa.Integer(),
            sa.ForeignKey('land_properties.id', ondelete='CASCADE'),
            nullable=False,
        ),
        sa.Column('partner_id', sa.Integer(), sa.ForeignKey('partners.id'), nullable=True),
        sa.Column('investment_amount', sa.Numeric(18, 2), nullable=True, server_default='0'),
        sa.Column('profit_share_percent', sa.Numeric(5, 2), nullable=True, server_default='0'),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=True),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=True),
        sa.UniqueConstraint('land_property_id', 'partner_id', name='uq_land_property_partner'),
    )


def downgrade() -> None:
    op.drop_table('land_property_partners')
    for column in (
        'profit_share_method',
        'sale_date',
        'buyer_name',
        'sale_expenses',
        'purchase_expenses',
        'purchase_date',
        'plot_file_no',
    ):
        op.drop_column('land_properties', column)
