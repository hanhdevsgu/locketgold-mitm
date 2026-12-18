# LocketGold (code bundle 2026-12-17)

## Muc tieu da xu ly
- Huy hieu Locket Gold bat len bi tu tat.
- Photobooth 4 tam chup 1 tam ma "rua" het 4 o / ket qua xau.
- Ghi am bao "khong the ghi".

## File chinh
- `locketgold.mjs` - MITM server (DoH + TLS SNI, patch RevenueCat/RemoteConfig/Locket API, Firestore gRPC badge patch, Photobooth 4-shot engine, WS tunnel, moment guard, local asset serving).
- `locketgold-image.ps1` - compositor anh (collage/step/single/sticker) cho photobooth/frame.
- `locketgold-start.ps1` / `locketgold-start.bat` / `Chay-LocketGold.bat` - script chay.
- `photobooth-local.mjs` - local photobooth web studio proxy/cache.
- `build-pb-assets.mjs` - tai/render frame overlay that tu `locketgoldvn.cloud` vao `locketgold-data/assets/real`.
- `gen-locket-assets.mjs` - asset generator cu.
- `locketgold-data/assets/real/` - `pb-map.json` + `overlay/*.png` + `stickers/*.png` (asset that dung cho photobooth/frame).

## Da sua (code da nam trong bundle nay)

### 1) Photobooth 4 tam (root cause)
- Nguyen nhan cu: `locketgold-image.ps1` mode `fourcut` cat cung 1 anh thanh 4 o va ve khung gia; server tra cung 1 kieu ket qua cho moi lan chup => 4 tam bi "rua" giong nhau/xau.
- Sua:
  - `handlePhotoboothLocal` (trong `locketgold.mjs`) thanh state machine 4-shot theo `filter_id`.
  - Tam 1-3: luu anh goc, tra card buoc "Bam nut X roi chup tam tiep theo" + thumbnail cac tam da chup (dung flow app: chup -> bam X -> chup tiep).
  - Tam 4: ghep 4 anh khac nhau vao khung that (overlay PNG + slot geometry) roi tra collage cuoi.
  - Log day du request `generateFilteredImage` vao `locketgold-data/photobooth-requests.jsonl`.
  - Asset that lay tu studio `locketgoldvn.cloud` (`/api/studio` + overlay SVG/WebP) va sticker that tu `uplocket.io.vn`.

### 2) Badge Gold tu tat
- Nguyen nhan xac dinh: app co `CurrentUserClientLive` / Firestore current-user listener (`profileBadgeEnabled`...) nen Firestore snapshot co the ghi de trang thai badge sau khi API tra ve.
- Sua:
  - Them MITM `firestore.googleapis.com` (TLS SNI router + `http2.createSecureServer` cho gRPC).
  - Proxy gRPC Listen stream, parse frame protobuf, patch `ListenResponse.document_change.document` (field 3/1) va bom `badge:"locket_gold"` vao document `users/i4bCKsJ3OqbBwlmvvJPP8jbLyr72`.
  - `changeProfileInfo` tra shape Nightmarket: `{ "data": { "badge":"locket_gold","badge_tier":"gold","is_gold":true,"success":true }, "result": { ... } }`.
  - Log Firestore debug vao `locketgold-data/firestore-debug.jsonl`.

### 3) Mic / ghi am "khong the ghi"
- RC/CameraConfig da ep: `camera_microphone_enabled=true`, `microphone_enabled=true`, `video_sound_enabled=true`, `default_video_muted=false`, va JSON `camera` co `microphone_enabled/microphoneEnabled/audio_enabled/record_audio`.
- Chuoi app cho case nay: `Microphone permissions are required to record audio.` / `Please enable microphone permissions in your device settings.` => day la quyen iOS, server khong cap duoc.

## Evidence da kiem tra
- `node --check locketgold.mjs` pass.
- Server da restart va chay voi code moi. Log:
  - `intercept: api.revenuecat.com, api.locketcamera.com, firebaseremoteconfig.googleapis.com, firebaseremoteconfigrealtime.googleapis.com, firebaseinstallations.googleapis.com, firestore.googleapis.com, us-central1-locket-4252a.cloudfunctions.net -> 192.168.1.245`
  - `profile: http://192.168.1.245:8787` (`/api/status` OK)
- Photobooth compositor test that:
  - `OK collage 1600 x 1600` (collage_strawberry.jpg 1600x1600)
  - `OK collage 1254 x 1254` (collage_denim.jpg 1254x1254)
  - `OK step 2/4` (step_2_strawberry.jpg 1200x1200)
  - `OK single 1080 x 1080`
  - `OK sticker`
- Asset that da build: `fourcut 10 single 17 stickers 34 frames 25` (`pb-map.json`).

## Can Ash kiem tra tren iPhone (manual)
1. Dam bao DNS/profile dang tro ve IP may hien tai: `192.168.1.245` (IP co the doi, xem panel).
2. Mo Locket, vao cai dat bat/tat huy hieu Gold 1 lan; xem `locketgold-data/firestore-debug.jsonl` co dong `patched:` cho `users/i4bCKsJ3OqbBwlmvvJPP8jbLyr72`.
3. Photobooth 4 tam: chon 1 filter photobooth, chup tam 1 -> bam X -> chup tam 2 -> bam X -> chup tam 3 -> bam X -> chup tam 4; tam 4 phai ra collage 4 anh khac nhau.
4. Mic: iPhone `Settings > Locket > Microphone = ON`, roi thu quay video co tieng.

## Gioi han / can xac nhan them
- Badge: da co fix Firestore nhung can xac nhan tren may that bang log `patched:` sau khi toggle.
- Mic: neu iOS da bat quyen ma van bao loi, can log them luc quay (endpoint/loi cu the).
- GitHub: may nay chua co `git/gh` nen chua push duoc. Khi push, KHONG dua `ca.key.pem`, `auth-tokens.jsonl`, token/log ca nhan.
