#!/usr/bin/env bash
set -euo pipefail

install -d -o user -g user /tmp/archivebox-index
cd /tmp/archivebox-index
sudo -Hu user bash -ec '
	source /opt/archivebox/env.sh
	export SEARCH_BACKEND_ENGINE=ripgrep SEARCH_BACKEND_SONIC_ENABLED=False
	ADMIN_USERNAME=demo ADMIN_PASSWORD=demo archivebox init
'

source /opt/archivebox/env.sh
export DATA_DIR="$PWD"
# Compare seeded data with this image's migrations alone. Building the reference
# outside the shipped collection keeps app initialization and user data out of it.
export REFERENCE_DIR
REFERENCE_DIR=$(mktemp -d)
# Django setup drops root privileges to the guest user before creating files.
chown user:user "$REFERENCE_DIR"
(
    cd "$REFERENCE_DIR"
    DATA_DIR="$PWD" uv run --no-project --python /venv/bin/python python - <<'PY'
from archivebox.config.django import setup_django
from archivebox.misc.db import apply_migrations

setup_django()
# The first schema write needs ArchiveBox's migration lock even before
# django_migrations exists in this reference database.
apply_migrations(verbosity=0)
PY
)
# Keep migration results and the login accounts. ArchiveBox creates a new machine,
# persona, collection ID and signing key on each browser's writable data disk.
uv run --no-project --no-sync --python /venv/bin/python python - <<'PY'
import json
import os
import sqlite3
from archivebox.config.django import setup_django
from django.db import connection

# VACUUM evaluates generated columns; use ArchiveBox's backend so its domain
# functions are registered exactly as they are during ordinary migrations.
setup_django()
connection.ensure_connection()
with connection.connection as db:
    db.execute("PRAGMA foreign_keys=ON")
    for table in ("machine_process", "machine_binary", "machine_networkinterface", "machine_machine", "personas_persona"):
        db.execute(f"DELETE FROM {table}")
    assert db.execute(
        "SELECT username, password LIKE '!%', is_superuser, is_staff FROM auth_user ORDER BY username"
    ).fetchall() == [("demo", 0, 1, 1), ("system", 1, 1, 1)]
    db.execute("UPDATE auth_user SET password = '!' WHERE username = 'system'")
    # Keep sessions and build-machine state out of every browser's new collection.
    inbox = db.execute("SELECT rules FROM core_folder WHERE name='📥 Inbox' AND parent_id IS NULL AND created_by_id IS NULL").fetchone()
    assert inbox and json.loads(inbox[0]) == {"op": "NOT", "rules": [{"field": "folder", "lookup": "in_folder", "value": "*"}]}
    # Folder UUIDs and creation times vary between databases. Compare the actual
    # hierarchy, searches and actions, including any outbound destinations.
    fixtures = {
        "core_folder": """SELECT f.name, p.name, f.position, f.created_by_id, f.rules
                          FROM core_folder f LEFT JOIN core_folder p ON p.id=f.parent_id ORDER BY 1,2""",
        "core_tag": "SELECT id, name, created_by_id FROM core_tag ORDER BY id",
        "api_outboundwebhook": """SELECT id, name, ref, signal, enabled, relationship, actions, created_by_id,
                                  endpoint, headers, auth_token, last_response, num_uses_failed, num_uses_succeeded,
                                  folder_id, any_folder, position, stop_on_failure, stop_processing, keep_last_response,
                                  last_success, last_failure FROM api_outboundwebhook ORDER BY id""",
    }
    with sqlite3.connect(os.path.join(os.environ["REFERENCE_DIR"], "index.sqlite3")) as reference:
        for table, query in fixtures.items():
            assert db.execute(query).fetchall() == reference.execute(query).fetchall(), table
    schema_tables = {"auth_permission", "auth_user", "django_content_type", "django_migrations", "sqlite_sequence", *fixtures}
    for (table,) in db.execute("SELECT name FROM sqlite_schema WHERE type = 'table'"):
        if table not in schema_tables:
            identifier = '"' + table.replace('"', '""') + '"'
            assert db.execute(f"SELECT 1 FROM {identifier} LIMIT 1").fetchone() is None, table
    assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    db.commit()
    db.execute("PRAGMA journal_mode=DELETE")
    db.execute("VACUUM")
    assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
PY
gzip -n -c index.sqlite3 > /tmp/archivebox-index.sqlite3.gz
