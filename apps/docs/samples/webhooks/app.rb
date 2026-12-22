require "json"
require "sinatra"
require_relative "verify"

post "/webhooks/paylix" do
  payload = request.body.read # the raw body
  header = request.env["HTTP_X_PAYLIX_SIGNATURE"].to_s
  halt 400, "Invalid signature" unless verify_webhook(payload, header, ENV.fetch("PAYLIX_WEBHOOK_SECRET"))

  event = JSON.parse(payload)
  # "Send test" signs example data with the live secret too: only a test server may use it.
  halt 200, "ok" if !event["livemode"] && ENV["ACCEPT_TEST_EVENTS"] != "true"
  puts "Paid: #{event["data"]["paymentId"]}" if event["event"] == "payment.confirmed"
  "ok"
end
