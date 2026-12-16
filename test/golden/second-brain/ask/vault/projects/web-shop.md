# Web shop

Status: building the checkout.

## Decisions

- 2026-11-20: Checkout takes card payments through Paylane. Sam Lee decided it after the vendor review.
- 2026-11-27: Orders ship from the Leipzig warehouse.

## Open

- [ ] Budget review with finance next week; the draft is in [budget draft](<../../outside.md>)

## Commitments

- [ ] Send the checkout test plan [owe:: [[Sam Lee]]] [due:: 2026-12-12] (source: chat)
- [x] Book the warehouse visit [owe:: [[Sam Lee]]] [completion:: 2026-12-02] (source: chat)
- [ ] Share the vendor review notes [owe:: [[Sam Lee]]] (source: chat)

## Log

- 2026-11-30 Set up the checkout repository. (source: session web-shop 2026-11-30)
- 2026-12-03 Wired the Paylane sandbox into the checkout. (source: session web-shop 2026-12-03)
- 2026-12-05 Card payments pass in the sandbox; refunds fail with a 422. (source: session web-shop 2026-12-05)
- 2026-12-05 Next step: fix the refund call, then send Sam Lee the checkout test plan. (source: session web-shop 2026-12-05)

## Tasks

- [ ] Fix the refund call that fails with a 422 (source: session web-shop 2026-12-05)
- [x] Wire the Paylane sandbox into the checkout [completion:: 2026-12-03] (source: session web-shop 2026-12-03)
