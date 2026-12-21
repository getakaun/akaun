import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";

/**
 * Every REST endpoint asks a permission. Settings, the AI providers and the
 * search rebuild once checked only that someone was signed in — and a
 * personal access token is someone signed in. A route is covered when it
 * calls `can`/`canAll` itself, or goes through an operation in `application/`
 * or the reconciliation service, which ask for it. Signed MCP file routes use
 * mcp/file-links, which reloads the token owner and checks can/permissionForKind.
 */
const ALLOWED_WITHOUT_A_CHECK = new Set([
  // OIDC callbacks are public protocol endpoints. Correlation or provider signatures
  // authenticate their requests. Account linking and identity lookup are browser-only.
  "src/routes/api/v1/auth/providers/+server.ts",
  "src/routes/api/v1/auth/sso/login/+server.ts",
  "src/routes/api/v1/auth/sso/callback/+server.ts",
  "src/routes/api/v1/auth/sso/backchannel-logout/+server.ts",
  "src/routes/api/v1/auth/sso/identity/+server.ts",
  "src/routes/api/v1/auth/sso/link/+server.ts",
  // Public facts any signed-in user needs to fill a form.
  "src/routes/api/exchange-rate/+server.ts",
  // The company logo and letterhead, shown on every document.
  "src/routes/api/company/[image]/+server.ts",
]);

function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routes(path);
    return name === "+server.ts" ? [path] : [];
  });
}

describe("API permission coverage", () => {
  it("has a permission check in every endpoint", () => {
    const missing = routes("src/routes/api").filter(
      (path) =>
        !ALLOWED_WITHOUT_A_CHECK.has(path.replaceAll("\\", "/")) &&
        !/\bcan(All)?\(|application\/|services\/reconciliation|mcp\/file-links/.test(
          readFileSync(path, "utf8"),
        ),
    );
    expect(missing).toEqual([]);
  });
});
