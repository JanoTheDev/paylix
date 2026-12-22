# ruby check/check.rb, in samples/webhooks
require_relative "../verify"

body = File.binread("vector.json")
header = File.read("vector.txt")
secret = "whsec_paylix_docs_example"
now = 1_767_225_600
check = ->(name, ok) { ok or abort("failed: #{name}") }
check["vector", verify_webhook(body, header, secret, now)]
check["second v1 part", verify_webhook(body, header.sub("v1=", "v1=#{"0" * 64},v1="), secret, now)]
check["five minutes", verify_webhook(body, header, secret, now + 300)]
check["too old", !verify_webhook(body, header, secret, now + 301)]
check["from the future", !verify_webhook(body, header, secret, now - 301)]
check["changed body", !verify_webhook("#{body} ", header, secret, now)]
check["other secret", !verify_webhook(body, header, "whsec_other", now)]
check["empty secret", !verify_webhook(body, header, "", now)]
["", "t=", "v1=", "t=x,v1=y", "t=1767225600", "t=1767225600,v1", "t=#{"9" * 5000},v1=y"].each { |junk| check[junk, !verify_webhook(body, junk, secret, now)] }
puts "ruby ok"
