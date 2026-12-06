"""
Backend settings, read from environment variables.

Every deployment-specific value (host, port, allowed CORS origins, log level,
database path, ...) lives in backend/.env, never in code.
backend/.env.example lists every variable with a working development value:
copy it to backend/.env and edit.

Tuning knobs that rarely change between deployments (how often the expiry
sweep and the iCal poller run, which Jetstream instance to use, ...) are
optional: when they are unset, the documented default below is used.

Real environment variables (e.g. set by a hosting provider) win over the
.env file, so production can configure the app without a file on disk.

How it works: EnvironmentVariables (a pydantic-settings model) declares each
variable once, with its name, type, default and validation rule; pydantic
checks them all and reports every problem at once. Settings is the
validated, immutable result the rest of the backend uses, including the
values derived from several variables (CORS origins, public site address,
service DID).

A misconfigured server therefore fails immediately with a clear message
instead of misbehaving later.

To add a setting: add a field to EnvironmentVariables (validation_alias is
the variable name), the same field to Settings, and the variable to
backend/.env.example.

Example:
    >>> from config import load_settings
    >>> load_settings({"IS_PROD": "false", ...}).api_port
    8000
"""

import logging
import os
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import urlparse

from dotenv import load_dotenv
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PlainValidator,
    ValidationError,
    ValidationInfo,
    field_validator,
)
from pydantic_core import ErrorDetails
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
)

from atproto_ids import is_valid_did
from models import BoundingBox

# backend/config.py -> backend/.env, wherever Python is started from.
ENV_PATH = Path(__file__).resolve().parent / ".env"

# Where settings are read from: os.environ, or a plain dict in tests (values
# from dotenv_values() may be None for a bare `NAME` line).
Environ = Mapping[str, str | None]

# Required environment variable names, in one place so code and docs agree.
IS_PROD = "IS_PROD"
PRODUCTION_SITE_URL = "PRODUCTION_SITE_URL"
DEV_CORS_ORIGINS = "DEV_CORS_ORIGINS"
API_HOST = "API_HOST"
API_PORT = "API_PORT"
LOG_LEVEL = "LOG_LEVEL"
DATABASE_PATH = "DATABASE_PATH"
FRONTEND_DIR = "FRONTEND_DIR"
DEV_MODE = "DEV_MODE"
JETSTREAM_ENABLED = "JETSTREAM_ENABLED"

# Optional environment variable names (a default is used when unset).
JETSTREAM_URL = "JETSTREAM_URL"
ICAL_FEED_URLS = "ICAL_FEED_URLS"
ICAL_INTERVAL_SECONDS = "ICAL_INTERVAL_SECONDS"
EXPIRY_INTERVAL_SECONDS = "EXPIRY_INTERVAL_SECONDS"
EXPIRY_GRACE_SECONDS = "EXPIRY_GRACE_SECONDS"
EXPIRY_PURGE_DAYS = "EXPIRY_PURGE_DAYS"
SERVICE_DID = "SERVICE_DID"
PLACE_SEARCH_URL = "PLACE_SEARCH_URL"
PLACE_SEARCH_BOUNDS = "PLACE_SEARCH_BOUNDS"
CAMPUS_BUILDINGS_DIR = "CAMPUS_BUILDINGS_DIR"

