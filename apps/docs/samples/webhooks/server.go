package main

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"os"
	"time"
)

func paylixWebhook(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	header := r.Header.Get("x-paylix-signature")
	if !VerifyWebhook(body, header, os.Getenv("PAYLIX_WEBHOOK_SECRET"), time.Now()) {
		http.Error(w, "Invalid signature", http.StatusBadRequest)
		return
	}

	var event struct {
		ID       string          `json:"id"`
		Event    string          `json:"event"`
		Livemode bool            `json:"livemode"`
		Data     json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(body, &event); err != nil {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	// "Send test" signs example data with the live secret too: only a test server may use it.
	if !event.Livemode && os.Getenv("ACCEPT_TEST_EVENTS") != "true" {
		return
	}
	if event.Event == "payment.confirmed" {
		log.Println("Paid:", string(event.Data))
	}
	w.WriteHeader(http.StatusOK)
}

func main() {
	http.HandleFunc("/webhooks/paylix", paylixWebhook)
	log.Fatal(http.ListenAndServe(":3000", nil))
}
