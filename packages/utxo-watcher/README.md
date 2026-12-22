# @paylix/utxo-watcher

**Not available yet.** This is a library; the only service that uses it,
`packages/utxo-indexer`, stops as soon as you start it.

It is meant to watch Bitcoin and Litecoin addresses, but Paylix cannot take a payment in either coin today: a server does not
offer these networks, Paylix has no source for the exchange rate, and nothing
here has been tried against a live network. If it ran, money sent to it could go
unnoticed. The code stays here as a start for that work.

Every EVM network Paylix lists does work; those are handled by
`packages/indexer`.
