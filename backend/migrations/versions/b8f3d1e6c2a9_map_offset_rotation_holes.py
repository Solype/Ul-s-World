"""map offset, rotation and holes

Revision ID: b8f3d1e6c2a9
Revises: a7e4c2d9b1f5
Create Date: 2026-12-04 00:30:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b8f3d1e6c2a9'
down_revision: Union[str, Sequence[str], None] = 'a7e4c2d9b1f5'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Décalage d'un étage sur sa base, quart de tour de l'image et trous dessinés par le MJ. Les cartes existantes :
    sans décalage, ni rotation, ni trou."""
    with op.batch_alter_table('room_maps') as batch:
        batch.add_column(sa.Column('offset_x', sa.Float(), nullable=False, server_default='0'))
        batch.add_column(sa.Column('offset_y', sa.Float(), nullable=False, server_default='0'))
        batch.add_column(sa.Column('rotation', sa.Integer(), nullable=False, server_default='0'))
        batch.add_column(sa.Column('holes', sa.JSON(), nullable=False, server_default='[]'))


def downgrade() -> None:
    with op.batch_alter_table('room_maps') as batch:
        batch.drop_column('holes')
        batch.drop_column('rotation')
        batch.drop_column('offset_y')
        batch.drop_column('offset_x')