# Defaults for the optional variables. Jetstream is the public live feed of
# AT Protocol record changes (see ingest/jetstream.py); this is one of
# Bluesky's public instances.
DEFAULT_JETSTREAM_URL = "wss://jetstream2.us-east.bsky.network/subscribe"
DEFAULT_ICAL_INTERVAL_SECONDS = 900
DEFAULT_EXPIRY_INTERVAL_SECONDS = 60
# 0 hides an event the moment it ends; raise it to keep ended events visible.
DEFAULT_EXPIRY_GRACE_SECONDS = 0
DEFAULT_EXPIRY_PURGE_DAYS = 7
# Photon's public instance: a place search over OpenStreetMap data, built for
# search-as-you-type (see places/place_search.py). Its fair-use policy allows
# an app's own searches; run your own instance for heavy use.
DEFAULT_PLACE_SEARCH_URL = "https://photon.komoot.io/api/"
# The folder of campus building lists that ships with the backend (one CSV
# file per campus; see places/campus_buildings.py). Point
# CAMPUS_BUILDINGS_DIR elsewhere to use other campuses' lists.
DEFAULT_CAMPUS_BUILDINGS_DIR = str(
    Path(__file__).resolve().parent / "places" / "campus_buildings"
)
# This backend's own DID when SERVICE_DID is unset and there is no public
# site (local development): service auth tokens are addressed to it.
DEFAULT_DEVELOPMENT_SERVICE_DID = "did:web:localhost"
_DID_WEB_PREFIX = "did:web:"
# did:web writes a port's ":" as "%3A" (e.g. did:web:a.test%3A8443).
_HOST_PORT_SEPARATOR = ":"
_DID_WEB_ENCODED_PORT_SEPARATOR = "%3A"

# Smallest accepted values: a 0-second polling interval would spin the CPU.
_MIN_INTERVAL_SECONDS = 1
_MIN_NON_NEGATIVE = 0

# Accepted spellings for boolean variables (compared in lower case).
_TRUE_VALUES = {"true", "1", "yes"}
_FALSE_VALUES = {"false", "0", "no"}

# The CORS wildcard: any origin may call the API (development only).
ANY_ORIGIN = "*"

# No cross-origin callers: only pages served by this backend may call it.
SAME_ORIGIN_ONLY: tuple[str, ...] = ()

# URL schemes accepted for web origins / iCal feeds and for Jetstream.
_HTTP_SCHEMES = {"http", "https"}
_WEBSOCKET_SCHEMES = {"ws", "wss"}

# Separator for list-valued variables such as DEV_CORS_ORIGINS.
_LIST_SEPARATOR = ","

# PLACE_SEARCH_BOUNDS names its four edges in this order (Photon's bbox order).
_BOUNDS_EDGE_NAMES = ("west", "south", "east", "north")

# A site address never ends in this, so "https://a.edu/" becomes "https://a.edu".
_TRAILING_SLASH = "/"

# Valid TCP port range.
_MIN_PORT = 1
_MAX_PORT = 65535

# logging level names accepted for LOG_LEVEL.
_LOG_LEVELS = {"CRITICAL", "ERROR", "WARNING", "INFO", "DEBUG"}
_LOG_FORMAT = "%(asctime)s [%(levelname)s] %(name)s: %(message)s"
_LOG_DATE_FORMAT = "%Y-%m-%d %H:%M:%S"

# Problem text for a required variable that is missing or blank; each
# problem is reported as "<VARIABLE_NAME> <problem text>".
_REQUIRED_PROBLEM = "is required"
# pydantic's error type for a required field that has no value.
_PYDANTIC_MISSING_ERROR_TYPE = "missing"
# Named in a problem that pydantic cannot tie to one variable.
_UNKNOWN_VARIABLE_NAME = "configuration"


class ConfigError(ValueError):
    """
    Raised when one or more environment variables are missing or invalid.

    :ivar problems: one human-readable message per bad variable.
    """

    def __init__(self, problems: list[str]):
        """
        Build the error message from every recorded problem.

        :param problems: one human-readable message per bad variable.
        """
        self.problems = problems
        details = "\n  - ".join(problems)
        super().__init__(
            "Invalid backend configuration (see backend/.env.example):"
            f"\n  - {details}"
        )


