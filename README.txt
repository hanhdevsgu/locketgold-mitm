LocketGold code bundle (2026-12-17)
- locketgold.mjs: main MITM server (DoH+TLS SNI, RC/RevenueCat patch, Firestore gRPC badge patch, Photobooth 4-shot engine, WS tunnel, moment guard)
- locketgold-image.ps1: image compositor (collage/step/single/sticker) for Photobooth + frames
- locketgold-start.ps1 / .bat: start server
- photobooth-local.mjs: local photobooth web studio proxy/cache
- build-pb-assets.mjs: downloads/renders real frame overlays from locketgoldvn.cloud into locketgold-data/assets/real
- gen-locket-assets.mjs: legacy generated assets
- locketgold-data/assets/real: pb-map.json + overlay PNGs + stickers used by photobooth/frame handler

Run (admin for port 443): node locketgold.mjs
Control panel: http://<ip>:8787
