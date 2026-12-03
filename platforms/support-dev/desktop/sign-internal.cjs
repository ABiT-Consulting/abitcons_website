"use strict";
// Internal distribution only. The locked builder calls this before creating its final ZIP.
const assert = require("node:assert/strict");
const { readFileSync, realpathSync, lstatSync } = require("node:fs");
const { resolve, relative, isAbsolute, basename, join } = require("node:path");
const { pathToFileURL } = require("node:url");

module.exports = async function signInternalMac(options) {
  assert.equal(process.platform, "darwin");
  const policy = await import(pathToFileURL(join(__dirname, "../scripts/internal-distribution.mjs")).href);
  policy.assertInternalDistributionCi();
  const configuration = JSON.parse(readFileSync(join(__dirname, "configuration.json"), "utf8"));
  const review = JSON.parse(readFileSync(join(__dirname, "../internal-distribution.json"), "utf8"));
  policy.validateInternalDistribution(review, configuration);
  assert.equal(options.platform, "darwin");
  assert.equal(options.type, "distribution");
  assert.ok(options.identity == null && options.keychain == null && options.provisioningProfile == null,
    "Internal ad-hoc signing must not use a trusted identity, keychain or provisioning profile.");
  assert.equal(typeof options.optionsForFile, "function");
  const app = realpathSync(options.app), root = realpathSync(resolve(__dirname, "dist"));
  const within = relative(root, app);
  assert.ok(within && !isAbsolute(within) && within !== ".." && !within.startsWith("../"));
  assert.equal(basename(app), "ABiT Support Portal.app");
  assert.ok(lstatSync(app).isDirectory() && !lstatSync(app).isSymbolicLink());
  const originalOptionsForFile = options.optionsForFile;
  await require("@electron/osx-sign").signAsync({
    ...options, app, identity: "-", identityValidation: false,
    preAutoEntitlements: false, preEmbedProvisioningProfile: false,
    optionsForFile: file => ({ ...originalOptionsForFile(file), timestamp: "none" }),
  });
};
