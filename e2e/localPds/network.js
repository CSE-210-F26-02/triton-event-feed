/**
 * Start the local AT Protocol network for the e2e stories (#1) and seed it:
 *
 *     node localPds/network.js
 *
 * Playwright starts this before the stories (playwright.config.js, webServer) and stops
 * it after. It runs a real PLC directory and PDS (@atproto/dev-env) on the ports in
 * localPdsConfig.js, creates the test accounts and sample events (seededNetwork.js),
 * and then serves the seed as JSON at LOCAL_SEED_URL. That URL answers only once
 * seeding is done, so Playwright waits for it before any story runs.
 * @module localPds/network
 */
import { createServer } from "node:http";
import devEnvironment from "@atproto/dev-env";
import {
  LOCAL_PDS_PORT,
  LOCAL_PDS_PUBLIC_HOST,
  LOCAL_PLC_PORT,
  LOCAL_SEED_PORT,
} from "./localPdsConfig.js";
import { seedNetwork } from "./seededNetwork.js";

const { TestNetworkNoAppView } = devEnvironment;

/** The only path the seed server answers. */
const SEED_PATH = "/seed";

/**
 * Serve the seed as JSON.
 * @param {object} seed - what seedNetwork returned
 * @returns {import('node:http').Server} - the listening server
 */
function serveSeed(seed) {
  const body = JSON.stringify(seed);
  return createServer((request, response) => {
    const found = request.url === SEED_PATH;
    response.writeHead(found ? 200 : 404, {
      "content-type": "application/json",
    });
    response.end(found ? body : "{}");
  }).listen(LOCAL_SEED_PORT, "localhost");
}

/**
 * Start, seed and serve the network until this process is stopped.
 * @returns {Promise<void>} - resolves once the seed is served
 */
async function main() {
  const network = await TestNetworkNoAppView.create({
    plc: { port: LOCAL_PLC_PORT },
    // Seeding talks to the PDS on its local port; DID documents name its public,
    // https address (see LOCAL_PDS_PUBLIC_HOST).
    pds: { port: LOCAL_PDS_PORT, hostname: LOCAL_PDS_PUBLIC_HOST },
  });
  const seed = await seedNetwork(network.pds.url);
  const seedServer = serveSeed(seed);
  console.log(
    `local AT Protocol network ready: PLC ${network.plc.url}, PDS ${network.pds.url}, ` +
      `seeded ${seed.student.handle}, ${seed.host.handle} and ${seed.events.length} events`,
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, async () => {
      seedServer.close();
      await network.close();
      process.exit(0);
    });
}

await main();
