"""What each change event actually said (changes.py, changelog.py).

A change event used to record only that two fetches hashed differently, and
close to half of those weren't changes to the policy at all. The worker now
compares the two texts and keeps the answer on the event:

    kind         'changed', or why it isn't one ('nothing said', 'half loaded',
                 'another page', 'unreadable'); NULL until it is compared
    edits        the sentences, most quotable first: [{old, new, topics, weight}]
    sentences    how many changed in all (edits keeps the first ones)
    compared_to  the document's newest version id when it was compared. A
                 later version can show that a "removed" sentence came back,
                 so the event is compared again when there is one
    compare_rule changes.RULE at the time, so a better rule redoes the lot

Everything can be worked out again from the stored versions, so dropping the
columns loses nothing. Schema only; the worker fills them in.

Revision ID: 0017
"""

from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None

UP = r"""
ALTER TABLE change_events ADD COLUMN kind TEXT;
ALTER TABLE change_events ADD COLUMN edits JSONB;
ALTER TABLE change_events ADD COLUMN sentences INT;
ALTER TABLE change_events ADD COLUMN compared_to INT;
ALTER TABLE change_events ADD COLUMN compare_rule INT;
"""

DOWN = r"""
ALTER TABLE change_events DROP COLUMN IF EXISTS compare_rule;
ALTER TABLE change_events DROP COLUMN IF EXISTS compared_to;
ALTER TABLE change_events DROP COLUMN IF EXISTS sentences;
ALTER TABLE change_events DROP COLUMN IF EXISTS edits;
ALTER TABLE change_events DROP COLUMN IF EXISTS kind;
"""


def upgrade() -> None:
    op.get_bind().exec_driver_sql(UP)


def downgrade() -> None:
    op.get_bind().exec_driver_sql(DOWN)
