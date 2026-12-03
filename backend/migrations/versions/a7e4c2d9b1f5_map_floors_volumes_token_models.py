"""map floors, volumes and token models

Revision ID: a7e4c2d9b1f5
Revises: c3d8e2f1a4b6
Create Date: 2026-12-03 22:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'a7e4c2d9b1f5'
down_revision: Union[str, Sequence[str], None] = 'c3d8e2f1a4b6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Étages (une carte posée sur une autre, à une hauteur), volumes dessinés par le MJ et modèle 3D des pions.
    Les cartes existantes restent seules, sans volume ; les personnages, sans modèle."""
    with op.batch_alter_table('room_maps') as batch:
        batch.add_column(sa.Column('base_id', sa.Integer(), nullable=True))
        batch.add_column(sa.Column('elevation', sa.Float(), nullable=False, server_default='0'))
        batch.add_column(sa.Column('volumes', sa.JSON(), nullable=False, server_default='[]'))
        batch.create_foreign_key('fk_room_maps_base_id', 'room_maps', ['base_id'], ['id'], ondelete='SET NULL')
        batch.create_index('ix_room_maps_base_id', ['base_id'])
    with op.batch_alter_table('characters') as batch:
        batch.add_column(sa.Column('token_model', sa.LargeBinary(), nullable=True))
        batch.add_column(sa.Column('token_model_at', sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('characters') as batch:
        batch.drop_column('token_model_at')
        batch.drop_column('token_model')
    with op.batch_alter_table('room_maps') as batch:
        batch.drop_index('ix_room_maps_base_id')
        batch.drop_constraint('fk_room_maps_base_id', type_='foreignkey')
        batch.drop_column('volumes')
        batch.drop_column('elevation')
        batch.drop_column('base_id')
