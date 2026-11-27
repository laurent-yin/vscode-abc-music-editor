# abc2svg updates

- Never manually edit or patch files in `lib/`. abc2svg updates can overwrite
  local changes at any time. Only replace bundled files through the update
  workflow; report abc2svg defects upstream instead of editing vendor originals.
- Use `npm run update:abc2svg`; it invokes `../update_abc2svg.sh`, synchronizes the
  full distribution and runs tests.
- Keep bundled JavaScript unminified. The updater must clean generated JavaScript
  targets before rebuilding with `NOMIN=1 ninja -v`.
- Synchronize distributable files, not the checkout. Preserve extension-specific
  assets and use `vendor/abc2svg-manifest.json` to track upstream-owned files.
- Never bundle local changes from the upstream checkout; report defects upstream.
- Temporary fixes belong in versioned `patches/abc2svg/*.patch` files, applied
  only to the build copy in `out/lib/`. Never patch `lib/` or the upstream source.
- Preview, tests and packaged extensions must load only `out/lib/` assets.
  Changed or obsolete patch context must fail the build, not silently skip a fix.
- Follow the [development workflow](../docs/development.md#updating-abc2svg).
