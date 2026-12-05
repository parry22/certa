"""WeaveOS Python client: guaranteed-rate USDC/EURC locks on Arc."""

from .client import DEFAULT_BASE_URL, GoogleSignIn, WeaveOS
from .errors import WeaveOSError
from .webhooks import SIGNATURE_HEADER, construct_event, verify_webhook

__all__ = [
    "DEFAULT_BASE_URL",
    "SIGNATURE_HEADER",
    "GoogleSignIn",
    "WeaveOS",
    "WeaveOSError",
    "construct_event",
    "verify_webhook",
]
__version__ = "0.2.0"
