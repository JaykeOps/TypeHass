# Changelog

## [0.1.0] - 2026-12-01

### Features

- **ci:** Working dagger commit lint
- **sdk:** Sync TypeHass SDK into Home Assistant config

### Bug fixes

- **addon:** Drop type re-export of a module that is never generated
- **sdk:** Align generated helpers with SDK import layout
- Ha_input_select.ts
- Generated path
- **run.sh:** Load supervisor env in startup script
- **Dockerfile:** Install Deno in Home Assistant base image
- **Dockerfile:** Use compatible Deno binary in Home Assistant image.
- **Dockerfile:** Corrected deno binary path
- **config.yaml:** Removed watchdog configuration

### Other changes

- **addon:** Pin Deno in the Add-on image
- **addon:** Link the images to the GitHub repository
- **addon:** Take the version only from the BUILD_VERSION build arg
- Updated docker image to conform home assistant docs