class Settings(BaseModel):
    """
    Validated backend settings (immutable).

    :ivar is_prod: True when running in production.
    :ivar cors_allowed_origins: origins allowed to call the API; empty means
        same-origin only (no cross-origin callers).
    :ivar public_site_url: the site's public address without a trailing "/"
        (the first PRODUCTION_SITE_URL origin), used to build the OAuth
        client id; None outside production or when it is unset.
    :ivar service_did: this backend's own DID, which service auth tokens
        (proof of who is asking for notifications) are addressed to:
        SERVICE_DID, else did:web:<public site host>, else did:web:localhost.
    :ivar api_host: interface uvicorn binds to, e.g. "127.0.0.1".
    :ivar api_port: TCP port uvicorn listens on.
    :ivar log_level: logging level name, e.g. "INFO".
    :ivar database_path: SQLite file path, or ":memory:" for tests.
    :ivar frontend_dir: folder of static frontend files served at "/".
    :ivar dev_mode: True exposes POST /api/dev/records, which pretends a
        record change arrived from the network (demo mode).
    :ivar jetstream_enabled: True indexes the events users publish on the
        AT Protocol network, read live from Jetstream (a public feed of
        every record change); False indexes only via dev mode and iCal
        imports.
    :ivar jetstream_url: Jetstream WebSocket endpoint (ws:// or wss://).
    :ivar ical_feed_urls: iCal feed URLs polled in the background.
    :ivar ical_interval_seconds: seconds between iCal polling rounds.
    :ivar expiry_interval_seconds: seconds between expiry sweeps.
    :ivar expiry_grace_seconds: seconds an event stays visible after it ends.
    :ivar expiry_purge_days: days an expired event is kept before deletion.
    :ivar place_search_url: the Photon place search endpoint the compose
        form's place suggestions come from (GET /api/places).
    :ivar place_search_bounds: the area place suggestions are limited to,
        e.g. the campus; None turns place search off.
    :ivar campus_buildings_dir: the folder of campus building lists (one
        CSV file per campus), loaded at startup so place suggestions know
        building codes such as "WLH" in "WLH 2005".
    """

    # frozen: settings never change after startup; forbid: a misspelt field
    # name is an error instead of being silently dropped.
    model_config = ConfigDict(frozen=True, extra="forbid")

    is_prod: bool
    cors_allowed_origins: list[str]
    public_site_url: str | None
    service_did: str
    api_host: str
    api_port: int
    log_level: str
    database_path: str
    frontend_dir: str
    dev_mode: bool
    jetstream_enabled: bool
    jetstream_url: str
    ical_feed_urls: list[str]
    ical_interval_seconds: int
    expiry_interval_seconds: int
    expiry_grace_seconds: int
    expiry_purge_days: int
    place_search_url: str
    place_search_bounds: BoundingBox | None
    campus_buildings_dir: str


def load_env_file(path: Path = ENV_PATH) -> bool:
    """
    Load variables from a .env file into os.environ.

    Variables that are already set are left alone (override=False), so the
    real environment always wins over the file.

    :param path: the .env file to read; a missing file is not an error.
    :returns: True if the file existed and was read.
    """
    return load_dotenv(path, override=False)


def _require_text(value: object) -> str:
    """
    Check that a variable's raw value is text.

    :param value: the raw value (always a string when read from Environ).
    :returns: the value, now known to be a string.
    :raises ValueError: when the value is not a string.
    """
    if not isinstance(value, str):
        raise ValueError(f"must be text, got {value!r}")
    return value


def _parse_environment_boolean(value: object) -> bool:
    """
    Parse a true/false variable (true/false, 1/0, yes/no; any case).

    :param value: the raw value.
    :returns: the boolean it spells.
    :raises ValueError: when it is not one of the accepted spellings.
    """
    text = _require_text(value)
    if text.lower() in _TRUE_VALUES:
        return True
    if text.lower() in _FALSE_VALUES:
        return False
    raise ValueError(f'must be "true" or "false", got {text!r}')


# isdecimal() (not isdigit()) accepts exactly the digits int() can read, so
# "²" is reported as a problem instead of crashing int(); it also refuses a
# sign, a decimal point and spaces, like the old isdigit() check did.


