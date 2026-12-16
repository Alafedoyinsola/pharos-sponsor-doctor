## Fee attribution

| Tx | Sender | Status | Fee (PHRS) | Sender Δ | Outcome | Paid by |
|---|---|---|---|---|---|---|
| [0x1841d64e…](https://atlantic.pharosscan.xyz/tx/0x1841d64e0150560b57fed05cbc87a6ee6d20fa9164a1ec21902f67b040bb1d59) | 0x3Fe912… | success | 0.000060527 | 0.0 | SPONSORED_OK | sponsor |
| [0x104e1957…](https://atlantic.pharosscan.xyz/tx/0x104e1957616b2e97797e0d938c2d8b07889dbf81f40e8613d8163147bb13a25b) | 0x3Fe912… | success | 0.000043792 | 0.0 | SPONSORED_OK | sponsor |
| [0xba7c5f3f…](https://atlantic.pharosscan.xyz/tx/0xba7c5f3fe7908d7baa4972c9b920ca2713321951beecec0ab5c4cba957fc4063) | 0xDeEe3B… | success | 0.000060527 | 0.0 | SPONSORED_OK | sponsor |
| [0xf4c3817e…](https://atlantic.pharosscan.xyz/tx/0xf4c3817e2412e8d0f406e6838bf8e92728b350398c3569469cec7ff523b1a89e) | 0x41362e… | failed | 0.000060242 | 0.0 | SPONSORED_APP_REVERT | sponsor |
| [0x1f89bd27…](https://atlantic.pharosscan.xyz/tx/0x1f89bd2745eb8f89cde60843e5cfea12cd0f773a1907762ca54a703cacb17946) | 0x3Fe912… | success | 0.000043792 | 0.0 | SPONSORED_OK | sponsor |
| [0x62a8f33a…](https://atlantic.pharosscan.xyz/tx/0x62a8f33ad34235754f4f7d852fb1e78d195c09fc69eff05a700e4f21a1fabf28) | 0x41362e… | success | 0.000043792 | 0.0 | SPONSORED_OK | sponsor |
| [0xc5cfeaf9…](https://atlantic.pharosscan.xyz/tx/0xc5cfeaf99ab19f03b5a31c89bf46d276ea8452f36c34f8465ffe17752afc0ad9) | 0x41362e… | failed | 0.000034942 | -0.000034942 | REJECTED_SENDER_PAID | sender |

Method: sender balance read at block N-1 and N (archive RPC); value transfers added back; other same-block txs from the sender are subtracted. Sender Δ = 0 ⇒ sponsor paid; Sender Δ = −fee ⇒ sender paid.
