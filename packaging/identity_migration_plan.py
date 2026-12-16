"""Inspect pending migrations using the candidate's Django installation."""
import json
import os
import sys


def main():
    os.environ.update(
        DJANGO_SETTINGS_MODULE='identity.settings',
        DJANGO_DATABASE_URL=sys.stdin.readline().rstrip('\n'),
        DJANGO_SECRET_KEY='migration-inspection-unused-secret-key',
        DJANGO_AUTH_SERVICE_TOKEN='migration-inspection-unused-service-token',
        PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=3000',
    )
    import django
    from django.db import connection, migrations
    from django.db.migrations.executor import MigrationExecutor

    django.setup()
    if connection.vendor != 'postgresql':
        raise RuntimeError('Identity migration inspection requires PostgreSQL')
    with connection.cursor() as cursor:
        cursor.execute("SELECT current_setting('transaction_read_only'), current_schema()")
        if cursor.fetchone() != ('on', 'public'):
            raise RuntimeError('Identity migration inspection requires read-only access to the public schema')
    executor = MigrationExecutor(connection)
    executor.loader.check_consistent_history(connection)
    names = []
    for migration, backwards in executor.migration_plan(executor.loader.graph.leaf_nodes()):
        if (backwards or not migration.atomic
                or any(type(operation) not in (migrations.AddField, migrations.CreateModel)
                       for operation in migration.operations)):
            raise RuntimeError('Identity maintenance only supports atomic, additive schema migrations')
        names.append(f'{migration.app_label}.{migration.name}')
    print(json.dumps(names))


if __name__ == '__main__':
    main()
