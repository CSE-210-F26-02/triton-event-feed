// Test-only config. The app runs through Vite (it imports the shared lexicon JSON and
// @atproto/lexicon), and Vitest reuses that same module pipeline.
export default {
  test: {
    environment: "jsdom",
    // Every test lives in tests/, named after the module it covers.
    include: ["tests/**/*.test.js"],
    // `npm run test:coverage` (CI) measures the app's own code and fails below these
    // floors, set just under the coverage when they were added, so new code arrives
    // with its tests. Raise them as coverage grows; never lower them to pass.
    coverage: {
      provider: "v8",
      include: ["src/**/*.js", "auth/**/*.js", "build/**/*.js", "sw.js"],
      thresholds: { statements: 90, branches: 87, functions: 88, lines: 90 },
    },
  },
};
