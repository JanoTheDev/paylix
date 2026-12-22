// go test, in a module that holds the files of samples/webhooks
package main

import (
	"os"
	"strings"
	"testing"
	"time"
)

func TestVerifyWebhook(t *testing.T) {
	body, _ := os.ReadFile("vector.json")
	raw, _ := os.ReadFile("vector.txt")
	header, secret, now := string(raw), "whsec_paylix_docs_example", int64(1767225600)
	two := strings.Replace(header, "v1=", "v1="+strings.Repeat("0", 64)+",v1=", 1)
	for _, c := range []struct {
		name, body, header, secret string
		now                        int64
		want                       bool
	}{
		{"vector", string(body), header, secret, now, true},
		{"second v1 part", string(body), two, secret, now, true},
		{"five minutes", string(body), header, secret, now + 300, true},
		{"too old", string(body), header, secret, now + 301, false},
		{"from the future", string(body), header, secret, now - 301, false},
		{"changed body", string(body) + " ", header, secret, now, false},
		{"other secret", string(body), header, "whsec_other", now, false},
		{"empty secret", string(body), header, "", now, false},
		{"no header", string(body), "", secret, now, false},
		{"no signature", string(body), "t=1767225600", secret, now, false},
		{"v1 without a value", string(body), "t=1767225600,v1", secret, now, false},
		{"long time", string(body), "t=" + strings.Repeat("9", 5000) + ",v1=y", secret, now, false},
		{"junk", string(body), "t=x,v1=y", secret, now, false},
	} {
		if got := VerifyWebhook([]byte(c.body), c.header, c.secret, time.Unix(c.now, 0)); got != c.want {
			t.Errorf("%s: got %v", c.name, got)
		}
	}
}