def _parse_port_number(value: object) -> int:
    """
    Parse a TCP port number (1-65535).

    :param value: the raw value.
    :returns: the port.
    :raises ValueError: when it is not a port number.
    """
    text = _require_text(value)
    if not text.isdecimal() or not (_MIN_PORT <= int(text) <= _MAX_PORT):
        raise ValueError(
            f"must be a port number from {_MIN_PORT} to {_MAX_PORT}, "
            f"got {text!r}"
        )
    return int(text)


def _parse_log_level_name(value: object) -> str:
    """
    Parse a logging level name such as INFO (any case).

    :param value: the raw value.
    :returns: the upper-cased level, e.g. "INFO".
    :raises ValueError: when it is not a logging level.
    """
    text = _require_text(value)
    if text.upper() not in _LOG_LEVELS:
        levels = ", ".join(sorted(_LOG_LEVELS))
        raise ValueError(f"must be one of {levels}, got {text!r}")
    return text.upper()


def _whole_number_parser(minimum: int) -> Callable[[object], int]:
    """
    Build a parser for whole numbers that must be at least minimum.

    :param minimum: smallest accepted value.
    :returns: a function that parses one raw value.
    """

    def parse_whole_number(value: object) -> int:
        """
        Parse a whole number that must be at least minimum.

        :param value: the raw value.
        :returns: the number.
        :raises ValueError: when it is not a whole number >= minimum.
        """
        text = _require_text(value)
        if not text.isdecimal() or int(text) < minimum:
            raise ValueError(
                f"must be a whole number of at least {minimum}, got {text!r}"
            )
        return int(text)

    return parse_whole_number


def _has_scheme_and_host(value: str, allowed_schemes: set[str]) -> bool:
    """
    True when value is a URL with one of allowed_schemes and a host.

    :param value: the candidate URL, e.g. "https://events.example.edu".
    :param allowed_schemes: accepted schemes, e.g. {"http", "https"}.
    :returns: Whether the scheme is allowed and a host is present.
    """
    parsed = urlparse(value)
    return parsed.scheme in allowed_schemes and bool(parsed.netloc)


def _split_list(value: str) -> list[str]:
    """
    Split a comma-separated value into trimmed, non-empty parts.

    :param value: e.g. "a, b,,c".
    :returns: e.g. ["a", "b", "c"].
    """
    parts = value.split(_LIST_SEPARATOR)
    return [part.strip() for part in parts if part.strip()]


def _parse_websocket_url(value: object) -> str:
    """
    Parse the Jetstream WebSocket URL (ws:// or wss://).

    :param value: the raw value.
    :returns: the URL.
    :raises ValueError: when it is not a ws(s):// URL with a host.
    """
    text = _require_text(value)
    if not _has_scheme_and_host(text, _WEBSOCKET_SCHEMES):
        raise ValueError(f"must be a ws(s):// URL, got {text!r}")
    return text


def _parse_http_url_list(value: object) -> list[str]:
    """
    Parse a comma-separated list of http(s) URLs (empty entries skipped).

    :param value: the raw value.
    :returns: the URLs.
    :raises ValueError: naming every URL that is not http(s).
    """
    urls = _split_list(_require_text(value))
    invalid_urls = [
        url for url in urls if not _has_scheme_and_host(url, _HTTP_SCHEMES)
    ]
    if invalid_urls:
        raise ValueError(
            "must be comma-separated http(s) URLs, "
            f"got {', '.join(invalid_urls)!r}"
        )
    return urls


def _parse_http_url(value: object) -> str:
    """
    Parse one http(s) URL, such as the place search endpoint.

    :param value: the raw value.
    :returns: the URL.
    :raises ValueError: when it is not an http(s) URL with a host.
    """
    text = _require_text(value)
    if not _has_scheme_and_host(text, _HTTP_SCHEMES):
        raise ValueError(f"must be an http(s) URL, got {text!r}")
    return text


