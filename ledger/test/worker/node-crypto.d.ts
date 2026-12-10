// The subset of node:crypto that lib/billing/ledger-client.ts uses. workerd provides it under nodejs_compat,
// which the Vitest integration enables for tests; the Worker itself never imports node:crypto.
declare module "node:crypto" {
  interface Digest {
    update(data: string | Uint8Array): Digest;
    digest(encoding: "hex"): string;
  }
  const crypto: {
    createHash(algorithm: "sha256"): Digest;
    createHmac(algorithm: "sha256", key: string): Digest;
  };
  export default crypto;
}
