# Scoop manifest

Update version, installer URL, and SHA256 hash automatically after a Windows release build:

```bash
pnpm bump:packaging -- --version <x.y.z> --setup /path/to/ManVerse_<x.y.z>_x64-setup.exe --skip-aur --skip-winget
```

Shortcuts are `$dir`-relative (`ManVerse.exe`) and installs include a clean `uninstall.exe` entry. Publish `manverse.json` to your Scoop bucket repository (e.g., `scoop-manverse`).
