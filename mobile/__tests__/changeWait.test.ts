import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { ChangeWait } from "@/src/redesign/changeWait";

const mockFetch = jest.fn<(path: string, init?: RequestInit) => Promise<any>>();
jest.mock("@/src/api", () => ({ apiFetch: (path: string, init: RequestInit) => mockFetch(path, init) }));

const a = "12345678.1234567890abcdef", b = "12345678.2234567890abcdef";
describe("bounded change wait", () => {
  beforeEach(() => { mockFetch.mockReset(); });
  it("uses only the opaque version in the URL and passes generation in request options", async () => {
    const wait = new ChangeWait();
    wait.observe(a);
    mockFetch.mockResolvedValue({ version: b });
    expect(await wait.read(7)).toBe(b);
    expect(mockFetch).toHaveBeenCalledWith("/api/changes/wait?since=" + a, expect.objectContaining({ generation: 7 }));
    expect(wait.eligible()).toBe(true);
  });
  it("backs off on unsupported endpoint, overload or new epoch", async () => {
    const wait = new ChangeWait();
    wait.observe(a);
    mockFetch.mockRejectedValueOnce(Object.assign(new Error("unsupported"), { status: 404 }));
    await expect(wait.read(7)).rejects.toThrow("unsupported");
    wait.observe(a);
    expect(wait.eligible()).toBe(false);
    wait.reset(); wait.observe(a);
    mockFetch.mockResolvedValueOnce({ version: "abcdef12.1234567890abcdef" });
    await wait.read(7);
    expect(wait.eligible()).toBe(false);
  });
  it("cancels old session wait and cannot publish a late response", async () => {
    const wait = new ChangeWait();
    wait.observe(a);
    let finish!: (v: unknown) => void;
    mockFetch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = wait.read(7);
    wait.reset();
    expect(mockFetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    finish({ version: b });
    await expect(pending).rejects.toThrow("cancelled");
    expect(wait.eligible()).toBe(false);
  });
});
