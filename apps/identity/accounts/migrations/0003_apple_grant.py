from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("accounts", "0002_applechallenge_appleidentity")]
    operations = [
        migrations.AddField(model_name="appleidentity", name="client_id", field=models.CharField(max_length=255, blank=True)),
        migrations.AddField(model_name="appleidentity", name="encrypted_refresh_token", field=models.TextField(blank=True)),
    ]
