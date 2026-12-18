# W15 root build dependency review — 2026-12-02

Package: W15 / TASK-2026-06512 (hardening).

Reviewed source: df2f1f64086e4db100da15b40e0c93ef67848605 on dev/support-v2-w01-20261201.

This is a primary-source upgrade proposal, prepared while the integration owner obtains the authoritative Azure npm audit. It is not an applied update or a passing audit. No package file, original DevPulse/Hafilat source, active service or production deployment was changed for this research. No local npm audit/install/test/build ran.

## Current locked build dependencies

The root manifest has one development dependency, vite:^5.4.0. Its lock resolves Vite5.4.21, esbuild0.21.5, Rollup4.55.2, PostCSS8.5.6, nanoid3.3.11 and source-map-js1.2.1. The current Support Azure pipeline uses Node24.x.

The integration owner's Azure10750 npm-ci observation reported six vulnerable packages, one moderate and five high. Exact audit JSON and package attribution must come from Azure; the maintainer advisories below independently establish affected/fixed ranges.

## Primary advisory evidence

| Package | Relevant first patched version | Official source |
| --- | --- | --- |
| Vite | 6.4.6 | https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7 |
| Rollup | 4.59.0 on the existing major | https://github.com/rollup/rollup/security/advisories/GHSA-mw96-cpmx-2vgc |
| esbuild npm | 0.25.0 for the existing CORS advisory | https://github.com/evanw/esbuild/security/advisories/GHSA-67mh-4wv8-2f99 |
| PostCSS | 8.5.23, including the incomplete earlier fix | https://github.com/postcss/postcss/security/advisories/GHSA-fxqj-rqcc-2cmp |
| nanoid | 3.3.12 on the existing major | https://github.com/ai/nanoid/security/advisories/GHSA-xwg4-73v4-xw9w |
| source-map-js | 1.2.2 | https://github.com/7rulnik/source-map-js/releases/tag/v1.2.2 |

Vite's November10 maintainer advisory affects versions through6.4.5 and identifies6.4.6 as patched. It describes code execution when the Vite development server is exposed to the network. This is a dependency finding; no exposed Vite server or successful exploit was established in this investigation. Do not stop at6.4.4/6.4.5 merely because an audit database might not yet include the newer repository advisory.

PostCSS8.5.22 does not include the complete source-map fix. The maintained8.5.23 floor is required.

The esbuild June2026 high-severity binary-integrity advisory is for its Deno distribution, not this npm dependency:
https://github.com/evanw/esbuild/security/advisories/GHSA-gv7w-rqvm-qjhr .
Do not force an unsupported0.28 override solely to address a Deno-only issue in this Node build.

## Proposed manifest and lock operation

Change only the root development dependency declaration to exact vite:6.4.6. Preserve existing scripts, application code and native shell manifests.

In the authorized Azure job, generate the lock without lifecycle scripts, then update the vulnerable transitive packages that otherwise might retain old versions satisfying the new Vite range:

```sh
npm install --save-dev --save-exact --package-lock-only --ignore-scripts vite@6.4.6
npm update --package-lock-only --ignore-scripts rollup postcss nanoid source-map-js
```

The integration owner should retain the original and resulting lock as build artifacts, inspect the diff, run npm audit on the exact generated lock and validate website/PWA production bundles on that lock before committing the generated result. No npm audit fix --force or blanket latest-major update is proposed.

Official npm metadata read on2026-12-02 confirms these current compatible candidates. The actual Azure resolver result remains authoritative:

| Package | Candidate | Primary registry metadata |
| --- | --- | --- |
| vite | 6.4.6 | https://registry.npmjs.org/vite/6.4.6 |
| esbuild | 0.25.12 | https://registry.npmjs.org/esbuild/0.25.12 |
| rollup | 4.69.2 | https://registry.npmjs.org/rollup/4.69.2 |
| postcss | 8.5.34 | https://registry.npmjs.org/postcss/8.5.34 |
| nanoid | 3.3.20 | https://registry.npmjs.org/nanoid/3.3.20 |
| source-map-js | 1.3.0 | https://registry.npmjs.org/source-map-js/1.3.0 |
| fdir | 6.5.0 | https://registry.npmjs.org/fdir/6.5.0 |
| picomatch | 4.0.7 | https://registry.npmjs.org/picomatch/4.0.7 |
| tinyglobby | 0.2.17 | https://registry.npmjs.org/tinyglobby/0.2.17 |

Vite6.4.6 official tarball integrity:
sha512-RtsraAwEG68idOA6iUOoIpOlcSKROnf815aIq9qHTSrDNpLoBrBa12suyfcEd8qn0xwOVQI1Yhm1GbmTjF600A==

Rollup/esbuild optional platform binaries must remain version-aligned with their parent package in the generated lock. Retain unrelated satisfying dependencies unless the resolver or audit requires a change.

## Compatibility assessment

Official migration guidance: https://v6.vite.dev/guide/migration.html .

The inspected root build uses public build() and loadEnv(), a plain API proxy and JavaScript/CSS inputs. It does not configure SSR, custom resolve.conditions, the experimental Vite Runtime API, Sass, TS/YAML PostCSS configuration or special import.meta.glob range patterns.

The PWA bundle uses library mode for an ES bootstrap without a CSS import, so the Vite6 library CSS filename change does not require a PWA source edit. Vite6.4.6's official Node engine range is ^18.0.0 || ^20.0.0 || >=22.0.0, which includes the existing Azure Node24.x.

This supports a controlled5-to6 candidate migration. Successful website and PWA builds, existing Client regression checks and the new lock audit are still required; compatibility is not claimed from source inspection alone.

## Scope of an eventual clean audit

A clean root npm audit would cover this root lock only. It would not prove native installer/device acceptance, audit vendored libraries or original reference applications, verify actual production hosting, or authorize production release.


## Verified audit checkpoint10755

Azure194 build10755 succeeded on bf0f57cc. Published artifact5954 was downloaded and checked against the exact source and candidate hashes. Baseline audit reports6 vulnerabilities (5high,1moderate); generated candidate lock reports0 across all severities. The exact generated package and lock have been applied for the next full Azure website/PWA/integration run. No local install, audit, test or build ran. See W15-dependency-audit-10755.json. Native platform dependency/device acceptance and full security acceptance remain separate.


## Final validation10756

Applied source6cb80b169ad4b668ff6923edfb8203492b4d460f passed Azure10756/TestRun1001850:731/731, zero failed/skipped. Mandatory published npm audit reports0; frontend, PWA and immutable candidate5956 succeeded. Actual package/lock match the reviewed10755 proposal. W15 ERP status Pending Review and progress comment lmgu2g3m45 were read back. Original installed/native acceptance remains pending.
