// Managed hosting entry point for the first deployment. Release requires
// deploying a different entry point as well as approving the fiscal profile.
process.env.NFSE_ENVIRONMENT = "1";
process.env.NFSE_ENABLE_PRODUCTION = "0";
process.env.NFSE_PRODUCTION_LAYOUT = "nt004";

await import("./index.ts");

export {};
