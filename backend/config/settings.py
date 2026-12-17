import os
from datetime import timedelta
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def env_list(name, default=""):
    return [v.strip() for v in os.environ.get(name, default).split(",") if v.strip()]


SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "dev-insecure-key")
DEBUG = os.environ.get("DJANGO_DEBUG", "0") == "1"
ALLOWED_HOSTS = env_list("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1")

INSTALLED_APPS = [
    "daphne",  # must be first: makes `runserver` serve ASGI (HTTP + WebSockets)
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "django.contrib.gis",
    "django.contrib.postgres",  # trigram (fuzzy) matching for hospital lookup
    # third party
    "rest_framework",
    "rest_framework_simplejwt",
    "corsheaders",
    "channels",
    "drf_spectacular",  # OpenAPI schema + Swagger UI (/api/docs/)
    # local
    "apps.accounts",
    "apps.hospitals",
    "apps.doctors",
    "apps.appointments",
    "apps.notifications",
    "apps.search",
    "apps.chatbot",
    "apps.scraper",
    "apps.records",
    "apps.staff",
    "apps.support",
    "apps.analytics",
    "apps.billing",
    "apps.providers",
    "apps.labs",
    "apps.pharmacy",
    "apps.verification",  # connection documents (2026-12-04)
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

DATABASES = {
    "default": {
        "ENGINE": "django.contrib.gis.db.backends.postgis",
        "NAME": os.environ.get("POSTGRES_DB", "mediconnect"),
        "USER": os.environ.get("POSTGRES_USER", "mediconnect"),
        "PASSWORD": os.environ.get("POSTGRES_PASSWORD", "mediconnect"),
        "HOST": os.environ.get("POSTGRES_HOST", "localhost"),
        "PORT": os.environ.get("POSTGRES_PORT", "5432"),
    }
}

AUTH_USER_MODEL = "accounts.User"

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "Asia/Kolkata"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# --- REST framework + JWT ---
REST_FRAMEWORK = {
    "DEFAULT_SCHEMA_CLASS": "config.schema.MediConnectSchema",  # drf-spectacular + fallbacks
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "rest_framework_simplejwt.authentication.JWTAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated",
    ],
    # Limits for views that opt in with ScopedRateThrottle (counted per user, in the Redis cache).
    "DEFAULT_THROTTLE_RATES": {
        "record_lookup": "30/min",  # doctors looking up patients by ID: enough for work, too slow for guessing IDs
        "password_reset": "20/hour",  # "Forgot password?" requests per network (IP) address
        "password_reset_email": "3/hour",  # reset emails per email address (no inbox flooding)
        "password_reset_confirm": "20/hour",  # attempts to set a new password, per network address
        "support": "10/hour",  # support messages per user
    },
}

# --- API docs (drf-spectacular): /api/schema/ (OpenAPI 3 YAML), /api/docs/ (Swagger UI), /api/redoc/ ---
# Built from the real views and serializers, so it can't drift from the code. Open to anyone while DEBUG is on
# (local development); otherwise only staff accounts can read it (see config/urls.py).
SPECTACULAR_SETTINGS = {
    "TITLE": "MediConnect API",
    "DESCRIPTION": (
        "Hospital appointment discovery and booking (Chennai first).\n\n"
        "**How to test with a login:** run `POST /api/auth/login/` with `email`, `password` and `role` "
        "(patient / doctor / hospital / lab / pharmacy / admin), copy `access` from the answer, click "
        "**Authorize** and paste it. Tokens expire: log in again or use `POST /api/auth/token/refresh/`.\n\n"
        "Requests run against the real local database: be careful with POST, PATCH and DELETE."
    ),
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
    "COMPONENT_SPLIT_REQUEST": True,  # separate request/response shapes (read-only fields aren't asked for)
    "SCHEMA_PATH_PREFIX": r"/api/",  # tags by the part after /api/ (auth, doctors, …)
    "SWAGGER_UI_SETTINGS": {"persistAuthorization": True, "displayRequestDuration": True, "filter": True},
}

# "Forgot password?" links expire after an hour (and stop working once used).
PASSWORD_RESET_TIMEOUT = 60 * 60
# Where support messages are emailed (Mailpit catches it locally).
SUPPORT_EMAIL = os.environ.get("SUPPORT_EMAIL", "support@mediconnect.dev")

# --- Medical records (Step 2) ---
# Private files: a Docker volume in docker-compose.yml, never served as public media.
PRIVATE_MEDIA_ROOT = os.environ.get("PRIVATE_MEDIA_ROOT", str(BASE_DIR / "private_media"))
RECORD_MAX_BYTES = 10 * 1024 * 1024  # 10 MB per file

# A new doctor account starts "not connected" with MediConnect (owner request 2026-12-17): it uploads its documents
# and the platform admin approves it. Only the backend tests switch this on (conftest.py), so the hundreds of
# tests that book a freshly made doctor keep working; tests of the rule itself switch it off again.
NEW_DOCTORS_CONNECTED = False

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=30),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=7),
}

# --- CORS ---
CORS_ALLOWED_ORIGINS = env_list("CORS_ALLOWED_ORIGINS", "http://localhost:3000")

