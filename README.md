# ushering-app

- `/` members' web app, `leader/` leader app for computers.
- `get/` one download link for every device: https://kyledandrielpunaduan-create.github.io/ushering-app/get/
  Also the whole site of Cloudflare Pages (project `usheringministry`, output folder `get`, no build command), which follows `main` by itself. The folder must not use files outside it.
  New APK: put it in `get/`, delete the old one, then change `APK` in `get/get.js` and the link in the `noscript` part of `get/index.html`. Never an APK older than 1.54 (another app name; older than 1.48 they also hold names).
