import { mkdtempSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TEST_DB, call, makeMember, makeTeam, signIn } from "./setup";
import { POST } from "@/app/api/upload/logo/route";
import { GET } from "@/app/uploads/logos/[name]/route";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const upload = (bytes: Buffer) => {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], "logo.png", { type: "image/png" }));
  const request = new Request("http://test/api/upload/logo", { method: "POST", body: form });
  request.headers.set("content-length", String(bytes.length + 300));
  return POST(request);
};
const open = (name: string) => call(GET, { params: { name } });

describe.skipIf(!TEST_DB)("logos", () => {
  let organizationId = "";
  let owner = "";
  let dir = "";
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "paylix-logos-"));
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    organizationId = (await makeTeam()).id;
    owner = await makeMember(organizationId, "owner");
  });

  it("can be opened by anybody right after the upload", async () => {
    signIn({ userId: owner, organizationId });
    const res = await upload(PNG);
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(url).not.toContain(owner);

    signIn(null);
    const logo = await open(url.split("/").pop() as string);
    expect(logo.status).toBe(200);
    expect(logo.headers.get("content-type")).toBe("image/png");
    expect(logo.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await logo.arrayBuffer())).toEqual(PNG);
  });

  it("still opens one with a name of before", async () => {
    await mkdir(path.join(dir, "public/uploads/logos"), { recursive: true });
    writeFileSync(path.join(dir, "public/uploads/logos/user_1-aabbcc.png"), PNG);
    expect((await open("user_1-aabbcc.png")).status).toBe(200);
  });

  it("opens nothing else on the server", async () => {
    writeFileSync(path.join(dir, "secret.png"), PNG);
    for (const name of ["../../../secret.png", "..\\..\\..\\secret.png", "missing.png", "x.svg", ".png"]) {
      expect((await open(name)).status).toBe(404);
    }
  });

  it("is refused for a member, a file that is too large and one that is no picture", async () => {
    signIn({ userId: await makeMember(organizationId, "member"), organizationId });
    expect((await upload(PNG)).status).toBe(403);
    signIn({ userId: owner, organizationId });
    expect((await upload(Buffer.concat([PNG, Buffer.alloc(600 * 1024)]))).status).toBe(413);
    expect((await upload(Buffer.from("<svg onload=alert(1)>"))).status).toBe(415);
  });
});
