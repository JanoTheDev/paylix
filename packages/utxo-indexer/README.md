# @paylix/utxo-indexer

**Not available yet.** This service and its backfill command stop as soon as you start them.

It is meant to record Bitcoin and Litecoin payments, but Paylix cannot take a payment in either coin today: a server does not
offer these networks, Paylix has no source for the exchange rate, and nothing
here has been tried against a live network. If it ran, money sent to it could go
unnoticed. The code stays here as a start for that work.

Every EVM network Paylix lists does work; those are handled by
`packages/indexer`.
