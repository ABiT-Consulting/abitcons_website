# W13 PWA server/UI integration contract

## Source checkpoint

The PWA candidate now contains a disabled manifest, independently bundled Staff bootstrap, static-only worker, unchanged hash-pinned icons, a disabled configuration and an unconfigured landing page. Vite uses the existing root package lock. The full ValidateSupportCandidate job packages/publishes this PWA using its existing locked root Vite installation. Native OS jobs no longer own PWA publication, so packagePlatforms=false with validationScope=full validates the integrated PWA without repeating the verified native builds from10745. When native jobs are requested, the PWA artifact is still published only once by full validation.

The committed manifest opens only `/support-dev/unconfigured.html`. No approved DEV hostname or reviewed flag is invented. The package is not installed or registered by the CI job.

## Root server API

`createSupportPlatformService({rootDir, erpSite, configuration:null, assetRoot:null, authorizeStaff})` in `server/support-platforms.js` exports:

- `getState(request)`: calls the current server authorization callback every time and requires canonical Staff (including Admin's Assignee capability) for the same ERP site. Client and foreign-site identities are denied. It returns explicit `available:false`, `configuration:null` and `REVIEWED_DEV_CONFIGURATION_REQUIRED` with no reviewed config. A valid reviewed config but missing complete artifact returns `PWA_ARTIFACT_INSTALLATION_REQUIRED`.
- `staticAsset(pathname)`: only exact `/support-dev/manifest.webmanifest`, `sw.js`, `bootstrap.js`, two icons and `unconfigured.html`. It does not expose configuration files, tokens, sessions, package manifests, private paths or business data. Files must be regular, bounded files inside the explicitly configured artifact directory; symlink/path escapes are rejected.

The default artifact directory is `<rootDir>/platforms/support-dev/pwa/dist`; an installed Azure artifact directory can be passed explicitly. The compiled bootstrap and static package must be copied there together; Vite's generated bootstrap alone is not a complete installed package. Do not point it at any unrelated application tree.

The optional plain Node `createSupportPlatformRoutes({service,sendJson})` mounts `GET /api/support/platforms` plus the exact public static assets. Other methods are rejected. Unknown static paths return404. Static assets are public non-secret files; authenticated business APIs continue to enforce their existing permissions. The service worker response explicitly includes `Service-Worker-Allowed: /`; all served package metadata/assets use `Cache-Control: no-store`. The worker itself permits only exact hash-matched icon caching.

Configuration comes only from a reviewed server-side DEV file/reference selected by root integration. It is validated by the same native runtime policy: HTTPS, exact canonical origin, separate DEV identity, no known production host, no unknown secret fields. A browser installation call independently checks that the configured origin equals its real current page origin. No hostname from an inbound request can overwrite the reviewed configuration.

## Root frontend API

`src/support-platforms-ui.js` reuses `supportWorkspaceAccess` and exports:

```js
renderSupportPlatformControls({ identity, state });
const controller = createSupportPlatformInstallController({
  identity, state, browser: window, document,
  refreshState: () => authenticatedFetchJson("/api/support/platforms", { method: "GET" }),
});
controller.prepare();
await controller.install({ userInitiated: true });
controller.status();
controller.dispose();
```

The root keeps its existing authenticated fetch/session ownership. The module does not read, copy or persist credentials. Fetch state only after current Staff login. Render the controls only in the Staff workspace. Client rendering returns an empty string. Bind the existing click dispatcher to `data-support-platform-action="install-pwa"`; do not create a Client tab or alter Client forms/navigation.

`prepare()` adds the Support manifest only when no other manifest exists. It refuses to replace another application's manifest. It listens for the browser's install events, but does not register a service worker automatically. `install()` requires a click, performs a fresh authenticated Staff state readback and requires the exact current page/configuration origin before registering the worker. The worker installer also refuses to replace another application's existing worker. Dispose the controller on logout, Staff identity change or leaving the associated Staff surface.

A browser prompt accepted by the user is `INSTALL_PROMPT_ACCEPTED`, not evidence that installed-device workflows passed. The controller observes `appinstalled` separately; even after that event `installedWorkflowVerified:false` remains. Browsers without a deferred prompt return `BROWSER_INSTALL_ACTION_REQUIRED` for their own Install/Add to Home Screen UI. Native iPhone/iPad acceptance remains separate.

The standalone bundled `bootstrap.js` exports the same controller/renderer and `loadSupportPlatformState(authenticatedFetchJson)`. It delegates all authentication to the portal's existing request adapter and has no automatic side effects or login clone.

## Validation and acceptance boundary

Eight new focused cases in `tests/support-platforms-service.test.mjs` cover current Staff/Admin/Client identity, disabled/missing-artifact behavior, strict public path/symlink rules, canonical origin, explicit user action, fresh authorization before installation, preservation of another manifest, prompt versus observed installation, disposal, credential-free bootstrap delegation, and logout during awaited worker registration without a stale install prompt. They supplement the13 native/PWA policy cases; execution evidence must come from Azure.

Open: reviewed actual HTTPS DEV origin, installed complete artifact and root wiring, browser/device installation, offline/resume behavior, native ERP timer workflow from the installed PWA, and T27/T28 acceptance. No PWA/native package is Completed from this source checkpoint alone.
