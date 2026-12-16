import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("accounts", "0004_password_accounts")]
    operations = [
        migrations.CreateModel(
            name="AppleClientGrant",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("client_id", models.CharField(max_length=255)),
                ("encrypted_refresh_token", models.TextField()),
                ("identity", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, to="accounts.appleidentity")),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("identity", "client_id"),
                                                            name="accounts_apple_grant_identity_client")]},
        )
    ]
