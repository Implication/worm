#!/usr/bin/env node
// Share lane evidence runner (worm#149): boots the app under a managed Spin
// server and exercises the scene-link + postcard contract headlessly.
// Usage: npm --prefix ui run share:e2e [-- --only <case>] [-- --out <dir>]
import { runSuite } from "../e2e/lib/run-suite.mjs";

runSuite("share", [
  "scene link reopens the starting composition",
  "postcard download + copy are explicit, local and leave gameplay untouched",
  "the same link reopens a matching initial view in a fresh context",
  "malformed, future-version, extreme and unsupported links stay healthy",
  "portrait viewport captures a portrait postcard",
  "2D fallback captures the game canvas and old routes coexist",
]);