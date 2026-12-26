import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { Agent, fetch } from "undici";
import { expect, it, vi } from "vitest";
import { deviceTrust, fleetAgent, loadDeviceTrust, reportListener } from "../src/fleet/transport.js";
import { reporterConfig } from "../src/fleet/reporter.js";
import { registerFleet } from "../src/fleet/routes.js";
import { buildTestApp } from "./helpers.js";

it("requires a verified, property-bound certificate in addition to the report key across all sender routes", async () => {
  const dir = mkdtempSync(join(tmpdir(),"fleet-identity-"));
  const openssl = (...args:string[]) => execFileSync(process.platform === "darwin" ? "/usr/bin/openssl" : "openssl",args,{cwd:dir,stdio:"pipe"});
  const read = (name:string) => readFileSync(join(dir,name));
  const key = ["-newkey","ec","-pkeyopt","ec_paramgen_curve:prime256v1","-pkeyopt","ec_param_enc:named_curve","-nodes","-keyout"];
  const agents:Agent[] = [];
  try {
    writeFileSync(join(dir,"ca.conf"),"[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=local-qa\n[ext]\nsubjectAltName=IP:127.0.0.1\nsubjectKeyIdentifier=hash\nkeyUsage=critical,keyCertSign,digitalSignature\nbasicConstraints=critical,CA:TRUE\n");
    openssl("req","-x509",...key,"root.key","-days","1","-config","ca.conf","-out","root.crt");
    const ca = read("root.crt");
    writeFileSync(join(dir,"client.ext"),"authorityKeyIdentifier=keyid\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n");
    const issue = (id:string) => {
      openssl("req","-new",...key,id+".key","-subj","/CN=appliance","-out",id+".csr");
      openssl("x509","-req","-sha256","-extfile","client.ext","-in",id+".csr","-CA","root.crt","-CAkey","root.key","-set_serial",id,"-days","1","-out",id+".crt");
      const cert = read(id+".crt");
      openssl("verify","-purpose","sslclient","-CAfile","root.crt",id+".crt");
      const agent = fleetAgent("require", ca,{cert,key:read(id+".key")});
      agents.push(agent);
      return {agent,sha256:new X509Certificate(cert).fingerprint256.replaceAll(":","")};
    };
    writeFileSync(join(dir,"server.ext"),"basicConstraints=critical,CA:FALSE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n");
    openssl("req","-new",...key,"server.key","-subj","/CN=localhost","-out","server.csr");
    openssl("x509","-req","-sha256","-extfile","server.ext","-in","server.csr","-CA","root.crt","-CAkey","root.key","-set_serial","5","-days","1","-out","server.crt");
    const first = issue("10"), replacement = issue("11"), other = issue("12");
    const registry = [first,replacement].map(({sha256})=>({site:"syd",sha256}));
    expect(()=>deviceTrust(ca,[...registry,{site:"per",sha256:first.sha256.toLowerCase()}])).toThrow(/Duplicate/);
    expect(()=>loadDeviceTrust({FLEET_REPORT_MTLS_DIR:dir})).toThrow();
    expect(()=>reporterConfig({FLEET_DEVICE_TLS_DIR:dir,FLEET_URL:"https://local.invalid",FLEET_HOTEL_ID:"syd",FLEET_REPORT_KEY:"a".repeat(64)})).toThrow();
    const trust = deviceTrust(ca,registry);
    const findFirst = vi.fn().mockResolvedValue(null);
    const db = {fleetHotel:{findFirst}} as unknown as PrismaClient;
    const {app} = await buildTestApp(a=>registerFleet(a,db,trust));
    const server = reportListener(app,read("server.crt"),read("server.key"),trust);
    try {
      server.listen(0,"127.0.0.1");
      await once(server,"listening");
      const address = server.address();
      if (!address || typeof address==="string") throw Error();
      const url = "/api/fleet/report/syd";
      const headers = {authorization:"Bearer "+"a".repeat(64),"x-client-cert":first.sha256};
      const post = async (dispatcher:Agent,path=url) => {
        const res = await fetch("https://127.0.0.1:"+address.port+path,{method:"POST",dispatcher,headers,signal:AbortSignal.timeout(3000)});
        await res.body?.cancel();
        return res.status;
      };
      const noCert = fleetAgent("require",ca);
      agents.push(noCert);
      await expect(post(noCert)).rejects.toThrow();
      expect((await app.inject({url,method:"POST",headers})).statusCode).toBe(401);
      expect(await post(other.agent)).toBe(401);
      expect(await post(first.agent,"/api/fleet/report/per")).toBe(401);
      expect(findFirst).not.toHaveBeenCalled();
      // Valid client identities still reach the separate key check. A bad key stops them here.
      for (const suffix of ["","/update","/next","/result","/standards","/console","/console/answer"]) {
        findFirst.mockClear();
        expect(await post(first.agent,url+suffix)).toBe(401);
        expect(findFirst).toHaveBeenCalledOnce();
      }
      findFirst.mockResolvedValue({id:"syd"});
      expect(await post(replacement.agent)).toBe(400); // authentication passed, missing report body
      expect(await post(first.agent)).toBe(400);
    } finally {
      server.close();
      await app.close();
    }
  } finally {
    await Promise.all(agents.map(a=>a.destroy()));
    rmSync(dir,{recursive:true,force:true});
  }
});