def _bounds_from_edges(edges: list[str]) -> BoundingBox | None:
    """
    Build an area from its four edges, as text in west,south,east,north order.

    :param edges: the edges, e.g. ["-117.25", "32.86", "-117.215", "32.895"].
    :returns: the area, or None when there are not four finite, in-range
        numbers.
    """
    try:
        edge_degrees = [float(edge) for edge in edges]
        return BoundingBox(
            **dict(zip(_BOUNDS_EDGE_NAMES, edge_degrees, strict=True))
        )
    except ValueError:
        return None


def _parse_bounding_box(value: object) -> BoundingBox:
    """
    Parse an area given as "west,south,east,north" in degrees, e.g.
    "-117.25,32.86,-117.215,32.895" (longitudes, then latitudes).

    :param value: the raw value.
    :returns: the area.
    :raises ValueError: when it is not four numbers that make an area with
        west < east and south < north.
    """
    text = _require_text(value)
    bounds = _bounds_from_edges(text.split(_LIST_SEPARATOR))
    if (
        bounds is None
        or bounds.west >= bounds.east
        or bounds.south >= bounds.north
    ):
        raise ValueError(
            "must be west,south,east,north in degrees (west < east, "
            f"south < north), got {text!r}"
        )
    return bounds


def _parse_origin_list(value: object) -> list[str]:
    """
    Parse a comma-separated list of http(s) origins, or "*".

    :param value: the raw value.
    :returns: the origins, or [ANY_ORIGIN].
    :raises ValueError: when the list is empty or an origin is invalid.
    """
    text = _require_text(value)
    origins = _split_list(text)
    if origins == [ANY_ORIGIN]:
        return origins
    invalid_origins = [
        origin
        for origin in origins
        if not _has_scheme_and_host(origin, _HTTP_SCHEMES)
    ]
    if invalid_origins or not origins:
        raise ValueError(
            f'must be "*" or comma-separated http(s) origins, got {text!r}'
        )
    return origins


def _parse_did(value: object) -> str:
    """
    Parse a DID such as "did:web:events.ucsd.edu".

    :param value: the raw value.
    :returns: the DID.
    :raises ValueError: when it is not a DID.
    """
    text = _require_text(value)
    if not is_valid_did(text):
        raise ValueError(f"must be a DID, got {text!r}")
    return text


# Field types that parse a raw environment variable string; each parser's
# ValueError becomes one "<VARIABLE_NAME> <message>" problem.
EnvironmentBoolean = Annotated[
    bool, PlainValidator(_parse_environment_boolean)
]
PortNumber = Annotated[int, PlainValidator(_parse_port_number)]
LogLevelName = Annotated[str, PlainValidator(_parse_log_level_name)]
IntervalSeconds = Annotated[
    int, PlainValidator(_whole_number_parser(_MIN_INTERVAL_SECONDS))
]
NonNegativeWholeNumber = Annotated[
    int, PlainValidator(_whole_number_parser(_MIN_NON_NEGATIVE))
]
WebSocketUrl = Annotated[str, PlainValidator(_parse_websocket_url)]
HttpUrlList = Annotated[list[str], PlainValidator(_parse_http_url_list)]
Did = Annotated[str, PlainValidator(_parse_did)]
HttpUrl = Annotated[str, PlainValidator(_parse_http_url)]
Bounds = Annotated[BoundingBox, PlainValidator(_parse_bounding_box)]


