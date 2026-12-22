import json
import os

from flask import Flask, request

from verify import verify_webhook

app = Flask(__name__)


@app.post("/webhooks/paylix")
def paylix_webhook():
    payload = request.get_data()  # the raw bytes
    header = request.headers.get("x-paylix-signature", "")
    if not verify_webhook(payload, header, os.environ["PAYLIX_WEBHOOK_SECRET"]):
        return "Invalid signature", 400

    event = json.loads(payload)
    if event["event"] == "payment.confirmed":
        print("Paid:", event["data"]["paymentId"])
    return "ok"
