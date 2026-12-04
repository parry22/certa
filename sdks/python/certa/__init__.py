"""WeaveOS: guaranteed-rate USDC/EURC locks on Arc."""

from .client import DEFAULT_BASE_URL, Certa, GoogleSignIn
from .errors import CertaError
from .webhooks import SIGNATURE_HEADER, construct_event, verify_webhook

__all__ = [
    "DEFAULT_BASE_URL",
    "SIGNATURE_HEADER",
    "Certa",
    "CertaError",
    "GoogleSignIn",
    "construct_event",
    "verify_webhook",
]
__version__ = "0.2.0"
