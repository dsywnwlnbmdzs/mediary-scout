import { describe, expect, it } from "vitest";
import { isQuarkTvSameOrigin } from "./quark-tv-origin";

describe("Quark TV browser mutation origin", () => {
  const check = (values: Record<string, string>) => isQuarkTvSameOrigin(new Headers(values));
  it("accepts a direct Docker mapped LAN port", () => {
    expect(check({host:"192.168.1.10:3030",origin:"http://192.168.1.10:3030","sec-fetch-site":"same-origin"})).toBe(true);
  });
  it("accepts a reverse proxy's external TLS origin instead of the internal host", () => {
    expect(check({host:"web:3000","x-forwarded-host":"scout.example.com","x-forwarded-proto":"https",origin:"https://scout.example.com","sec-fetch-site":"same-origin"})).toBe(true);
  });
  it("accepts HTTPS with the original Host preserved", () => {
    expect(check({host:"scout.example.com","x-forwarded-proto":"https",origin:"https://scout.example.com"})).toBe(true);
  });
  it("normalizes the forwarded host and default port", () => {
    expect(check({host:"web:3000","x-forwarded-host":"Scout.Example.com:443, web:3000","x-forwarded-proto":"https, http",origin:"https://scout.example.com"})).toBe(true);
  });
  it("rejects other origins, including sibling subdomains", () => {
    expect(check({host:"scout.example.com","x-forwarded-proto":"https",origin:"https://evil.example.com"})).toBe(false);
    expect(check({host:"scout.example.com","x-forwarded-proto":"https",origin:"https://scout.example.com","sec-fetch-site":"same-site"})).toBe(false);
    expect(check({host:"web:3000","x-forwarded-host":"evil.example.com","x-forwarded-proto":"https",origin:"https://evil.example.com","sec-fetch-site":"cross-site"})).toBe(false);
  });
  it("rejects missing and opaque Origin, malformed authorities and non-origin URLs", () => {
    expect(check({host:"scout.example.com"})).toBe(false);
    expect(check({host:"scout.example.com",origin:"null"})).toBe(false);
    expect(check({host:"bad host",origin:"http://localhost:3300"})).toBe(false);
    expect(check({host:"scout.example.com",origin:"http://scout.example.com/path"})).toBe(false);
    expect(check({host:"scout.example.com:3030",origin:"http://scout.example.com"})).toBe(false);
  });
});
