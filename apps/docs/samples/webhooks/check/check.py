"""python check/check.py, in samples/webhooks"""
from pathlib import Path
import sys

sys.path.insert(0, ".")
from verify import verify_webhook  # noqa: E402

body = Path("vector.json").read_bytes()
header = Path("vector.txt").read_text()
secret, now = "whsec_paylix_docs_example", 1767225600
bad = header.replace("v1=", "v1=" + "0" * 64 + ",v1=")
assert verify_webhook(body, header, secret, now)
assert verify_webhook(body, bad, secret, now), "second v1 part"
assert verify_webhook(body, header, secret, now + 300)
assert not verify_webhook(body, header, secret, now + 301), "too old"
assert not verify_webhook(body, header, secret, now - 301), "from the future"
assert not verify_webhook(body + b" ", header, secret, now), "changed body"
assert not verify_webhook(body, header, "whsec_other", now), "other secret"
assert not verify_webhook(body, header, "", now), "empty secret"
for junk in ("", "t=", "v1=", "t=x,v1=y", "t=1767225600", "t=²,v1=é", "t=1767225600,v1", "t=" + "9" * 5000 + ",v1=y"):
    assert not verify_webhook(body, junk, secret, now), junk
print("python ok")
