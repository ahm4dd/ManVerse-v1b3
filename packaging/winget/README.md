# Winget manifests

Update version, installer URL, and SHA256 hash automatically after a Windows release build:

```bash
pnpm bump:packaging -- --version <x.y.z> --setup /path/to/ManVerse_<x.y.z>_x64-setup.exe --skip-aur --skip-scoop
```

Submit the updated manifests to:
https://github.com/microsoft/winget-pkgs
