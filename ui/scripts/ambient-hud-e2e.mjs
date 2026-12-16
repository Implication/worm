#!/usr/bin/env node
import { runSuite } from "../e2e/lib/run-suite.mjs";

runSuite("ambient-hud", [
  "desktop-keyboard", "desktop-swallow", "mobile-portrait", "mobile-landscape",
  "mobile-background", "ten-cycles", "reduced-off", "reduced-on",
]);
