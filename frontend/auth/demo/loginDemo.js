/**
 * Entry script of the login demo page (auth/demo/login.html): builds the app's login
 * methods from frontend/.env and starts the page (loginDemoPage.js).
 *
 * Testing notes: serve with the Vite dev server on 127.0.0.1, not "localhost" (the
 * AT Protocol OAuth spec only redirects a local site back to the IP address), e.g.
 * `npx vite --host 127.0.0.1`, then open /auth/demo/login.html on that port.
 * @module auth/demo/loginDemo
 */
import { loadConfig } from "../../src/config.js";
import { createLoginMethods } from "../../src/login/loginMethodsFactory.js";
import { REAL_SERVICES } from "../../src/mockMode.js";
import { runLoginDemo } from "./loginDemoPage.js";

const loginMethods = createLoginMethods({
  appConfig: loadConfig(import.meta.env),
  mockSetup: REAL_SERVICES,
  onSessionExpired: () => console.log("The login session expired."),
});

await runLoginDemo({ pageDocument: document, loginMethods });
