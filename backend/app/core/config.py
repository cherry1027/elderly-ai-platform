from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import AliasChoices, AnyHttpUrl, Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, PydanticBaseSettingsSource, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]
REPO_DIR = BACKEND_DIR.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(REPO_DIR / ".env", BACKEND_DIR / ".env"),
        env_file_encoding="utf-8",
        env_ignore_empty=True,
        extra="ignore",
        populate_by_name=True,
        hide_input_in_errors=True,
    )

    supabase_url: AnyHttpUrl | None = Field(
        default=None,
        validation_alias=AliasChoices("SUPABASE_URL", "VITE_SUPABASE_URL"),
    )
    supabase_publishable_key: SecretStr | None = Field(
        default=None,
        validation_alias=AliasChoices(
            "SUPABASE_PUBLISHABLE_KEY", "VITE_SUPABASE_PUBLISHABLE_KEY"
        ),
    )
    cors_origins: list[str] = [
        "http://localhost:8080",
        "http://127.0.0.1:8080",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]
    request_timeout_seconds: float = Field(default=5, gt=0, le=30)
    api_max_concurrent_requests: int = Field(default=64, ge=1, le=256)
    api_requests_per_minute: int = Field(default=120, ge=1, le=600)
    # Public persistence still has a mock-only contract. Day 12 providers are
    # separately gated evaluation adapters; never silently relabel live output.
    conversation_mode: Literal["disabled", "mock"] = "disabled"
    story_generation_mode: Literal["disabled", "mock"] = "disabled"
    ai_provider_mode: Literal["disabled", "mock", "openai"] = "disabled"
    openai_api_key: SecretStr | None = None
    openai_text_model: str = ""
    openai_verifier_model: str = ""
    openai_transcription_model: Literal["gpt-4o-mini-transcribe", "gpt-4o-transcribe"] = "gpt-4o-mini-transcribe"
    live_ai_approval_path: Path | None = None
    ai_usage_ledger_path: Path = BACKEND_DIR / ".private" / "ai-usage.sqlite3"
    # Optional audited cumulative accounting policy. No policy grants spending.
    ai_budget_policy_path: Path | None = None
    # Server-only closed-cohort admission. Optional for existing local setups;
    # staging requires a reviewed private list before enabling paid AI.
    ai_pilot_cohort_path: Path | None = None
    openai_timeout_seconds: float = Field(default=30, gt=0, le=60)
    # v2 is a separate, explicit real-provider contract. Defaults make no paid calls.
    real_ai_enabled: bool = False
    # Opt-in latency path: extract source-grounded candidates and draft the
    # interviewer response in one bounded, validated provider request.
    real_ai_combined_turn_enabled: bool = False
    # Optional Accept:text/event-stream preview; final saved result is unchanged.
    real_ai_stream_turn_enabled: bool = False
    # Limit the lower-latency Talk model and incremental speech to the redesign preview.
    real_ai_preview_talk_enabled: bool = False
    real_ai_live_talk_enabled: bool = False
    real_ai_live_voice_id: str | None = Field(default=None, pattern=r"^voice_[A-Za-z0-9_-]{1,120}$")
    # A reversible server policy: only explicitly typed conversation may spend.
    # The normal live gate, private approval and cumulative ledger still apply.
    real_ai_text_only: bool = False
    real_ai_transcription_enabled: bool = True
    real_ai_conversation_enabled: bool = True
    real_ai_writing_enabled: bool = True
    real_ai_speech_enabled: bool = True
    supabase_secret_key: SecretStr | None = Field(default=None, validation_alias=AliasChoices(
        "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"))
    real_ai_transcription_model: str = ""
    real_ai_speech_model: str = ""
    real_ai_voice: str = "marin"
    real_ai_swedish_preview_cedar: bool = False
    real_ai_usage_log_path: Path | None = None
    # Optional server-only cost attribution. No spending approval is implied.
    # A private 0700 log directory and a stable 32-byte hex HMAC key are required.
    real_ai_story_cost_log_path: Path | None = None
    real_ai_story_cost_key: SecretStr | None = None
    # M2 media is additive and independent of paid-AI activation. Default OFF.
    m2_media_enabled: bool = False
    m2_book_enabled: bool = False
    m2_photo_cleanup_enabled: bool = False
    m2_storage_timeout_seconds: float = Field(default=20, gt=0, le=30)
    # Durable speech is opt-in. Keep the encryption key on the server only.
    real_ai_speech_storage_path: Path | None = None
    real_ai_speech_encryption_key: SecretStr | None = None
    real_ai_speech_retention_seconds: int = Field(default=300, ge=300, le=3600)
    real_ai_speech_max_bytes: int = Field(default=32_000_000, ge=44, le=256_000_000)

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ):
        # Normalize aliases within each source before Pydantic merges sources.
        # Otherwise a lower-priority file's SUPABASE_* can beat an environment
        # variable using the VITE_* alias merely because AliasChoices lists it first.
        def normalize(source):
            def read():
                values = source()
                for field, backend, frontend in (
                    ("supabase_url", "SUPABASE_URL", "VITE_SUPABASE_URL"),
                    ("supabase_publishable_key", "SUPABASE_PUBLISHABLE_KEY", "VITE_SUPABASE_PUBLISHABLE_KEY"),
                ):
                    for name in (backend, frontend, field):
                        if name in values:
                            selected = values[name]
                            for alias in (backend, frontend, field):
                                values.pop(alias, None)
                            values[backend] = selected
                            break
                return values
            return read

        return tuple(normalize(source) for source in (
            init_settings, env_settings, dotenv_settings, file_secret_settings
        ))

    @field_validator("supabase_url")
    @classmethod
    def validate_supabase_url(cls, value: AnyHttpUrl | None) -> AnyHttpUrl | None:
        if value is None:
            return None
        parsed = urlsplit(str(value))
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError("Supabase URL must be an origin without credentials")
        if parsed.path not in ("", "/"):
            raise ValueError("Supabase URL must not include a path")
        if parsed.scheme != "https" and parsed.hostname not in (
            "localhost", "127.0.0.1", "::1"
        ):
            raise ValueError("Remote Supabase connections require HTTPS")
        return value

    @field_validator("cors_origins")
    @classmethod
    def validate_origins(cls, origins: list[str]) -> list[str]:
        for origin in origins:
            parsed = urlsplit(origin)
            if (
                parsed.scheme not in ("http", "https")
                or not parsed.hostname
                or "*" in origin
                or parsed.path
                or parsed.query
                or parsed.fragment
                or parsed.username
                or parsed.password
            ):
                raise ValueError("CORS origins must be explicit HTTP(S) origins")
        return origins

    @property
    def supabase_configured(self) -> bool:
        return bool(
            self.supabase_url
            and self.supabase_publishable_key
            and self.supabase_publishable_key.get_secret_value().strip()
        )
