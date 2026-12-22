import hashlib
import hmac
import time


def verify_webhook(payload: bytes, header: str, secret: str, now: int | None = None) -> bool:
    parts = [part.strip().partition("=") for part in header.split(",")]
    sent = next((value for key, _, value in parts if key == "t"), "")
    now = int(time.time()) if now is None else now
    if not secret or not (sent.isascii() and sent.isdigit() and len(sent) < 13) or abs(now - int(sent)) > 300:
        return False

    signed = sent.encode() + b"." + payload
    expected = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest().encode()
    # There are two v1 values while a secret is being replaced.
    return any(hmac.compare_digest(value.encode(), expected) for key, _, value in parts if key == "v1")