class EnvironmentVariables(BaseSettings):
    """
    The backend's environment variables, each parsed and checked.

    Every field's validation_alias is its variable name. Fields shared with
    Settings have the same name there and are copied as they are; the rest
    only feed the values derived in _settings_from().

    :ivar production_site_origins: parsed PRODUCTION_SITE_URL in production;
        None in development or when it is unset.
    :ivar development_cors_origins: parsed DEV_CORS_ORIGINS in development;
        None in production (where it is not needed).
    :ivar configured_service_did: SERVICE_DID, or None when it is unset.
    """

    # validate_default=False: defaults are already valid values, not raw
    # text (pydantic-settings validates them by default).
    model_config = SettingsConfigDict(
        frozen=True, extra="ignore", validate_default=False
    )

    # Order matters: problems are reported in this order, and the CORS
    # validators below read the already-validated is_prod.
    is_prod: EnvironmentBoolean = Field(validation_alias=IS_PROD)
    production_site_origins: list[str] | None = Field(
        default=None, validation_alias=PRODUCTION_SITE_URL
    )
    # validate_default: an unset DEV_CORS_ORIGINS is a problem in development.
    development_cors_origins: list[str] | None = Field(
        default=None, validation_alias=DEV_CORS_ORIGINS, validate_default=True
    )
    configured_service_did: Did | None = Field(
        default=None, validation_alias=SERVICE_DID
    )
    api_host: str = Field(validation_alias=API_HOST)
    api_port: PortNumber = Field(validation_alias=API_PORT)
    log_level: LogLevelName = Field(validation_alias=LOG_LEVEL)
    database_path: str = Field(validation_alias=DATABASE_PATH)
    frontend_dir: str = Field(validation_alias=FRONTEND_DIR)
    dev_mode: EnvironmentBoolean = Field(validation_alias=DEV_MODE)
    jetstream_enabled: EnvironmentBoolean = Field(
        validation_alias=JETSTREAM_ENABLED
    )
    jetstream_url: WebSocketUrl = Field(
        default=DEFAULT_JETSTREAM_URL, validation_alias=JETSTREAM_URL
    )
    ical_feed_urls: HttpUrlList = Field(
        default_factory=list, validation_alias=ICAL_FEED_URLS
    )
    ical_interval_seconds: IntervalSeconds = Field(
        default=DEFAULT_ICAL_INTERVAL_SECONDS,
        validation_alias=ICAL_INTERVAL_SECONDS,
    )
    expiry_interval_seconds: IntervalSeconds = Field(
        default=DEFAULT_EXPIRY_INTERVAL_SECONDS,
        validation_alias=EXPIRY_INTERVAL_SECONDS,
    )
    expiry_grace_seconds: NonNegativeWholeNumber = Field(
        default=DEFAULT_EXPIRY_GRACE_SECONDS,
        validation_alias=EXPIRY_GRACE_SECONDS,
    )
    expiry_purge_days: NonNegativeWholeNumber = Field(
        default=DEFAULT_EXPIRY_PURGE_DAYS, validation_alias=EXPIRY_PURGE_DAYS
    )
    place_search_url: HttpUrl = Field(
        default=DEFAULT_PLACE_SEARCH_URL, validation_alias=PLACE_SEARCH_URL
    )
    place_search_bounds: Bounds | None = Field(
        default=None, validation_alias=PLACE_SEARCH_BOUNDS
    )
    campus_buildings_dir: str = Field(
        default=DEFAULT_CAMPUS_BUILDINGS_DIR,
        min_length=1,
        validation_alias=CAMPUS_BUILDINGS_DIR,
    )

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        """
        Read only the values passed in, never os.environ or a file.

        load_settings() passes the environment in, so tests can use a plain
        dict whatever the developer's shell has set; load_env_file() is
        what reads backend/.env.

        :param settings_cls: this class.
        :param init_settings: the values passed to the constructor.
        :param env_settings: os.environ (not used).
        :param dotenv_settings: a .env file (not used).
        :param file_secret_settings: secret files (not used).
        :returns: the sources to read, in priority order.
        """
        return (init_settings,)

    @classmethod
    def variable_names_by_field(cls) -> dict[str, str]:
        """
        Map each field name to its environment variable name.

        :returns: e.g. {"api_port": "API_PORT", ...}.
        """
        return {
            field_name: str(field_info.validation_alias)
            for field_name, field_info in cls.model_fields.items()
        }

    @field_validator("production_site_origins", mode="plain")
    @classmethod
    def _parse_production_site_url(
        cls, value: object, validation_info: ValidationInfo
    ) -> list[str] | None:
        """
        Parse PRODUCTION_SITE_URL in production; ignore it otherwise.

        Only runs when the variable is set (unset means same-origin only).

        :param value: the raw value.
        :param validation_info: holds the already-validated is_prod.
        :returns: the origins in production, else None.
        :raises ValueError: when an origin is invalid or it is "*".
        """
        if validation_info.data.get("is_prod") is not True:
            return None
        origins = _parse_origin_list(value)
        if origins == [ANY_ORIGIN]:
            raise ValueError(f'cannot be "{ANY_ORIGIN}" in production')
        return origins

    @field_validator("development_cors_origins", mode="plain")
    @classmethod
    def _parse_development_cors_origins(
        cls, value: object, validation_info: ValidationInfo
    ) -> list[str] | None:
        """
        Parse DEV_CORS_ORIGINS in development, where it is required.

        :param value: the raw value, or None when it is unset.
        :param validation_info: holds the already-validated is_prod.
        :returns: the origins in development, else None (production, or
            IS_PROD itself is invalid).
        :raises ValueError: when it is missing or an origin is invalid.
        """
        if validation_info.data.get("is_prod") is not False:
            return None
        if value is None:
            raise ValueError(_REQUIRED_PROBLEM)
        return _parse_origin_list(value)


