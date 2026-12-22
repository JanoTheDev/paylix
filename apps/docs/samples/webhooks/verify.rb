require "openssl"

def verify_webhook(payload, header, secret, now = Time.now.to_i)
  parts = header.split(",").map { |part| part.strip.split("=", 2) }
  sent = parts.assoc("t")&.last.to_s
  return false if secret.to_s.empty? || !sent.match?(/\A\d+\z/) || (now - sent.to_i).abs > 300

  expected = OpenSSL::HMAC.hexdigest("SHA256", secret, "#{sent}.#{payload}")
  # There are two v1 values while a secret is being replaced.
  parts.any? { |key, value| key == "v1" && OpenSSL.secure_compare(value.to_s, expected) }
end
