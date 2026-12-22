# @paylix/solana-indexer

**Not available yet.** This service stops as soon as you start it.

It is meant to watch Solana for payments and to charge subscriptions there, but
Paylix cannot take a payment on Solana today: a server does not offer the
network, the programs in `packages/solana-program` are not deployed, and nothing
here has been tried against a live network. If it ran, money sent to it could go
unnoticed. The code stays here as a start for that work.

Every EVM network Paylix lists does work; those are handled by
`packages/indexer`.