# --- Redis ---
# One Redis server, separate numbered databases:
# 0 = Celery broker, 1 = task results, 2 = cache, 3 = Channels (WebSocket messages).
REDIS_URL = os.environ.get("REDIS_URL", "redis://localhost:6379/0")
_REDIS_BASE = REDIS_URL.rsplit("/", 1)[0]

CHANNEL_LAYERS = {
    "default": {
        "BACKEND": "channels_redis.core.RedisChannelLayer",
        "CONFIG": {"hosts": [f"{_REDIS_BASE}/3"]},
    }
}

CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.redis.RedisCache",
        "LOCATION": f"{_REDIS_BASE}/2",
        "KEY_PREFIX": "mc",
    }
}

# --- Celery ---
from celery.schedules import crontab  # noqa: E402

CELERY_BROKER_URL = REDIS_URL
CELERY_RESULT_BACKEND = f"{_REDIS_BASE}/1"
CELERY_TIMEZONE = TIME_ZONE
CELERY_TASK_ACKS_LATE = True  # if the worker crashes mid-task, the task is retried
CELERY_TASK_DEFAULT_RETRY_DELAY = 30
CELERY_BEAT_SCHEDULE = {
    "send-appointment-reminders": {
        "task": "apps.notifications.tasks.send_due_reminders",
        "schedule": 60 * 5,  # every 5 minutes
    },
    "complete-past-appointments": {
        "task": "apps.notifications.tasks.complete_past_appointments",
        "schedule": 60 * 60,  # every hour
    },
    "expire-unanswered-requests": {
        "task": "apps.notifications.tasks.expire_unanswered_requests",
        "schedule": 60 * 60,  # every hour
    },
    # Pharmacies (lab & pharmacy Step 7): low stock and expiry, every morning at 08:00 India time.
    "pharmacy-stock-alerts": {
        "task": "apps.pharmacy.tasks.stock_alerts",
        "schedule": crontab(hour=8, minute=0),
    },
}

# --- AI chatbot (OpenAI) ---
# The key stays on the server; the browser never sees it.
OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY", "")
OPENAI_MODEL = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")
CHAT_RATE_LIMIT = int(os.environ.get("CHAT_RATE_LIMIT", "20"))  # messages per user…
CHAT_RATE_WINDOW_SECONDS = 600  # …per 10 minutes

# --- Hospital scraper (Playwright) ---
# Honest name + contact link: OpenStreetMap and Wikimedia APIs ask every client for one (Wikidata refuses without it).
SCRAPER_USER_AGENT = "MediConnectBot/0.1 (student project; hospital info lookup; https://github.com/Sandhya192005/MediConnect)"
# Searching hospital websites by name on Wikidata: hospital groups without one location must be from this country.
DIRECTORY_COUNTRY_QID = os.environ.get("DIRECTORY_COUNTRY_QID", "Q668")  # Q668 = India
WEBSITE_RECHECK_DAYS = 30  # search again for a missing website at most this often
SCRAPER_FRESH_HOURS = 24  # saved copy younger than this is served without re-scraping
SCRAPER_MIN_REFRESH_MINUTES = 60  # "Refresh from website" allowed at most this often per hospital
SCRAPER_MAX_PAGES = 6
SCRAPER_MAX_DOCTOR_PAGES = 10  # extra doctor pages found through the site's sitemap
SCRAPER_TIME_BUDGET_S = 100  # stop opening new pages after this; the scrape task is stopped at 150 s
SCRAPER_PAGE_TIMEOUT_MS = 20_000
SCRAPER_JOBS_PER_USER_PER_HOUR = int(os.environ.get("SCRAPER_JOBS_PER_USER_PER_HOUR", "10"))
# Hosts on the private Docker network that may be scraped (only the mock hospital site).
SCRAPER_ALLOWED_PRIVATE_HOSTS = env_list("SCRAPER_ALLOWED_PRIVATE_HOSTS", "")
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
CELERY_TASK_ROUTES = {
    # Browser jobs go to their own queue, served by the scraper_worker container (Chromium installed).
    "apps.scraper.tasks.scrape_job_task": {"queue": "scraper"},
    "apps.scraper.tasks.read_place_site_task": {"queue": "scraper"},  # pharmacy and lab websites (2026-12-04)
}

# --- Elasticsearch ---
ELASTICSEARCH_URL = os.environ.get("ELASTICSEARCH_URL", "http://localhost:9200")
ES_INDEX_PREFIX = os.environ.get("ES_INDEX_PREFIX", "mediconnect")

# --- Email (Mailpit catches everything locally: http://localhost:8025) ---
EMAIL_BACKEND = "django.core.mail.backends.smtp.EmailBackend"
EMAIL_HOST = os.environ.get("EMAIL_HOST", "localhost")
EMAIL_PORT = int(os.environ.get("EMAIL_PORT", "1025"))
EMAIL_HOST_USER = os.environ.get("EMAIL_HOST_USER", "")
EMAIL_HOST_PASSWORD = os.environ.get("EMAIL_HOST_PASSWORD", "")
EMAIL_USE_TLS = os.environ.get("EMAIL_USE_TLS", "0") == "1"
DEFAULT_FROM_EMAIL = os.environ.get("DEFAULT_FROM_EMAIL", "MediConnect <no-reply@mediconnect.dev>")
FRONTEND_URL = os.environ.get("FRONTEND_URL", "http://localhost:3000")
