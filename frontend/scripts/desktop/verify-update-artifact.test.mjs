// @vitest-environment node
import {expect, it} from "vitest";
import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {verifyUpdateArtifact} from "./verify-update-artifact.mjs";

const info = {target:"darwin-aarch64", appIdentifier:"cloud.example.brand", version:"1.2.3", displayName:"测试 桌面", sidecar:"/fixture/sidecar.tar.gz"};
const ok = {status:0,stdout:""};
function mac(check, failAt) {
  return (_bin,args,opts) => {
    const tool = _bin.split("/").at(-1);
    expect(Object.keys(opts.env)).not.toContain("CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH");
    expect(Object.keys(opts.env)).not.toContain("GH_TOKEN");
    if (tool === "tar") {
      const root = args[args.indexOf("-C")+1];
      const inner = args.includes("./server.app");
      if (!inner) {
        check.root = root;
        const contents = join(root,info.displayName+".app","Contents");
        mkdirSync(join(contents,"MacOS"), {recursive:true});
        mkdirSync(join(contents,"Resources"), {recursive:true});
        writeFileSync(join(contents,"MacOS","Desktop"),"fixture");
        writeFileSync(join(contents,"Info.plist"),"fixture");
        writeFileSync(join(contents,"Resources","sidecar.tar.gz"),"fixture");
        if (failAt !== "signature") writeFileSync(join(contents,"Resources","sidecar.tar.gz.sig"),"fixture");
      } else {
        expect(args[1]).toContain("Contents/Resources/sidecar.tar.gz");
        mkdirSync(join(root,"server.app"),{recursive:true});
      }
    }
    if (tool === "PlistBuddy") {
      const value = {"Print :CFBundleIdentifier":info.appIdentifier, "Print :CFBundleExecutable":"Desktop", "Print :CFBundleShortVersionString":info.version}[args[1]];
      return {status:0,stdout:failAt === "version" && value===info.version ? "1.2.1" : value};
    }
    if (tool === "codesign") {
      expect(args.join(" ")).toContain('certificate leaf[subject.OU] = "A123456789"');
      check.signed.push(args.at(-1));
      expect(args).toEqual(expect.arrayContaining(["--verify","--deep","--strict"]));
      if (failAt === "server" && args.at(-1).endsWith("server.app")) return {status:1};
    }
    if (tool === "spctl") {
      expect(args).toEqual(expect.arrayContaining(["--assess","--type","execute"]));
      check.assessed = args.at(-1);
      if (failAt === "gatekeeper") return {status:1};
    }
    if (tool === "lipo" && failAt === "architecture") return {status:1};
    if (tool === "cmp" && failAt === "sidecar") return {status:1};
    return ok;
  };
}

it("验证最终归档中的 app、内层 server.app 和同构建离线资源，临时目录会回收", () => {
  const check = {signed:[]};
  verifyUpdateArtifact("/fixture/verified",info,{platform:"darwin",teamId:"A123456789",run:mac(check)});
  expect(check.signed).toHaveLength(2);
  expect(check.assessed).toBe(check.signed[0]);
  expect(check.signed[1]).toMatch(/server\.app$/);
  expect(existsSync(check.root)).toBe(false);
});

it.each(["signature","version","sidecar","server","architecture","gatekeeper"])("Mac 归档不一致 %s，停止生成更新", failAt => {
  const check = {signed:[]};
  expect(()=>verifyUpdateArtifact("/fixture/verified",info,{platform:"darwin",teamId:"A123456789",run:mac(check,failAt)})).toThrow();
  expect(existsSync(check.root)).toBe(false);
});

it("macOS 拒绝缺失或非法的构建团队信息", () => {
  for (const teamId of ["", "A123456789 or true"]) {
    expect(() => verifyUpdateArtifact("fixture",info,{platform:"darwin",teamId,run:mac({signed:[]})})).toThrow(/团队/);
  }
});

it("Windows 只读比对名称、版本、NSIS 中的原始离线资源及签名，不执行安装器", () => {
  const root = mkdtempSync(join(tmpdir(),"win-verify-"));
  const win = {...info,target:"windows-x86_64",sidecar:join(root,"sidecar.tar.gz")};
  const file = "C:\\fixture ' test\\full";
  let extracted;
  const verify = (product,version,wrong) => verifyUpdateArtifact(file,win,{platform:"win32",run:(bin,args,opts)=>{
    if (bin.endsWith("7z.exe")) {
      expect(bin).toMatch(/^[A-Z]:\\.*\\7-Zip\\7z\.exe$/i);
      expect(args).toEqual(expect.arrayContaining(["e","-tNSIS",file,"sidecar.tar.gz","sidecar.tar.gz.sig"]));
      extracted = args.find(arg=>arg.startsWith("-o")).slice(2);
      expect(opts.env.CREATOROS_UPDATE_ROOT_PRIVATE_KEY_PATH).toBeUndefined();
      writeFileSync(join(extracted,"sidecar.tar.gz"), wrong === "bytes" ? "altered" : "checked");
      if (wrong !== "missing") writeFileSync(join(extracted,"sidecar.tar.gz.sig"), wrong === "signature" ? "bad" : "sig");
      if (wrong === "duplicate") writeFileSync(join(extracted,"sidecar_1.tar.gz"),"other");
      return ok;
    }
    expect(bin).toMatch(/powershell\.exe$/i);
    expect(opts.env.CREATOROS_CHECK_FILE).toBe(file);
    expect(args.join(" ")).not.toContain(file);
    return {status:0,stdout:JSON.stringify({ProductName:product,ProductVersion:version})};
  }});
  try {
    writeFileSync(win.sidecar,"checked");
    writeFileSync(win.sidecar+".sig","sig");
    verify(info.displayName,info.version);
    expect(extracted).toBeTruthy();
    expect(existsSync(extracted)).toBe(false);
    expect(()=>verify("其它产品",info.version)).toThrow();
    expect(()=>verify(info.displayName,"1.2.1")).toThrow();
    for (const wrong of ["bytes","signature","missing","duplicate"]) {
      expect(()=>verify(info.displayName,info.version,wrong)).toThrow();
      expect(existsSync(extracted)).toBe(false);
    }
    expect(()=>verifyUpdateArtifact(file,win,{platform:"darwin"})).toThrow();
  } finally { rmSync(root,{recursive:true,force:true}); }
});