def _present_variables(
    environ: Environ, variable_names: list[str]
) -> dict[str, str]:
    """
    Pick the backend's variables that are set, with their values trimmed.

    A blank value counts as unset, so a required variable is reported as
    missing and an optional one gets its default. Unrelated variables
    (PATH, HOME, ...) are left out.

    :param environ: where to read variables from.
    :param variable_names: the variables to pick.
    :returns: each set, non-blank variable's trimmed value by name.
    """
    present_variables: dict[str, str] = {}
    for variable_name in variable_names:
        value = environ.get(variable_name)
        if isinstance(value, str) and value.strip():
            present_variables[variable_name] = value.strip()
    return present_variables


def _describe_problem(
    error_details: ErrorDetails, variable_names_by_field: Mapping[str, str]
) -> str:
    """
    Turn one pydantic validation error into "<VARIABLE_NAME> <problem>".

    :param error_details: one entry of ValidationError.errors().
    :param variable_names_by_field: environment variable name by field name.
    :returns: e.g. "API_PORT must be a port number from 1 to 65535, ...".
    """
    error_location = error_details["loc"]
    field_or_variable = (
        str(error_location[0]) if error_location else _UNKNOWN_VARIABLE_NAME
    )
    variable_name = variable_names_by_field.get(
        field_or_variable, field_or_variable
    )
    if error_details["type"] == _PYDANTIC_MISSING_ERROR_TYPE:
        return f"{variable_name} {_REQUIRED_PROBLEM}"
    cause = error_details.get("ctx", {}).get("error")
    if isinstance(cause, ValueError):
        return f"{variable_name} {cause}"
    return f"{variable_name}: {error_details['msg']}"


def _public_site_url(production_site_origins: list[str] | None) -> str | None:
    """
    The site's public address: the first PRODUCTION_SITE_URL origin.

    :param production_site_origins: the parsed production origins, or None
        outside production or when PRODUCTION_SITE_URL is unset.
    :returns: e.g. "https://events.example.edu" (no trailing "/"), or None.
    """
    if not production_site_origins:
        return None
    return production_site_origins[0].rstrip(_TRAILING_SLASH)


