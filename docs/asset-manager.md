# STFC asset manager

Double-click Start-Asset-Manager.cmd or run `npm run assets:manager` from the repository. Open http://127.0.0.1:5178/ if the browser does not open. Close the terminal to stop the server after scans finish.

The local Python environment needs UnityPy 1.25.4 and Flask 3.1.3. Install on a new machine with `python -m pip install UnityPy==1.25.4 Flask==3.1.3`.

The first launch creates asset-cache.sqlite in the repository. Later launches reuse that catalog. Select **Rescan cache** after a game update. Alternatively, run `npm run assets:scan` with the manager stopped. Run only one scan at a time. Changes compare file size and modification time with the previous scan. A new Unity hash directory appears as a new bundle and the prior directory as removed. A second scan resets the change labels. Failed bundles are retried on the next scan.

Search matches literal text across Unity names, listed internal paths and cache paths. Select **All types** to include prefabs, materials and other non-image objects. Unity does not list paths for every object. Preview generation reads the original bundle on demand. Missing dependencies or unsupported textures can prevent individual previews. No game files are modified or copied into the web build.

Run `python tools/test_asset_manager.py` to check change tracking against a temporary database.
