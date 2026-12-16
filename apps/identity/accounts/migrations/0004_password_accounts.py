from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("accounts", "0003_apple_grant")]
    operations = [
        migrations.AddField(model_name="user", name="login_name",
                            field=models.CharField(max_length=32, unique=True, null=True, blank=True)),
        migrations.AddField(model_name="emailchallenge", name="purpose",
                            field=models.CharField(max_length=16, default="login")),
    ]