def did_web_for_site(site_url: str) -> str:
    """
    The did:web DID of a site, e.g. "https://events.ucsd.edu" gives
    "did:web:events.ucsd.edu" (a port is written as %3A, per did:web).

    :param site_url: the site's public address.
    :returns: its did:web DID.
    """
    host = urlparse(site_url).netloc
    return _DID_WEB_PREFIX + host.replace(
        _HOST_PORT_SEPARATOR, _DID_WEB_ENCODED_PORT_SEPARATOR
    )


def _service_did(
    configured_service_did: str | None, public_site_url: str | None
) -> str:
    """
    Choose this backend's own DID.

    :param configured_service_did: SERVICE_DID, or None when it is unset.
    :param public_site_url: the public site address, or None.
    :returns: SERVICE_DID, else did:web:<public site host>, else
        DEFAULT_DEVELOPMENT_SERVICE_DID.
    """
    if configured_service_did is not None:
        return configured_service_did
    if public_site_url is None:
        return DEFAULT_DEVELOPMENT_SERVICE_DID
    return did_web_for_site(public_site_url)


def _settings_from(environment_variables: EnvironmentVariables) -> Settings:
    """
    Build Settings from validated variables, deriving the combined values.

    Production allows only PRODUCTION_SITE_URL as a CORS origin (none when it
    is unset: SAME_ORIGIN_ONLY); development allows DEV_CORS_ORIGINS.

    :param environment_variables: the validated variables.
    :returns: the validated Settings.
    """
    if environment_variables.is_prod:
        chosen_origins = environment_variables.production_site_origins
    else:
        chosen_origins = environment_variables.development_cors_origins
    public_site_url = _public_site_url(
        environment_variables.production_site_origins
    )
    # Fields with the same name in both models are copied as they are.
    # The place search area is passed as it is: model_dump would turn it
    # into a dict (and pydantic warns about the parsed BoundingBox type).
    shared_values: dict[str, Any] = environment_variables.model_dump(
        include=set(Settings.model_fields) - {"place_search_bounds"}
    )
    return Settings(
        **shared_values,
        cors_allowed_origins=list(chosen_origins or SAME_ORIGIN_ONLY),
        public_site_url=public_site_url,
        place_search_bounds=environment_variables.place_search_bounds,
        service_did=_service_did(
            environment_variables.configured_service_did, public_site_url
        ),
    )


def load_settings(environ: Environ) -> Settings:
    """
    Read and validate every backend setting.

    :param environ: where to read variables from, usually os.environ (after
        load_env_file()). Tests pass a plain dict.
    :returns: The validated Settings.
    :raises ConfigError: listing every missing or invalid variable.
    """
    variable_names_by_field = EnvironmentVariables.variable_names_by_field()
    # Any: the fields' types are the parsed values (bool, int, ...); what
    # goes in is the raw text, which the fields' validators parse.
    present_variables: dict[str, Any] = _present_variables(
        environ, list(variable_names_by_field.values())
    )
    try:
        environment_variables = EnvironmentVariables(**present_variables)
    except ValidationError as validation_error:
        raise ConfigError(
            [
                _describe_problem(error_details, variable_names_by_field)
                for error_details in validation_error.errors()
            ]
        ) from validation_error
    return _settings_from(environment_variables)


def load_settings_from_environment(env_path: Path = ENV_PATH) -> Settings:
    """
    Load backend/.env into os.environ, then read and validate settings.

    :param env_path: the .env file to read; a missing file is not an error.
    :returns: The validated Settings.
    :raises ConfigError: listing every missing or invalid variable.
    """
    load_env_file(env_path)
    return load_settings(os.environ)


def configure_logging(settings: Settings) -> None:
    """
    Set up the root logger at the configured level.

    :param settings: the validated settings; only log_level is used.
    """
    logging.basicConfig(
        level=settings.log_level,
        format=_LOG_FORMAT,
        datefmt=_LOG_DATE_FORMAT,
    )
