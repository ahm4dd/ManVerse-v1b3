# AUR package template (`manverse-bin`)

`manverse-bin` extracts the native Tauri binary and desktop assets from the official `ManVerse_<version>_amd64.deb` release artifact (no `fuse2` / AppImage wrapper required).

Update `pkgver`, `pkgrel`, `PKGBUILD`, and `.SRCINFO` automatically with:

```bash
pnpm bump:packaging -- --version <x.y.z> --deb /path/to/ManVerse_<x.y.z>_amd64.deb --skip-winget --skip-scoop
```

On Arch Linux, you can also verify `.SRCINFO` with:

```bash
makepkg --printsrcinfo > .SRCINFO
```

Publish the contents of this folder to the AUR Git repository (`master` branch).
