CI/local packaging extracts the pinned official MariaDB Windows build here
(see packaging/mariadb-pin.json for version + SHA-256; verify with
scripts/verify-packaging.mjs). It is bundled as resources/mariadb.
Windows packaging FAILS if bin/mariadbd.exe is absent: standalone MEDORA
never downloads a database engine on the user's PC.
